import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from openai import APIConnectionError, APIResponseValidationError, APIStatusError, APITimeoutError
from openai import DefaultHttpxClient, OpenAI
from services.nova_memory import anonymize_owner

MELIOUS_BASE_URL = "https://api.melious.ai/v1"
MELIOUS_MODEL = "qwen3.5-9b"
REPLY_TOKENS = 100
REPLY_LIMIT = 320
CONTEXT_TOKEN_BUDGET = 8192
CYRILLIC = re.compile(r"[\u0400-\u052f]")
FOREIGN_SCRIPT = re.compile(r"[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\U00020000-\U000323af]")
LANGUAGE_REQUEST = re.compile(
    r"\b(?:переведи|напиши|ответь|скажи|покажи)\b[^.!?\n]{0,80}"
    r"\b(?:китайск\w*|японск\w*|корейск\w*|тайск\w*|лаосск\w*|иероглиф\w*)\b",
    re.IGNORECASE,
)
PROMPT_DIR = Path(__file__).parent
SYSTEM_MESSAGE = (
    (PROMPT_DIR / "nova_system_prompt.txt").read_text(encoding="utf-8").strip()
    + "\n\nБаза знаний о сайте:\n"
    + (PROMPT_DIR / "nova_knowledge.md").read_text(encoding="utf-8").strip()
)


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


def unexpected_script(message, reply):
    return bool(
        CYRILLIC.search(message)
        and not FOREIGN_SCRIPT.search(message)
        and not LANGUAGE_REQUEST.search(message)
        and FOREIGN_SCRIPT.search(reply)
    )


def context_messages(message, history, instruction=""):
    # Budget one token per UTF-8 byte plus room for the Qwen role wrappers.
    def allowance(text):
        return len(text.encode("utf-8")) + 16

    message = anonymize_owner(message)
    system_message = SYSTEM_MESSAGE + instruction
    remaining = CONTEXT_TOKEN_BUDGET - REPLY_TOKENS - 32 - allowance(system_message) - allowance(message)
    if remaining < 0:
        raise NovaChatError("Контекст NOVA превышает допустимый объём.", 503)
    recent = []
    for previous, reply in history:
        if unexpected_script(previous, reply):
            continue
        previous, reply = anonymize_owner(previous), anonymize_owner(reply)
        cost = allowance(previous) + allowance(reply)
        if cost > remaining:
            break
        recent.append((previous, reply))
        remaining -= cost

    messages = [{"role": "system", "content": system_message}]
    for previous, reply in reversed(recent):
        messages.extend(({"role": "user", "content": previous}, {"role": "assistant", "content": reply}))
    messages.append({"role": "user", "content": message})
    return messages


def ask_melious(api_key, message, history):
    if re.fullmatch(r"(?:привет[,!\s]+)?(?:кто ты|ты кто)[?!.\s]*", message, re.IGNORECASE):
        return "Я NOVA, цифровой помощник этого сайта. Могу рассказать о его разделах и ответить на вопросы."
    messages = context_messages(message, history)
    started = time.monotonic()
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
                messages=messages,
                max_tokens=REPLY_TOKENS,
                reasoning_effort="none",
                temperature=0.25,
            )
            reply = completion_text(response)
            remaining = 24 - (time.monotonic() - started)
            if unexpected_script(message, reply) and remaining >= 2:
                # Retry without repeating the broken completion in the prompt.
                response = client.with_options(timeout=remaining).chat.completions.create(
                    model=MELIOUS_MODEL,
                    messages=context_messages(
                        message, history,
                        "\nДай связный ответ на последний вопрос на том же языке, используя кириллицу. "
                        "Используй латиницу только для оригинальных названий, команд и терминов.",
                    ),
                    max_tokens=REPLY_TOKENS,
                    reasoning_effort="none",
                    temperature=0.1,
                )
                reply = completion_text(response)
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

    if unexpected_script(message, reply):
        raise NovaChatError("NOVA не смог дать связный ответ. Попробуй переформулировать вопрос.", 502)
    reply = anonymize_owner(reply)
    return reply if len(reply) <= REPLY_LIMIT else reply[:REPLY_LIMIT - 1].rstrip() + "…"


def completion_text(response):
    choices = getattr(response, "choices", None)
    if not isinstance(choices, list) or not choices:
        raise NovaChatError("NOVA вернул пустой ответ. Попробуй ещё раз.", 502)
    if getattr(choices[0], "finish_reason", None) == "content_filter":
        raise NovaChatError("Melious отклонил сообщение. Попробуй переформулировать вопрос.", 400)
    content = getattr(getattr(choices[0], "message", None), "content", None)
    if not isinstance(content, str) or not content.strip():
        raise NovaChatError("NOVA вернул пустой ответ. Попробуй ещё раз.", 502)
    try:
        content.encode("utf-8")
    except UnicodeEncodeError:
        raise NovaChatError("Melious вернул некорректный ответ. Попробуй ещё раз.", 502) from None

    return content.strip()
