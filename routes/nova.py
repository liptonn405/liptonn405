import sqlite3
from pathlib import Path

from flask import Blueprint, current_app, g, jsonify, request, session

from services.auth_store import fingerprint
from services.nova_chat import NovaChatError, ask_melious, reserve_request

bp = Blueprint("nova", __name__)
MESSAGE_LIMIT = 500


def conversation_owner():
    if g.user:
        return "yandex:" + fingerprint(g.user["id"])
    # This server-issued nonce already identifies the signed anonymous session.
    return "guest:" + fingerprint(session["csrf_token"])


@bp.post("/api/nova/chat")
def chat():
    payload = request.get_json(silent=True)
    message = payload.get("message") if isinstance(payload, dict) else None
    if not isinstance(message, str) or not message.strip() or len(message) > MESSAGE_LIMIT:
        return jsonify(error=f"Введи сообщение от 1 до {MESSAGE_LIMIT} символов."), 400
    message = message.strip()
    try:
        message.encode("utf-8")
    except UnicodeEncodeError:
        return jsonify(error="В сообщении есть недопустимые символы."), 400

    api_key = current_app.config["MELIOUS_API_KEY"]
    memory = current_app.extensions["nova_memory"]
    owner = conversation_owner()
    try:
        if message.casefold() == "/clear":
            memory.clear(owner)
            return jsonify(reply="Память NOVA очищена.")
        if not api_key:
            return jsonify(error="Чат NOVA пока не настроен. Нужен ключ Melious."), 503

        quota_db = Path(current_app.config["NOVA_QUOTA_DB_PATH"])
        reserve_request(quota_db, fingerprint(request.remote_addr or "local"))
        turn = memory.start(owner)
        if turn is None:
            return jsonify(error="NOVA ещё отвечает на предыдущее сообщение."), 409
        token, history = turn
        try:
            reply = ask_melious(api_key, message, history)
        except NovaChatError:
            memory.cancel(owner, token)
            raise
        if not memory.finish(owner, token, message, reply):
            return jsonify(error="Диалог изменился. Отправь сообщение ещё раз."), 409
    except NovaChatError as error:
        return jsonify(error=str(error)), error.status
    except sqlite3.Error:
        return jsonify(error="Память NOVA временно недоступна. Попробуй чуть позже."), 503
    return jsonify(reply=reply)
