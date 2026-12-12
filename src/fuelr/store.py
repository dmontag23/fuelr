"""What fuelr saves on this Mac: a SQLite database, and secrets in the Keychain."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import keyring

DB_PATH = Path.home() / "Library" / "Application Support" / "fuelr" / "fuelr.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  user_id          TEXT PRIMARY KEY,              -- Feedr user id
  foods_not_eaten  TEXT NOT NULL DEFAULT '[]',    -- JSON list of strings
  kcal_target      REAL,                          -- per-lunch targets; NULL means no target
  protein_g_target REAL,
  carbs_g_target   REAL,
  fat_g_target     REAL
);
"""

_KEYCHAIN_SERVICE_NAME = "fuelr"
_REFRESH_TOKEN_ACCOUNT_NAME = "feedr-refresh-token"


def connect() -> sqlite3.Connection:
    """Opens the database, creating it on first use."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.executescript(_SCHEMA)
    return db


def add_user(db: sqlite3.Connection, user_id: str) -> None:
    """Adds the user's row if they do not have one yet."""
    with db:
        db.execute("INSERT OR IGNORE INTO users (user_id) VALUES (?)", (user_id,))


def save_refresh_token(token: str) -> None:
    """Saves the Feedr refresh token in the Keychain, replacing any earlier one."""
    keyring.set_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME, token)
