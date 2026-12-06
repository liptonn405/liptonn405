import hashlib
import json
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path


def fingerprint(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class AuthStore:
    """Short-lived login attempts and revocable sessions shared by WSGI workers."""

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.connection() as connection:
            connection.executescript("""
                CREATE TABLE IF NOT EXISTS oauth_attempts (
                    state_hash TEXT PRIMARY KEY,
                    browser_hash TEXT NOT NULL UNIQUE,
                    verifier TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS user_sessions (
                    session_hash TEXT PRIMARY KEY,
                    profile TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    welcome_pending INTEGER NOT NULL DEFAULT 1
                );
            """)

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as connection, connection:
            yield connection

    def begin_attempt(self, state, browser_id, verifier, lifetime):
        now = int(time.time())
        browser_hash = fingerprint(browser_id)
        with self.connection() as connection:
            connection.execute(
                "DELETE FROM oauth_attempts WHERE expires_at <= ? OR browser_hash = ?",
                (now, browser_hash),
            )
            connection.execute(
                "INSERT INTO oauth_attempts VALUES (?, ?, ?, ?)",
                (fingerprint(state), browser_hash, verifier, now + lifetime),
            )

    def consume_attempt(self, state, browser_id):
        state_hash = fingerprint(state)
        browser_hash = fingerprint(browser_id)
        with self.connection() as connection:
            # Lock before reading, so two callbacks cannot exchange the same code.
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT verifier, expires_at FROM oauth_attempts WHERE state_hash = ? AND browser_hash = ?",
                (state_hash, browser_hash),
            ).fetchone()
            if row is None:
                return None
            connection.execute("DELETE FROM oauth_attempts WHERE state_hash = ?", (state_hash,))
        verifier, expires_at = row
        return verifier if expires_at > time.time() else None

    def create_session(self, session_id, profile, lifetime, previous_id=None):
        now = int(time.time())
        with self.connection() as connection:
            connection.execute("DELETE FROM user_sessions WHERE expires_at <= ?", (now,))
            if previous_id:
                connection.execute(
                    "DELETE FROM user_sessions WHERE session_hash = ?", (fingerprint(previous_id),),
                )
            connection.execute(
                "INSERT INTO user_sessions (session_hash, profile, expires_at) VALUES (?, ?, ?)",
                (fingerprint(session_id), json.dumps(profile, ensure_ascii=False), now + lifetime),
            )

    def get_profile(self, session_id):
        session_hash = fingerprint(session_id)
        with self.connection() as connection:
            row = connection.execute(
                "SELECT profile, expires_at FROM user_sessions WHERE session_hash = ?", (session_hash,),
            ).fetchone()
            if row is None:
                return None
            profile, expires_at = row
            if expires_at <= time.time():
                connection.execute("DELETE FROM user_sessions WHERE session_hash = ?", (session_hash,))
                return None
        return json.loads(profile)

    def consume_welcome(self, session_id):
        with self.connection() as connection:
            result = connection.execute(
                """UPDATE user_sessions SET welcome_pending = 0
                   WHERE session_hash = ? AND welcome_pending = 1 AND expires_at > ?""",
                (fingerprint(session_id), int(time.time())),
            )
            return result.rowcount == 1

    def revoke_session(self, session_id):
        with self.connection() as connection:
            connection.execute(
                "DELETE FROM user_sessions WHERE session_hash = ?", (fingerprint(session_id),),
            )
