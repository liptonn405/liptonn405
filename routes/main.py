from pathlib import Path

from flask import Blueprint, current_app, g, render_template, request, send_from_directory, session, url_for

from routes.auth import login_required

bp = Blueprint("main", __name__)


@bp.get("/")
def index():
    welcome = None
    if g.user and request.method == "GET":
        store = current_app.extensions["auth_store"]
        if store.consume_welcome(session["user_session"]):
            welcome = g.user["display_name"]
    magic_login = not g.user and request.args.getlist("next") == [url_for("main.magic")]
    return render_template("index.html", nova_welcome=welcome, magic_login=magic_login)


@bp.get("/magic")
@login_required
def magic():
    return render_template("magic.html")


@bp.get("/static/<any(css,js,images):folder>/<path:filename>")
def asset(folder, filename):
    # Only the existing public asset folders are served, not the repository root.
    return send_from_directory(Path(current_app.root_path) / folder, filename)
