from flask import Flask, request
from werkzeug.serving import WSGIRequestHandler

from config import configure
from routes import auth, main, nova
from services.auth_store import AuthStore
from services.nova_memory import NovaMemory
from services.yandex_auth import YandexOAuth


def create_app(test_config=None):
    app = Flask(__name__, static_folder=None)
    configure(app, test_config)
    app.extensions["auth_store"] = AuthStore(app.config["AUTH_DB_PATH"])
    app.extensions["nova_memory"] = NovaMemory(app.config["NOVA_MEMORY_DB_PATH"])
    app.extensions["yandex_oauth"] = YandexOAuth(
        app.config["YANDEX_CLIENT_ID"],
        app.config["YANDEX_CLIENT_SECRET"],
        app.config["YANDEX_REDIRECT_URI"],
        request_avatar=app.config["YANDEX_REQUEST_AVATAR"],
    )
    auth.init_security(app)
    app.register_blueprint(main.bp)
    app.register_blueprint(auth.bp)
    app.register_blueprint(nova.bp)

    @app.after_request
    def add_response_headers(response):
        if request.endpoint != "main.asset":
            response.headers["Cache-Control"] = "private, no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://avatars.yandex.net; "
            "base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        if request.endpoint == "main.magic" or (
            request.endpoint == "main.asset" and request.view_args == {"folder": "js", "filename": "magic/tracking-worker.js"}
        ):
            response.headers["Content-Security-Policy"] += "; script-src 'self' 'wasm-unsafe-eval'"
        if request.endpoint == "main.magic":
            response.headers["Permissions-Policy"] = "camera=(self), microphone=()"
        if app.config["APP_ENV"] == "production":
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    return app


class DevelopmentRequestHandler(WSGIRequestHandler):
    def log_request(self, *args, **kwargs):
        # The OAuth callback query contains a short-lived authorization code.
        original_path = self.path
        self.path = original_path.split("?", 1)[0]
        try:
            super().log_request(*args, **kwargs)
        finally:
            self.path = original_path


app = create_app()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False, request_handler=DevelopmentRequestHandler)
