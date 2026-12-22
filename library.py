"""Local administrator and persistent viewing library."""
import math
import re
import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import click
from flask import abort, jsonify, redirect, render_template, request, send_from_directory, session
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

BUILT_IN_TAGS = ("Watch Later", "Watching", "Completed")


def install_library(app):
    app.config.update(
        SECRET_KEY=secrets.token_hex(32),
        SESSION_COOKIE_NAME="anime_library",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
        MAX_CONTENT_LENGTH=16384,
        LIBRARY_DB=Path(app.instance_path) / "library.sqlite3",
    )

    def database():
        path = Path(app.config["LIBRARY_DB"])
        path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path)
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK(id=1), password TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS tags (name TEXT PRIMARY KEY COLLATE NOCASE);
            CREATE TABLE IF NOT EXISTS saved (
                anime TEXT NOT NULL, tag TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY(anime, tag)
            );
            CREATE TABLE IF NOT EXISTS posters (
                anime TEXT PRIMARY KEY, url TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS dismissed_episodes (
                anime TEXT NOT NULL, episode TEXT NOT NULL, PRIMARY KEY(anime, episode)
            );
            CREATE TABLE IF NOT EXISTS history (
                anime TEXT NOT NULL, episode TEXT NOT NULL, title TEXT NOT NULL,
                position REAL NOT NULL, completed INTEGER NOT NULL, updated REAL NOT NULL,
                PRIMARY KEY(anime, episode)
            );
        """)
        return db

    @app.cli.command("set-admin")
    @click.password_option(confirmation_prompt=True)
    def set_admin(password):
        """Set or reset the local administrator password."""
        if len(password) < 12:
            raise click.ClickException("Use at least 12 characters.")
        with closing(database()) as db, db:
            db.execute("INSERT OR REPLACE INTO admin VALUES (1, ?)", (generate_password_hash(password),))
        click.echo("Administrator password saved. Restart the server to invalidate existing sessions.")

    def token():
        return session.setdefault("csrf", secrets.token_urlsafe(32))

    def verify_token(value):
        if not isinstance(value, str) or not secrets.compare_digest(token(), value):
            abort(403, description="This session could not verify the request. Refresh and try again.")

    @app.errorhandler(HTTPException)
    def http_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description), error.code
        return error

    @app.before_request
    def require_admin():
        if session.get("admin") or request.endpoint in {"login", "player_asset"}:
            return
        if request.path.startswith("/api/"):
            return jsonify(error="Sign in required."), 401
        return redirect("/login")

    @app.route("/login", methods=["GET", "POST"])
    def login():
        error = ""
        with closing(database()) as db:
            admin = db.execute("SELECT password FROM admin WHERE id=1").fetchone()
        if request.method == "POST":
            verify_token(request.form.get("csrf"))
            if admin and check_password_hash(admin["password"], request.form.get("password", "")):
                session.clear()
                session["admin"] = True
                token()
                return redirect("/")
            error = "Incorrect password."
        return render_template("login.html", csrf=token(), configured=bool(admin), error=error)

    @app.post("/logout")
    def logout():
        verify_token(request.headers.get("X-CSRF-Token"))
        session.clear()
        return "", 204

    @app.get("/")
    @app.get("/player.html")
    def player():
        return send_from_directory(app.root_path, "player.html")

    @app.get('/<any("player.css","library.js","icon.svg","apple-touch-icon.png","icon-192.png","icon-512.png","manifest.webmanifest","offline.html","offline.css","offline-app.js","offline-core.mjs","offline-store.mjs","offline-register.js","offline-sw.js","playback-progress.js"):asset>')
    @app.get('/vendor/<any("hls-1.7.5.min.js","hls-LICENSE.txt"):asset>')
    def player_asset(asset):
        directory = Path(app.root_path) / "vendor" if request.path.startswith("/vendor/") else app.root_path
        response = send_from_directory(directory, asset)
        if asset == "offline-sw.js":
            response.headers["Cache-Control"] = "no-cache"
        return response

    def text(data, name, limit):
        value = data.get(name)
        if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
            abort(400)
        return value.strip()

    @app.get("/api/library")
    def library():
        with closing(database()) as db:
            tags = [row["name"] for row in db.execute("SELECT name FROM tags ORDER BY name")]
            saved = [dict(row) for row in db.execute("SELECT saved.*, posters.url AS poster FROM saved LEFT JOIN posters USING (anime) ORDER BY title, tag")]
            history = [dict(row) for row in db.execute("""
                SELECT history.*, posters.url AS poster, dismissed_episodes.anime IS NOT NULL AS dismissed
                FROM history LEFT JOIN dismissed_episodes USING (anime, episode)
                LEFT JOIN posters USING (anime)
                ORDER BY updated DESC
            """)]
        return jsonify(csrf=token(), tags=[*BUILT_IN_TAGS, *tags], saved=saved, history=history)

    @app.post("/api/library/<action>")
    def edit_library(action):
        verify_token(request.headers.get("X-CSRF-Token"))
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            abort(400, description="Send a valid JSON object.")
        with closing(database()) as db, db:
            if action == "tag":
                tag = text(data, "tag", 40)
                if tag.casefold() not in {name.casefold() for name in BUILT_IN_TAGS}:
                    db.execute("INSERT OR IGNORE INTO tags VALUES (?)", (tag,))
                return "", 204

            anime = text(data, "anime", 20)
            if not re.fullmatch(r"[0-9]+", anime):
                abort(400)
            if action in {"poster", "save", "progress"} and data.get("poster"):
                poster = text(data, "poster", 4096)
                if not re.fullmatch(r"/api/proxy/img\?u=[A-Za-z0-9_%+=/-]+", poster):
                    abort(400)
                db.execute("INSERT OR REPLACE INTO posters VALUES (?, ?)", (anime, poster))
            if action == "poster":
                return "", 204
            if action in {"save", "unsave"}:
                tag = text(data, "tag", 40)
                if tag not in BUILT_IN_TAGS and not db.execute("SELECT 1 FROM tags WHERE name = ?", (tag,)).fetchone():
                    abort(400)
                if action == "save":
                    db.execute("INSERT OR REPLACE INTO saved VALUES (?, ?, ?)", (anime, tag, text(data, "title", 300)))
                else:
                    db.execute("DELETE FROM saved WHERE anime=? AND tag=?", (anime, tag))
                return "", 204

            episode = text(data, "episode", 20)
            if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", episode):
                abort(400)
            if action == "remove":
                db.execute("DELETE FROM history WHERE anime=? AND episode=?", (anime, episode))
                db.execute("DELETE FROM dismissed_episodes WHERE anime=? AND episode=?", (anime, episode))
            elif action == "restore":
                db.execute("DELETE FROM dismissed_episodes WHERE anime=? AND episode=?", (anime, episode))
            elif action == "dismiss":
                db.execute("INSERT OR IGNORE INTO dismissed_episodes VALUES (?, ?)", (anime, episode))
            elif action == "progress":
                position = data.get("position")
                if type(position) not in (int, float) or not 0 <= position <= 86400 or not math.isfinite(position):
                    abort(400)
                now = time.time()
                updated = data.get("playedAt", now)
                if type(updated) not in (int, float) or not math.isfinite(updated) or updated <= 0:
                    abort(400)
                updated = min(updated, now)
                db.execute(
                    """INSERT INTO history VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(anime, episode) DO UPDATE SET
                        title=CASE WHEN excluded.updated >= history.updated THEN excluded.title ELSE history.title END,
                        position=CASE WHEN MAX(history.completed, excluded.completed) THEN 0
                                      WHEN excluded.updated >= history.updated THEN excluded.position ELSE history.position END,
                        completed=MAX(history.completed, excluded.completed), updated=MAX(history.updated, excluded.updated)""",
                    (anime, episode, text(data, "title", 300), 0 if data.get("completed") is True else position, data.get("completed") is True, updated),
                )
            else:
                abort(404)
        return "", 204
