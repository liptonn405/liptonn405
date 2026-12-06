import base64
import hashlib
import json
import secrets
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
import httpx
import requests
from flask import jsonify
from werkzeug.serving import WSGIRequestHandler

from app import DevelopmentRequestHandler, create_app
from routes.auth import login_required
from services.nova_chat import CONTEXT_TOKEN_BUDGET, MELIOUS_BASE_URL, MELIOUS_MODEL, REPLY_TOKENS, context_messages
from services.nova_memory import HISTORY_TURNS, NovaMemory
from services.yandex_auth import AUTHORIZE_URL, PROFILE_URL, TOKEN_URL

CLIENT_ID = "test-client-id"
CLIENT_SECRET = "test-client-secret"
ACCESS_TOKEN = "test-access-token"
REFRESH_TOKEN = "test-refresh-token"
REDIRECT_URI = "http://127.0.0.1:5000/auth/callback"
AVATAR_URL = "https://avatars.yandex.net/get-yapic/123/photo-456/islands-68"


@pytest.fixture
def app(tmp_path):
    instance = create_app({
        "APP_ENV": "development",
        "TESTING": True,
        "SERVER_NAME": "127.0.0.1:5000",
        "TRUSTED_HOSTS": None,
        "SECRET_KEY": secrets.token_hex(32),
        "AUTH_DB_PATH": tmp_path / "auth.sqlite3",
        "NOVA_QUOTA_DB_PATH": tmp_path / "nova-quota.sqlite3",
        "NOVA_MEMORY_DB_PATH": tmp_path / "nova-memory.sqlite3",
        "MELIOUS_API_KEY": "",
        "YANDEX_CLIENT_ID": CLIENT_ID,
        "YANDEX_CLIENT_SECRET": CLIENT_SECRET,
        "YANDEX_REQUEST_AVATAR": False,
        "YANDEX_REDIRECT_URI": REDIRECT_URI,
    })

    @instance.get("/test-protected")
    @login_required
    def protected():
        return jsonify(allowed=True)

    return instance


@pytest.fixture
def client(app):
    return app.test_client()


def response(data, status=200):
    return SimpleNamespace(status_code=status, json=lambda: data)


@pytest.fixture
def provider(monkeypatch):
    class Provider:
        def __init__(self):
            self.calls = []
            self.token_response = response({"access_token": ACCESS_TOKEN, "refresh_token": REFRESH_TOKEN})
            self.profile_response = response({
                "id": "1234",
                "client_id": CLIENT_ID,
                "display_name": "Алекс",
                "is_avatar_empty": False,
                "default_avatar_id": "123/photo-456",
                "default_email": "private@example.com",
                "default_phone": {"number": "private-phone"},
            })

        def post(self, url, **kwargs):
            self.calls.append(("POST", url, kwargs))
            if isinstance(self.token_response, Exception):
                raise self.token_response
            return self.token_response

        def get(self, url, **kwargs):
            self.calls.append(("GET", url, kwargs))
            return self.profile_response

    fake = Provider()
    monkeypatch.setattr("services.yandex_auth.requests.post", fake.post)
    monkeypatch.setattr("services.yandex_auth.requests.get", fake.get)
    return fake


def begin_login(client):
    response = client.get("/login?next=https://external.invalid")
    assert response.status_code == 302
    endpoint, query = response.location.split("?", 1)
    assert endpoint == AUTHORIZE_URL
    return {key: values[0] for key, values in parse_qs(query).items()}


def finish_login(client, state):
    return client.get("/auth/callback", query_string={
        "state": state, "code": "test-provider-code", "next": "https://external.invalid",
    })


def sign_in(client):
    result = finish_login(client, begin_login(client)["state"])
    assert result.status_code == 303
    assert result.location == "/"


def test_guest_portfolio_uses_local_assets_and_hides_magic(client):
    response = client.get("/")
    html = response.get_data(as_text=True)
    assert response.status_code == 200
    assert "NOVA — companion" in html
    assert 'href="/login"' in html
    assert 'data-status-url="/api/me"' in html
    assert "https://github.com/liptonn405/nova-windows" in html
    assert 'target="_blank" rel="noopener noreferrer"' in html
    assert 'href="/magic"' not in html

    for asset in ["css/style.css", "js/terminal.js", "js/nova.js", "js/account.js", "images/photo.jpg", "images/gif.gif"]:
        assert f'"/static/{asset}"' in html
        result = client.get(f"/static/{asset}")
        assert result.status_code == 200
        assert result.data

    assert client.get("/static/config.py").status_code == 404
    assert client.get("/static/css/../../app.py").status_code == 404
    assert client.get("/.env").status_code == 404


def test_guest_home_api_and_protected_redirect(client):
    assert client.get("/api/me").json == {"authenticated": False, "user": None}
    response = client.get("/test-protected?next=https://external.invalid")
    assert response.status_code == 302
    assert response.location == "/login"


def nova_headers(client):
    homepage = client.get("/").get_data(as_text=True)
    with client.session_transaction() as browser_session:
        token = browser_session["csrf_token"]
    assert f'name="csrf_token" value="{token}"' in homepage
    return {"X-CSRF-Token": token}


def mock_melious(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr("services.nova_chat.DefaultHttpxClient",
                        lambda **options: httpx.Client(transport=transport, **options))


def test_guest_can_message_nova_without_exposing_provider_details(app, client, monkeypatch):
    api_key = "private-melious-test-key"
    app.config["MELIOUS_API_KEY"] = api_key

    def complete(request):
        body = json.loads(request.content)
        assert str(request.url) == MELIOUS_BASE_URL + "/chat/completions"
        assert request.headers["Authorization"] == f"Bearer {api_key}"
        assert body["model"] == MELIOUS_MODEL
        assert body["messages"][-1] == {"role": "user", "content": "Привет!"}
        assert body["reasoning_effort"] == "none"
        assert body["max_tokens"] == REPLY_TOKENS == 100
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "Привет, посетитель!", "reasoning_content": "private"}}],
        })

    mock_melious(monkeypatch, complete)
    headers = nova_headers(client)
    result = client.post("/api/nova/chat", json={"message": "  Привет!  "}, headers=headers)
    assert result.status_code == 200
    assert result.json == {"reply": "Привет, посетитель!"}
    assert result.headers["Cache-Control"] == "private, no-store"
    assert api_key not in client.get("/").get_data(as_text=True)
    assert client.get("/api/me").json["authenticated"] is False


def test_nova_requires_csrf_valid_message_and_configured_key(client):
    headers = nova_headers(client)
    assert client.post("/api/nova/chat", json={"message": "Привет"}).status_code == 400
    for message in ["   ", [], 5, "a" * 501]:
        invalid = client.post("/api/nova/chat", json={"message": message}, headers=headers)
        assert invalid.status_code == 400
        assert "error" in invalid.json
    unconfigured = client.post("/api/nova/chat", json={"message": "Привет"}, headers=headers)
    assert unconfigured.status_code == 503
    assert "ключ Melious" in unconfigured.json["error"]


@pytest.mark.parametrize("second_reply", ["Это портфолио Даниила Лиханова.", "Снова混合."])
def test_nova_retries_mixed_script_once_and_keeps_only_valid_answers(app, client, monkeypatch, second_reply):
    app.config["MELIOUS_API_KEY"] = "test-key"
    calls = []

    def complete(request):
        body = json.loads(request.content)
        calls.append(body)
        answer = ("Это портфолио混合.", second_reply, "Здесь есть раздел проектов.")[len(calls) - 1]
        return httpx.Response(200, json={"choices": [{"message": {"content": answer}}]})

    mock_melious(monkeypatch, complete)
    headers = nova_headers(client)
    result = client.post("/api/nova/chat", json={"message": "Что это за сайт?"}, headers=headers)
    assert len(calls) == 2
    assert calls[1]["messages"][-1] == calls[0]["messages"][-1]
    assert "используя кириллицу" in calls[1]["messages"][0]["content"]
    valid = second_reply.startswith("Это")
    assert result.status_code == (200 if valid else 502)
    assert "混合" not in result.get_data(as_text=True)
    followup = client.post("/api/nova/chat", json={"message": "А что в проектах?"}, headers=headers)
    assert followup.status_code == 200
    assert len(calls[2]["messages"]) == (4 if valid else 2)


def test_nova_context_skips_old_mixed_answers_and_preserves_requested_translation():
    messages = context_messages("А дальше?", [
        ("Расскажи о проектах", "Есть 项目 проектов."),
        ("Переведи «привет» на китайский", "你好"),
    ])
    assert [entry["content"] for entry in messages[1:]] == [
        "Переведи «привет» на китайский", "你好", "А дальше?",
    ]


@pytest.mark.parametrize(("upstream_status", "data", "status", "message"), [
    (429, {"error": {"type": "billing_error", "code": "billing_insufficient_balance"}}, 402, "баланс Melious"),
    (429, {"error": {"code": "insufficient_quota"}}, 402, "баланс Melious"),
    (429, {"error": {"type": "billing_error", "code": "billing_hold_creation_failed"}}, 503, "оплату"),
    (429, {}, 429, "Слишком много запросов"),
    (401, {"error": {"code": "invalid_api_key", "message": "private"}}, 502, "отклонил ключ"),
    (200, {"choices": []}, 502, "пустой ответ"),
    (None, None, 504, "не успел ответить"),
])
def test_nova_handles_provider_errors(app, client, monkeypatch, upstream_status, data, status, message):
    app.config["MELIOUS_API_KEY"] = "test-key"
    calls = []

    def complete(request):
        calls.append(request)
        if upstream_status is None:
            raise httpx.ReadTimeout("private", request=request)
        return httpx.Response(upstream_status, json=data)

    mock_melious(monkeypatch, complete)
    result = client.post("/api/nova/chat", json={"message": "Привет"}, headers=nova_headers(client))
    assert result.status_code == status
    assert message in result.json["error"]
    assert "private" not in result.json["error"]
    assert len(calls) == 1


def test_nova_rate_limit_prevents_extra_provider_calls(app, client, monkeypatch):
    app.config["MELIOUS_API_KEY"] = "test-key"
    calls = []

    def complete(request):
        calls.append(request)
        return httpx.Response(200, json={"choices": [{"message": {"content": "Привет!"}}]})

    mock_melious(monkeypatch, complete)
    headers = nova_headers(client)
    for _ in range(6):
        assert client.post("/api/nova/chat", json={"message": "Привет"}, headers=headers).status_code == 200
    assert client.post("/api/nova/chat", json={"message": "Привет"}, headers=headers).status_code == 429
    assert len(calls) == 6


def test_nova_remembers_guest_turns_and_clears_only_the_current_memory(app, client, monkeypatch):
    app.config["MELIOUS_API_KEY"] = "test-key"
    requests_seen = []

    def complete(request):
        requests_seen.append(json.loads(request.content)["messages"])
        return httpx.Response(200, json={"choices": [{"message": {"content": "Запомнил."}}]})

    mock_melious(monkeypatch, complete)
    other = app.test_client()
    headers, other_headers = nova_headers(client), nova_headers(other)
    assert client.post("/api/nova/chat", json={"message": "Я изучаю C++"}, headers=headers).status_code == 200
    assert other.post("/api/nova/chat", json={"message": "Я изучаю Python"}, headers=other_headers).status_code == 200
    assert len(requests_seen[-1]) == 2
    assert client.post("/api/nova/chat", json={"message": "Что я изучаю?"}, headers=headers).status_code == 200
    assert requests_seen[-1][1:-1] == [
        {"role": "user", "content": "Я изучаю C++"},
        {"role": "assistant", "content": "Запомнил."},
    ]
    assert all(fact in requests_seen[-1][0]["content"] for fact in (
        "цифровой помощник", "брейкинг", "IEEE 754", "Хаффмана", "/home/visitor/portfolio", "Telekinesis Lab",
    ))
    app.config["MELIOUS_API_KEY"] = ""
    assert client.post("/api/nova/chat", json={"message": "/clear"}).status_code == 400
    cleared = client.post("/api/nova/chat", json={"message": "/clear"}, headers=headers)
    assert cleared.json == {"reply": "Память NOVA очищена."}
    assert len(requests_seen) == 3
    app.config["MELIOUS_API_KEY"] = "test-key"
    assert client.post("/api/nova/chat", json={"message": "Снова привет"}, headers=headers).status_code == 200
    assert len(requests_seen[-1]) == 2
    assert other.post("/api/nova/chat", json={"message": "И что я изучаю?"}, headers=other_headers).status_code == 200
    assert requests_seen[-1][1]["content"] == "Я изучаю Python"


def test_nova_account_memory_follows_the_yandex_id_and_survives_new_sessions(app, client, provider, monkeypatch):
    app.config["MELIOUS_API_KEY"] = "test-key"
    requests_seen = []

    def complete(request):
        requests_seen.append(json.loads(request.content)["messages"])
        return httpx.Response(200, json={"choices": [{"message": {"content": "Хорошо."}}]})

    mock_melious(monkeypatch, complete)
    assert client.post("/api/nova/chat", json={"message": "История гостя"}, headers=nova_headers(client)).status_code == 200
    sign_in(client)
    assert client.post("/api/nova/chat", json={"message": "История аккаунта"}, headers=nova_headers(client)).status_code == 200
    assert len(requests_seen[-1]) == 2
    same_user = app.test_client()
    sign_in(same_user)
    assert same_user.post("/api/nova/chat", json={"message": "Продолжим"}, headers=nova_headers(same_user)).status_code == 200
    assert requests_seen[-1][1]["content"] == "История аккаунта"
    provider.profile_response = response({"id": "different-id", "client_id": CLIENT_ID, "display_name": "Алекс"})
    other_user = app.test_client()
    sign_in(other_user)
    assert other_user.post("/api/nova/chat", json={"message": "Мой чат"}, headers=nova_headers(other_user)).status_code == 200
    assert len(requests_seen[-1]) == 2


def test_nova_memory_persists_and_clear_invalidates_an_inflight_reply(tmp_path):
    path = tmp_path / "nova.sqlite3"
    memory = NovaMemory(path)
    token, history = memory.start("visitor")
    assert history == []
    assert NovaMemory(path).start("visitor") is None
    assert memory.finish("visitor", token, "Первое", "Ответ")
    reopened = NovaMemory(path)
    pending, history = reopened.start("visitor")
    assert history == [("Первое", "Ответ")]
    memory.clear("visitor")
    following, history = reopened.start("visitor")
    assert history == []
    assert not reopened.finish("visitor", pending, "Устаревшее", "Ответ")
    assert reopened.finish("visitor", following, "Новое", "Ответ")


def test_nova_intro_and_existing_history_omit_owner_name(app, client, monkeypatch, tmp_path):
    app.config["MELIOUS_API_KEY"] = "test-key"
    calls = []

    def complete(request):
        body = request.content.decode()
        calls.append(body)
        assert "Лиханов" not in body
        assert "цифровой помощник этого сайта" in body
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "Я помощник создателя Даниила Лиханова."}}],
        })

    mock_melious(monkeypatch, complete)
    result = client.post("/api/nova/chat", json={"message": "Кто ты?"}, headers=nova_headers(client))
    assert result.status_code == 200
    assert result.json["reply"].startswith("Я NOVA, цифровой помощник")
    assert "создателя" not in result.json["reply"]
    assert not calls
    result = client.post("/api/nova/chat", json={"message": "Чем ты можешь помочь?"}, headers=nova_headers(client))
    assert result.status_code == 200 and len(calls) == 1
    assert "Лиханов" not in result.json["reply"]

    path = tmp_path / "legacy.sqlite3"
    memory = NovaMemory(path)
    with memory.connection() as db:
        db.execute("PRAGMA user_version = 0")
        db.execute("INSERT INTO nova_turns (owner, message, reply) VALUES (?, ?, ?)", (
            "visitor", "Кто такой Даниил Лиханов?", "Он автор этого сайта.",
        ))
    _, history = NovaMemory(path).start("visitor")
    assert history == [("Кто такой автор портфолио?", "Он автор этого сайта.")]
    with memory.connection() as db:
        assert "Лиханов" not in db.execute("SELECT message FROM nova_turns").fetchone()[0]


@pytest.mark.parametrize("text", ["кратко", "🙂" * 320])
def test_nova_context_keeps_complete_recent_turns_within_budget(text):
    history = [(f"{index}: {text}", text) for index in range(HISTORY_TURNS)]
    messages = context_messages("Что дальше?", history)
    assert len(messages) <= 20
    assert (len(messages) - 2) % 2 == 0
    assert sum(len(message["content"].encode("utf-8")) + 16 for message in messages) + 32 + REPLY_TOKENS <= CONTEXT_TOKEN_BUDGET
    assert messages[-3]["content"] == history[0][0]
    assert messages[-1]["content"] == "Что дальше?"


def test_magic_requires_session_and_login_returns_to_magic(client, provider):
    guest = client.get("/magic")
    assert guest.status_code == 302 and guest.location == "/?next=/magic"
    guest_home = client.get(guest.location).get_data(as_text=True)
    assert "Чтобы открыть /magic, войди через Яндекс" in guest_home
    assert 'href="/login?next=/magic"' in guest_home
    assert 'href="/magic"' not in guest_home

    redirect_to_yandex = client.get("/login?next=/magic")
    state = parse_qs(urlsplit(redirect_to_yandex.location).query)["state"][0]
    callback = finish_login(client, state)
    assert callback.status_code == 303 and callback.location == "/magic"
    lab = client.get(callback.location)
    assert lab.status_code == 200 and lab.headers["Cache-Control"] == "private, no-store"
    assert b"Telekinesis <span>Lab</span>" in lab.data
    assert b"<canvas" in lab.data and b"muted autoplay playsinline" in lab.data
    assert b"/static/js/magic/lab.mjs" in lab.data
    assert lab.headers["Permissions-Policy"] == "camera=(self), microphone=()"
    assert "script-src 'self' 'wasm-unsafe-eval'" in lab.headers["Content-Security-Policy"]
    worker = client.get("/static/js/magic/tracking-worker.js")
    assert worker.status_code == 200 and "wasm-unsafe-eval" in worker.headers["Content-Security-Policy"]
    for asset in ("css/magic.css", "js/magic/lab.mjs", "js/magic/gestures.mjs"):
        assert client.get(f"/static/{asset}").status_code == 200
    for asset in ("js/magic.js", "images/magic/reveal.webp", "images/magic/reveal.wav"):
        assert client.get(f"/static/{asset}").status_code == 404
    assert client.get("/login?next=/magic").location == "/magic"
    home = client.get("/")
    assert "wasm-unsafe-eval" not in home.headers["Content-Security-Policy"]
    signed_in = home.get_data(as_text=True)
    assert signed_in.count('href="/magic"') == 2
    assert 'class="account-menu"' in signed_in and 'href="/login"' not in signed_in

    with client.session_transaction() as browser_session:
        csrf = browser_session["csrf_token"]
    assert client.post("/logout", data={"csrf_token": csrf}).status_code == 303
    assert client.get("/magic").location == "/?next=/magic"
    assert 'href="/magic"' not in client.get("/").get_data(as_text=True)


def test_local_login_switches_to_callback_host_before_creating_cookie(client, provider):
    request = client.get("/login?next=/magic", base_url="http://localhost:5000")
    assert request.location == "http://127.0.0.1:5000/login?next=/magic"
    assert "Set-Cookie" not in request.headers
    state = parse_qs(urlsplit(client.get(request.location).location).query)["state"][0]
    assert finish_login(client, state).location == "/magic"
    assert client.get("/api/me").json["authenticated"] is True


def test_yandex_portrait_is_only_requested_when_enabled(app, client):
    assert "optional_scope" not in begin_login(client)
    app.extensions["yandex_oauth"].request_avatar = True
    assert begin_login(client)["optional_scope"] == "login:avatar"


def test_provider_scope_error_is_reported_without_internal_details(client, provider):
    state = begin_login(client)["state"]
    result = client.get("/auth/callback", query_string={
        "state": state, "error": "invalid_scope", "error_description": "provider-internal-data",
    }, follow_redirects=True)
    assert "Яндекс отклонил запрошенные права доступа" in result.get_data(as_text=True)
    assert b"provider-internal-data" not in result.data


@pytest.mark.parametrize("next_query", ("//external.invalid", "https://external.invalid", "/magic?x=1"))
def test_magic_login_only_accepts_exact_internal_destination(client, provider, next_query):
    login = client.get("/login", query_string={"next": next_query})
    state = parse_qs(urlsplit(login.location).query)["state"][0]
    callback = client.get("/auth/callback", query_string={
        "state": state, "code": "test-provider-code", "next": "/magic",
    })
    assert callback.status_code == 303 and callback.location == "/"


def test_unconfigured_login_returns_to_portfolio(app, client, provider):
    app.extensions["yandex_oauth"].client_id = ""
    result = client.get("/login", follow_redirects=True)
    assert result.status_code == 200
    assert "Вход через Яндекс пока не настроен" in result.get_data(as_text=True)
    assert provider.calls == []
    assert client.get("/api/me").json["authenticated"] is False


def test_code_flow_pkce_profile_and_one_time_welcome(client, provider, app):
    query = begin_login(client)
    assert query["client_id"] == CLIENT_ID
    assert query["response_type"] == "code"
    assert query["redirect_uri"] == REDIRECT_URI
    assert query["scope"] == "login:info"
    assert "optional_scope" not in query
    assert query["code_challenge_method"] == "S256"
    assert len(query["state"]) == 43
    assert CLIENT_SECRET not in str(query)
    assert "next" not in query
    assert finish_login(client, query["state"]).location == "/"

    _, token_url, token_request = provider.calls[0]
    assert token_url == TOKEN_URL
    assert token_request["data"]["grant_type"] == "authorization_code"
    assert token_request["data"]["code"] == "test-provider-code"
    assert token_request["auth"] == (CLIENT_ID, CLIENT_SECRET)
    verifier = token_request["data"]["code_verifier"]
    assert len(verifier) >= 43
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    assert base64.urlsafe_b64encode(digest).decode().rstrip("=") == query["code_challenge"]

    assert provider.calls[1][1] == PROFILE_URL
    assert provider.calls[1][2]["headers"] == {"Authorization": f"OAuth {ACCESS_TOKEN}"}
    assert all(call[2]["timeout"] and call[2]["allow_redirects"] is False for call in provider.calls)

    identity = client.get("/api/me")
    assert identity.json == {
        "authenticated": True,
        "user": {"id": "1234", "display_name": "Алекс", "avatar_url": AVATAR_URL},
    }
    assert identity.headers["Cache-Control"] == "private, no-store"
    assert client.get("/test-protected").json == {"allowed": True}
    assert client.head("/").status_code == 200
    html = client.get("/").get_data(as_text=True)
    assert 'data-welcome-name="Алекс"' in html
    assert "data-welcome-name" not in client.get("/").get_data(as_text=True)
    for value in (CLIENT_SECRET, ACCESS_TOKEN, REFRESH_TOKEN, "private@example.com", "private-phone"):
        assert value not in html and value not in identity.get_data(as_text=True)
        assert value.encode() not in app.extensions["auth_store"].path.read_bytes()

    with client.session_transaction() as cookie:
        assert set(cookie) == {"user_session", "csrf_token", "_permanent"}
    assert client.get_cookie("portfolio_session", domain="127.0.0.1").http_only
    assert client.get_cookie("portfolio_session", domain="127.0.0.1").same_site == "Lax"


@pytest.mark.parametrize("arguments", [
    {"code": "unexpected"},
    {"state": "x" * 43, "code": "unexpected"},
    [("state", "x" * 43), ("state", "y" * 43), ("code", "unexpected")],
])
def test_bad_state_cannot_authenticate(client, provider, arguments):
    begin_login(client)
    response = client.get("/auth/callback", query_string=arguments, follow_redirects=True)
    assert "Запрос входа недействителен" in response.get_data(as_text=True)
    assert provider.calls == []
    assert client.get("/api/me").json["authenticated"] is False


def test_copied_pre_login_cookie_cannot_replay_callback(app, client, provider):
    state = begin_login(client)["state"]
    old_cookie = client.get_cookie("portfolio_session", domain="127.0.0.1").value
    assert finish_login(client, state).status_code == 303
    assert len(provider.calls) == 2

    replay = app.test_client()
    replay.set_cookie("portfolio_session", old_cookie, domain="127.0.0.1")
    assert finish_login(replay, state).status_code == 303
    assert len(provider.calls) == 2
    assert replay.get("/api/me").json["authenticated"] is False


def test_atomic_consumption_across_connections(app):
    store = app.extensions["auth_store"]
    store.begin_attempt("state", "browser", "verifier", lifetime=600)

    def consume(_):
        return store.consume_attempt("state", "browser")

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(consume, range(2)))
    assert results.count("verifier") == 1
    assert results.count(None) == 1


def test_callback_is_bound_to_the_browser(app, client, provider):
    state = begin_login(client)["state"]
    stranger = app.test_client()
    begin_login(stranger)
    bad = stranger.get("/auth/callback", query_string={"state": state, "code": "stranger"}, follow_redirects=True)
    assert "Запрос входа недействителен" in bad.get_data(as_text=True)
    assert provider.calls == []
    finish_login(client, state)
    assert client.get("/api/me").json["authenticated"] is True


def test_expired_oauth_attempt_is_rejected(client, provider, app):
    state = begin_login(client)["state"]
    with app.extensions["auth_store"].connection() as db:
        db.execute("UPDATE oauth_attempts SET expires_at = 0")
    result = client.get("/auth/callback", query_string={"state": state, "code": "expired"}, follow_redirects=True)
    assert "Запрос входа недействителен" in result.get_data(as_text=True)
    assert provider.calls == []


def test_user_declining_consumes_state_and_error_details_are_hidden(client, provider):
    state = begin_login(client)["state"]
    result = client.get("/auth/callback", query_string={
        "state": state, "error": "access_denied", "error_description": "provider-internal-data",
    }, follow_redirects=True)
    assert "Вход через Яндекс отменён" in result.get_data(as_text=True)
    assert "provider-internal-data" not in result.get_data(as_text=True)
    finish_login(client, state)
    assert provider.calls == []


def test_missing_code_consumes_valid_attempt(client, provider):
    state = begin_login(client)["state"]
    result = client.get("/auth/callback", query_string={"state": state}, follow_redirects=True)
    assert "не вернул действительный код" in result.get_data(as_text=True)
    finish_login(client, state)
    assert provider.calls == []


@pytest.mark.parametrize("failure", ["timeout", "bad-code", "bad-token", "profile-http", "profile-client"])
def test_provider_failures_are_safe(client, provider, failure, caplog):
    if failure == "timeout":
        provider.token_response = requests.Timeout("private exception " + CLIENT_SECRET)
    elif failure == "bad-code":
        provider.token_response = response({"error": "invalid_grant"}, 400)
    elif failure == "bad-token":
        provider.token_response = response({"access_token": "\ninvalid"})
    elif failure == "profile-http":
        provider.profile_response = response({"private": ACCESS_TOKEN}, 503)
    else:
        provider.profile_response = response({"id": "1234", "client_id": "another-app"})

    state = begin_login(client)["state"]
    finish_login(client, state)
    body = client.get("/").get_data(as_text=True)
    assert "Не удалось завершить вход через Яндекс" in body
    for secret in (CLIENT_SECRET, ACCESS_TOKEN, "test-provider-code"):
        assert secret not in body and secret not in caplog.text
    assert client.get("/api/me").json["authenticated"] is False


def test_profile_rendering_escapes_text_and_rejects_an_unsafe_avatar(client, provider):
    display_name = '"><script>alert(42)</script>'
    provider.profile_response = response({
        "id": "1234", "client_id": CLIENT_ID, "display_name": display_name,
        "is_avatar_empty": False, "default_avatar_id": "https://external.invalid/avatar",
    })
    sign_in(client)
    html = client.get("/").get_data(as_text=True)
    assert "<script>alert(42)</script>" not in html
    assert "&lt;script&gt;alert(42)&lt;/script&gt;" in html
    assert client.get("/api/me").json["user"]["avatar_url"] is None


def test_logout_is_post_only_and_requires_csrf(client, provider, app):
    sign_in(client)
    assert client.get("/logout").status_code == 405
    assert client.post("/logout").status_code == 400
    assert client.post("/logout", data={"csrf_token": "ошибка"}).status_code == 400
    assert client.get("/api/me").json["authenticated"] is True

    signed_cookie = client.get_cookie("portfolio_session", domain="127.0.0.1").value
    with client.session_transaction() as cookie:
        token = cookie["csrf_token"]
    response = client.post("/logout", data={"csrf_token": token})
    assert response.status_code == 303 and response.location == "/"
    assert client.get_cookie("portfolio_session", domain="127.0.0.1") is None
    assert not client.get("/api/me").json["authenticated"]
    assert "data-welcome-name" not in client.get("/").get_data(as_text=True)

    stolen = app.test_client()
    stolen.set_cookie("portfolio_session", signed_cookie, domain="127.0.0.1")
    assert not stolen.get("/api/me").json["authenticated"]


def test_server_session_expiration(client, provider, app):
    sign_in(client)
    with app.extensions["auth_store"].connection() as db:
        db.execute("UPDATE user_sessions SET expires_at = 0")
    assert client.get("/api/me").json == {"authenticated": False, "user": None}


def test_production_requires_secret_and_https_callback(app, tmp_path):
    config = {
        "APP_ENV": "production",
        "SECRET_KEY": None,
        "AUTH_DB_PATH": tmp_path / "production.sqlite3",
        "YANDEX_CLIENT_ID": CLIENT_ID,
        "YANDEX_CLIENT_SECRET": CLIENT_SECRET,
        "YANDEX_REDIRECT_URI": REDIRECT_URI,
    }
    with pytest.raises(RuntimeError, match="FLASK_SECRET_KEY"):
        create_app(config)
    config["SECRET_KEY"] = secrets.token_hex(32)
    with pytest.raises(RuntimeError, match="HTTPS"):
        create_app(config)

    config["YANDEX_REDIRECT_URI"] = "https://example.com/auth/callback"
    production = create_app(config)
    response = production.test_client().get("/login", base_url="https://example.com")
    assert "Secure" in response.headers["Set-Cookie"]
    assert "HttpOnly" in response.headers["Set-Cookie"]
    assert "SameSite=Lax" in response.headers["Set-Cookie"]
    assert response.headers["Strict-Transport-Security"] == "max-age=31536000"


def test_development_access_log_omits_oauth_query(monkeypatch):
    seen = []
    monkeypatch.setattr(WSGIRequestHandler, "log_request", lambda self, *args, **kwargs: seen.append(self.path))
    handler = DevelopmentRequestHandler.__new__(DevelopmentRequestHandler)
    handler.path = "/auth/callback?code=private-code&state=private-state"
    handler.log_request()
    assert seen == ["/auth/callback"]
    assert handler.path.endswith("state=private-state")
