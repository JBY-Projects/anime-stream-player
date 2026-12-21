"""Private HTTPS deployment; the local reverse proxy terminates TLS."""
from waitress import serve
from app import app

app.config.update(SESSION_COOKIE_SECURE=True)

if __name__ == "__main__":
    # One process preserves this app's intentionally process-local session key.
    serve(app, host="127.0.0.1", port=8094, threads=16)
