"""OAuth state (S5-01): the one-time value that ties a "connect" callback to the person who started it.

Used by Connect Slack (S5-03) and Connect Jira (S5-10) and Connect GitHub (S6-02). Only the SHA-256 hash of a state is stored, never the state.
A state lives 10 minutes, belongs to one person and one provider, and works once.
"""
import secrets
import sqlite3
from datetime import datetime, timedelta

from .rules import SESSION_TOKEN_PATTERN, hash_session_token

STATE_LIFETIME = timedelta(minutes=10)
PROVIDERS = ("slack", "jira", "github")


def _check_now(now: datetime) -> None:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must have a time zone.")


def new_state(connection: sqlite3.Connection, person_id: int, provider: str, now: datetime) -> str:
    """A new state (32 random bytes, URL-safe text) for the person and provider; only its hash is written."""
    if provider not in PROVIDERS:
        raise ValueError("Unknown provider.")
    _check_now(now)
    state = secrets.token_urlsafe(32)
    with connection:
        connection.execute(
            "INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
            (person_id, provider, hash_session_token(state), now.isoformat(), (now + STATE_LIFETIME).isoformat()),
        )
    return state


def consume_state(
    connection: sqlite3.Connection, state: object, provider: str, person_id: int, now: datetime,
) -> bool:
    """True only the first time a valid state is used by the same person for the same provider within 10 minutes.

    Unknown, malformed, used, expired, another person's and another provider's states give False. The single
    conditional UPDATE (used_at IS NULL) makes a state single-use even under two parallel requests. A state of
    another person or provider is not consumed (it does not match the update).
    """
    _check_now(now)
    if not isinstance(state, str) or SESSION_TOKEN_PATTERN.fullmatch(state) is None:
        return False
    with connection:
        row = connection.execute(
            "UPDATE oauth_states SET used_at = ? "
            "WHERE state_hash = ? AND provider = ? AND person_id = ? AND used_at IS NULL "
            "RETURNING expires_at",
            (now.isoformat(), hash_session_token(state), provider, person_id),
        ).fetchone()
    return row is not None and datetime.fromisoformat(row[0]) > now
