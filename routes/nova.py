from pathlib import Path

from flask import Blueprint, current_app, jsonify, request

from services.auth_store import fingerprint
from services.nova_chat import NovaChatError, ask_melious, reserve_request

bp = Blueprint("nova", __name__)
MESSAGE_LIMIT = 500


@bp.post("/api/nova/chat")
def chat():
    payload = request.get_json(silent=True)
    message = payload.get("message") if isinstance(payload, dict) else None
    if not isinstance(message, str) or not message.strip() or len(message) > MESSAGE_LIMIT:
        return jsonify(error=f"Введи сообщение от 1 до {MESSAGE_LIMIT} символов."), 400

    api_key = current_app.config["MELIOUS_API_KEY"]
    if not api_key:
        return jsonify(error="Чат NOVA пока не настроен. Нужен ключ Melious."), 503

    try:
        quota_db = Path(current_app.config["NOVA_QUOTA_DB_PATH"])
        reserve_request(quota_db, fingerprint(request.remote_addr or "local"))
        reply = ask_melious(api_key, message.strip())
    except NovaChatError as error:
        return jsonify(error=str(error)), error.status
    return jsonify(reply=reply)
