import os
import secrets
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv


def configure(app, overrides=None):
    load_dotenv(Path(app.root_path) / ".env")
    trusted_hosts = os.getenv("FLASK_TRUSTED_HOSTS", "").split(",")
    app.config.from_mapping(
        APP_ENV=os.getenv("APP_ENV", "development").strip().lower(),
        SECRET_KEY=os.getenv("FLASK_SECRET_KEY", "").strip(),
        YANDEX_CLIENT_ID=os.getenv("YANDEX_CLIENT_ID", "").strip(),
        YANDEX_CLIENT_SECRET=os.getenv("YANDEX_CLIENT_SECRET", "").strip(),
        YANDEX_REQUEST_AVATAR=os.getenv("YANDEX_REQUEST_AVATAR", "").strip() == "1",
        YANDEX_REDIRECT_URI=os.getenv("YANDEX_REDIRECT_URI", "http://127.0.0.1:5000/auth/callback").strip(),
        MELIOUS_API_KEY=os.getenv("MELIOUS_API_KEY", "").strip(),
        NOVA_MEMORY_DB_PATH=os.getenv("NOVA_MEMORY_DB_PATH", "").strip() or Path(app.instance_path) / "nova-memory.sqlite3",
        NOVA_QUOTA_DB_PATH=Path(app.instance_path) / "nova-quota.sqlite3",
        AUTH_DB_PATH=os.getenv("AUTH_DB_PATH", "").strip() or Path(app.instance_path) / "portfolio-auth.sqlite3",
        OAUTH_STATE_TTL_SECONDS=600,
        PERMANENT_SESSION_LIFETIME=timedelta(hours=2),
        SESSION_COOKIE_NAME="portfolio_session",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_REFRESH_EACH_REQUEST=False,
        TRUSTED_HOSTS=[host.strip() for host in trusted_hosts if host.strip()] or None,
        MAX_CONTENT_LENGTH=64 * 1024,
    )
    if overrides:
        app.config.update(overrides)

    production = app.config["APP_ENV"] == "production"
    app.config["SESSION_COOKIE_SECURE"] = production
    key = app.config["SECRET_KEY"]
    if production and (not key or len(key) < 32 or len(set(key)) < 12):
        raise RuntimeError("В production задайте случайный FLASK_SECRET_KEY длиной не менее 32 символов.")
    if not key:
        app.config["SECRET_KEY"] = secrets.token_hex(32)
    if production:
        app.config["DEBUG"] = False

    if app.config["YANDEX_CLIENT_ID"] and app.config["YANDEX_CLIENT_SECRET"]:
        try:
            uri = urlsplit(app.config["YANDEX_REDIRECT_URI"])
            valid = (
                bool(uri.hostname)
                and uri.path.endswith("/auth/callback")
                and not (uri.username or uri.password or uri.query or uri.fragment)
                and (uri.scheme == "https" or (
                    not production and uri.scheme == "http" and uri.hostname in {"127.0.0.1", "localhost", "::1"}
                ))
            )
        except ValueError:
            valid = False
        if not valid:
            raise RuntimeError("YANDEX_REDIRECT_URI должен указывать на /auth/callback. В production требуется HTTPS.")
