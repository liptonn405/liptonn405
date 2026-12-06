import hmac
import re
import secrets
from functools import wraps
from urllib.parse import urlsplit

from flask import Blueprint, current_app, flash, g, jsonify, redirect, render_template, request, session, url_for

from services.yandex_auth import YandexAuthError

bp = Blueprint("auth", __name__)
PROTOCOL_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
PROVIDER_NOTICES = {
    "access_denied": "Вход через Яндекс отменён.",
    "invalid_scope": "Яндекс отклонил запрошенные права доступа. Проверьте разрешения приложения Яндекс ID.",
    "invalid_client": "Яндекс отклонил настройки приложения. Проверьте Client ID и Client Secret.",
    "unauthorized_client": "Яндекс ограничил доступ для этого приложения. Проверьте его статус в Яндекс OAuth.",
    "redirect_uri_mismatch": "Яндекс отклонил адрес возврата. Проверьте Redirect URI в настройках приложения.",
}


def auth_store():
    return current_app.extensions["auth_store"]


def yandex():
    return current_app.extensions["yandex_oauth"]


def magic_path():
    return url_for("main.magic")


def login_required(view):
    @wraps(view)
    def protected(*args, **kwargs):
        if not g.user:
            if request.endpoint == "main.magic":
                return redirect(url_for("main.index", next=magic_path()))
            return redirect(url_for("auth.login"))
        return view(*args, **kwargs)

    return protected


def csrf_token():
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return session["csrf_token"]


def init_security(app):
    app.jinja_env.globals["csrf_token"] = csrf_token

    @app.before_request
    def check_session():
        if request.endpoint == "main.asset":
            g.user = None
            return
        session_id = session.get("user_session")
        g.user = auth_store().get_profile(session_id) if session_id else None
        if session_id and g.user is None:
            session.pop("user_session", None)
            session.pop("csrf_token", None)

    @app.before_request
    def protect_forms():
        if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
            return None

        expected = session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token", "")
        if not expected or not PROTOCOL_TOKEN.fullmatch(supplied) or not hmac.compare_digest(expected, supplied):
            return render_template(
                "index.html", auth_warning="Сессия формы устарела. Обновите страницу и повторите действие.",
            ), 400
        return None


def home_notice(message, category="error"):
    flash(message, category)
    return redirect(url_for("main.index"), code=303)


@bp.get("/login")
def login():
    return_to_magic = request.args.getlist("next") == [magic_path()]
    if g.user:
        return redirect(magic_path() if return_to_magic else url_for("main.index"))
    if not yandex().configured:
        return home_notice("Вход через Яндекс пока не настроен. Заполните параметры OAuth в .env.")

    callback_origin = urlsplit(yandex().redirect_uri)
    if callback_origin.scheme == "http" and request.host.casefold() != callback_origin.netloc.casefold():
        login_path = url_for("auth.login", next=magic_path()) if return_to_magic else url_for("auth.login")
        return redirect(f"{callback_origin.scheme}://{callback_origin.netloc}{login_path}")

    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    browser_id = session.get("oauth_browser") or secrets.token_urlsafe(32)
    session["oauth_browser"] = browser_id
    # Keep the allowlisted destination bound to this OAuth attempt.
    if return_to_magic:
        session["oauth_magic_state"] = state
    else:
        session.pop("oauth_magic_state", None)
    auth_store().begin_attempt(state, browser_id, verifier, current_app.config["OAUTH_STATE_TTL_SECONDS"])
    return redirect(yandex().authorization_url(state, verifier))


@bp.get("/auth/callback")
def callback():
    if not yandex().configured:
        return home_notice("Вход через Яндекс пока не настроен. Заполните параметры OAuth в .env.")

    states = request.args.getlist("state")
    browser_id = session.get("oauth_browser")
    if not browser_id:
        return home_notice("Браузер потерял сессию входа. Откройте сайт по адресу из настроек Redirect URI и войдите снова.")
    if len(states) != 1 or not PROTOCOL_TOKEN.fullmatch(states[0]):
        return home_notice("Запрос входа недействителен или устарел. Начните вход заново.")

    verifier = auth_store().consume_attempt(states[0], browser_id)
    if verifier is None:
        return home_notice("Запрос входа недействителен или устарел. Начните вход заново.")

    session.pop("oauth_browser", None)
    return_to_magic = session.pop("oauth_magic_state", None) == states[0]
    if "error" in request.args:
        return home_notice(PROVIDER_NOTICES.get(request.args["error"], "Яндекс не подтвердил вход. Повторите попытку."))

    codes = request.args.getlist("code")
    if len(codes) != 1 or not codes[0] or len(codes[0]) > 1024:
        return home_notice("Яндекс не вернул действительный код входа. Начните вход заново.")

    try:
        profile = yandex().fetch_profile(codes[0], verifier)
    except YandexAuthError as error:
        current_app.logger.warning("Yandex OAuth: %s %s", error, error.code or "")
        return home_notice(PROVIDER_NOTICES.get(error.code, "Не удалось завершить вход через Яндекс. Повторите попытку."))

    session_id = secrets.token_urlsafe(32)
    auth_store().create_session(
        session_id,
        profile,
        int(current_app.permanent_session_lifetime.total_seconds()),
        previous_id=session.get("user_session"),
    )
    session.clear()
    session.permanent = True
    session["user_session"] = session_id
    csrf_token()
    return redirect(magic_path() if return_to_magic else url_for("main.index"), code=303)


@bp.post("/logout")
def logout():
    session_id = session.get("user_session")
    if session_id:
        auth_store().revoke_session(session_id)
    session.clear()
    return redirect(url_for("main.index"), code=303)


@bp.get("/api/me")
def me():
    return jsonify(authenticated=g.user is not None, user=g.user)
