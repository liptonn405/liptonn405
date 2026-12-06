import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

HISTORY_TURNS = 9
STORED_TURNS = 50
LEASE_SECONDS = 90

_FIRST_NAME = r"(?:дани[и]?л(?:а|у|ом|е)?|dani{1,2}l)"
_LAST_NAME = r"(?:лиханов(?:а|у|ым|е)?|lik?hanov)"
_OWNER_NAME = re.compile(
    rf"\b(?:{_FIRST_NAME}\s+{_LAST_NAME}|{_LAST_NAME}(?:\s+{_FIRST_NAME})?)\b", re.IGNORECASE,
)


def anonymize_owner(text):
    return _OWNER_NAME.sub("автор портфолио", text)


class NovaMemory:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS nova_turns (
                    id INTEGER PRIMARY KEY,
                    owner TEXT NOT NULL,
                    message TEXT NOT NULL,
                    reply TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS nova_turns_owner ON nova_turns (owner, id);
                CREATE TABLE IF NOT EXISTS nova_inflight (
                    owner TEXT PRIMARY KEY,
                    token TEXT NOT NULL,
                    expires_at REAL NOT NULL
                );
            """)
            if db.execute("PRAGMA user_version").fetchone()[0] == 0:
                db.create_function("anonymize_owner", 1, anonymize_owner, deterministic=True)
                db.execute("""
                    UPDATE nova_turns
                    SET message = anonymize_owner(message), reply = anonymize_owner(reply)
                    WHERE message != anonymize_owner(message) OR reply != anonymize_owner(reply)
                """)
                db.execute("PRAGMA user_version = 1")

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            yield db

    def start(self, owner):
        token = secrets.token_urlsafe(24)
        now = time.time()
        with self.connection() as db:
            db.execute("DELETE FROM nova_inflight WHERE expires_at <= ?", (now,))
            claim = db.execute(
                "INSERT OR IGNORE INTO nova_inflight VALUES (?, ?, ?)", (owner, token, now + LEASE_SECONDS),
            )
            if not claim.rowcount:
                return None
            history = db.execute(
                "SELECT message, reply FROM nova_turns WHERE owner = ? ORDER BY id DESC LIMIT ?",
                (owner, HISTORY_TURNS),
            ).fetchall()
        return token, history

    def finish(self, owner, token, message, reply):
        with self.connection() as db:
            if not self.release(db, owner, token):
                return False
            db.execute(
                "INSERT INTO nova_turns (owner, message, reply) VALUES (?, ?, ?)",
                (owner, anonymize_owner(message), anonymize_owner(reply)),
            )
            db.execute(
                """DELETE FROM nova_turns WHERE id IN (
                       SELECT id FROM nova_turns WHERE owner = ? ORDER BY id DESC LIMIT -1 OFFSET ?
                   )""",
                (owner, STORED_TURNS),
            )
        return True

    def cancel(self, owner, token):
        with self.connection() as db:
            self.release(db, owner, token)

    @staticmethod
    def release(db, owner, token):
        return db.execute("DELETE FROM nova_inflight WHERE owner = ? AND token = ?", (owner, token)).rowcount

    def clear(self, owner):
        with self.connection() as db:
            db.execute("DELETE FROM nova_turns WHERE owner = ?", (owner,))
            db.execute("DELETE FROM nova_inflight WHERE owner = ?", (owner,))
