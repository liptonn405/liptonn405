import sqlite3
import time
from contextlib import closing

from openai import APIConnectionError, APIResponseValidationError, APIStatusError, APITimeoutError
from openai import DefaultHttpxClient, OpenAI

MELIOUS_BASE_URL = "https://api.melious.ai/v1"
MELIOUS_MODEL = "qwen3.5-9b"
REPLY_TOKENS = 100
REPLY_LIMIT = 320
SYSTEM_MESSAGE = "Ты NOVA, дружелюбный компаньон сайта. Ответь на языке собеседника простым текстом в 1–2 коротких предложениях."


class NovaChatError(Exception):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


def reserve_request(path, visitor):
    """Keep the public API within a shared per-minute budget across Flask workers."""
    now = time.time()
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with closing(sqlite3.connect(path, timeout=1)) as connection, connection:
            connection.execute("CREATE TABLE IF NOT EXISTS nova_quota (visitor TEXT NOT NULL, stamp REAL NOT NULL)")
            connection.execute("DELETE FROM nova_quota WHERE stamp <= ?", (now - 60,))
            total, from_visitor = connection.execute(
                "SELECT COUNT(*), COUNT(CASE WHEN visitor = ? THEN 1 END) FROM nova_quota",
                (visitor,),
            ).fetchone()
            if total >= 24 or from_visitor >= 6:
                raise NovaChatError("Слишком много сообщений. Попробуй через минуту.", 429)
            connection.execute("INSERT INTO nova_quota VALUES (?, ?)", (visitor, now))
    except (OSError, sqlite3.Error):
        raise NovaChatError("NOVA временно недоступен. Попробуй чуть позже.", 503) from None


def ask_melious(api_key, message):
    try:
        with OpenAI(
            base_url=MELIOUS_BASE_URL,
            api_key=api_key,
            timeout=20.0,
            max_retries=0,
            http_client=DefaultHttpxClient(follow_redirects=False),
        ) as client:
            response = client.chat.completions.create(
                model=MELIOUS_MODEL,
                messages=[
                    {"role": "system", "content": SYSTEM_MESSAGE},
                    {"role": "user", "content": message},
                ],
                max_tokens=REPLY_TOKENS,
                reasoning_effort="none",
            )
    except APITimeoutError:
        raise NovaChatError("NOVA не успел ответить. Попробуй ещё раз.", 504) from None
    except APIConnectionError:
        raise NovaChatError("Не удалось связаться с NOVA. Попробуй ещё раз.", 502) from None
    except APIStatusError as error:
        if error.code in ("billing_insufficient_balance", "insufficient_quota") or (
            error.type == "billing_error" and error.code != "billing_hold_creation_failed"
        ):
            raise NovaChatError("У NOVA закончился баланс Melious. Владелец сайта может пополнить его в Melious.", 402) from None
        if error.code == "billing_hold_creation_failed":
            raise NovaChatError("Melious временно не может обработать оплату. Попробуй чуть позже.", 503) from None
        if error.status_code == 429:
            raise NovaChatError("Слишком много запросов к Melious. Попробуй чуть позже.", 429) from None
        if error.status_code in (401, 403):
            raise NovaChatError("Melious отклонил ключ или доступ к чату. Сообщи владельцу сайта.", 502) from None
        if error.code == "content_policy_violation":
            raise NovaChatError("Melious отклонил сообщение. Попробуй переформулировать вопрос.", 400) from None
        raise NovaChatError("NOVA временно недоступен. Попробуй чуть позже.", 502) from None
    except (APIResponseValidationError, ValueError):
        raise NovaChatError("Melious вернул некорректный ответ. Попробуй ещё раз.", 502) from None

    choices = getattr(response, "choices", None)
    if not isinstance(choices, list) or not choices:
        raise NovaChatError("NOVA вернул пустой ответ. Попробуй ещё раз.", 502)
    if getattr(choices[0], "finish_reason", None) == "content_filter":
        raise NovaChatError("Melious отклонил сообщение. Попробуй переформулировать вопрос.", 400)
    content = getattr(getattr(choices[0], "message", None), "content", None)
    if not isinstance(content, str) or not content.strip():
        raise NovaChatError("NOVA вернул пустой ответ. Попробуй ещё раз.", 502)

    reply = content.strip()
    return reply if len(reply) <= REPLY_LIMIT else reply[:REPLY_LIMIT - 1].rstrip() + "…"
