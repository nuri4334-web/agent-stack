"""Invites and people (S5-02; API contract 9d and 9e). No web framework here; the time comes from the caller.

An invite link carries a random token (32 random bytes, URL-safe). Only its SHA-256 is stored; the token is shown once
(in the create answer or the command output) and is never written to a log or an audit event.
Every write that decides who may use a token runs in one BEGIN IMMEDIATE transaction, so two parallel requests
cannot both succeed.
"""
import hashlib
import logging
import re
import secrets
import sqlite3
import threading
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta

from ..audit.log import write_event
from .login_limit import WINDOW, forget_old
from .rules import (
    SignedInPerson, name_problem, new_session_token, normalize_username, password_problem, hash_password,
    username_problem,
)
from .sessions import create_session, resolve_session
from . import store

log = logging.getLogger("agentstack")

# What new_invite_token() produces: 32 random bytes as 43 URL-safe characters.
INVITE_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}", re.ASCII)

# At most 20 requests per IP address in 15 minutes, for reading and for accepting separately (API contract 9d).
INVITE_REQUEST_LIMIT = 20

READ = "read"
ACCEPT = "accept"


class InviteError(Exception):
    """An invite request that fails in a known way. `code` is the API error code; the message has no token or value."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class PeopleError(Exception):
    """A people change that fails in a known way: NOT_FOUND or SELF_DEACTIVATE."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class CreatedInvite:
    token: str  # shown once, never stored
    expires_at: str


@dataclass(frozen=True)
class InviteInfo:
    username: str
    name: str
    expires_at: str


@dataclass(frozen=True)
class AcceptedInvite:
    person: SignedInPerson
    session_token: str


def new_invite_token() -> str:
    return secrets.token_urlsafe(32)


def is_invite_token(value: object) -> bool:
    return isinstance(value, str) and INVITE_TOKEN_PATTERN.fullmatch(value) is not None


def hash_invite_token(token: str) -> str:
    """SHA-256 of the token as 64 hex characters. Runs for every input (even a malformed one), so the time is the same."""
    return hashlib.sha256(token[:256].encode("utf-8", "replace")).hexdigest()


class InviteLimiter:
    """Requests without a session, per IP address (S5-02). Pure memory; a restart resets it, like the login limit."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_key: dict[str, deque[datetime]] = {}

    def claim(self, kind: str, ip: str, now: datetime) -> int | None:
        """None: allowed (and counted). Otherwise the whole seconds to wait; the request is not counted."""
        key = f"{kind}|{ip}"
        with self._lock:
            forget_old(self._by_key, now)
            attempts = self._by_key.setdefault(key, deque())
            if len(attempts) >= INVITE_REQUEST_LIMIT:
                wait = attempts[0] + WINDOW - now
                return max(1, int(wait.total_seconds()) + 1)
            attempts.append(now)
            return None

    def reset(self) -> None:
        with self._lock:
            self._by_key.clear()


invite_limiter = InviteLimiter()


def reset_invite_attempts() -> None:
    """Empties the in-memory counters of the invite endpoints without a session (for tests)."""
    invite_limiter.reset()


# --- the access log must never show a token (the token is in the URL path) ---

# /invite/{token} is the screen's own address: with SERVE_WEB this server serves it too.
_TOKEN_IN_PATH = re.compile(r"(/(?:api/invites|invite)/)[^/?#\s\"]+", re.IGNORECASE)

# Connect Slack / Jira / GitHub (S5-03, S6-02): the callback address carries a one-time code and state in its query.
# Only those two values are hidden; the rest of the line and the other parameters (error=access_denied) stay.
_CALLBACK_PATH = re.compile(r"/api/(?:slack|jira|github)/callback\?[^\s\"]*")
_CODE_OR_STATE = re.compile(r"(?<![A-Za-z0-9_])(code|state)=[^&#\s\"]*")


def _hide_secrets(text: str) -> str:
    text = _TOKEN_IN_PATH.sub(r"\1[hidden]", text)
    return _CALLBACK_PATH.sub(lambda m: _CODE_OR_STATE.sub(r"\1=[hidden]", m.group(0)), text)


class InviteTokenLogFilter(logging.Filter):
    """Keeps the access log line, but hides the invite token and the code/state of the connect callbacks."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                _hide_secrets(arg) if isinstance(arg, str) else arg for arg in record.args
            )
        if isinstance(record.msg, str):
            record.msg = _hide_secrets(record.msg)
        return True


def install_access_log_filter() -> None:
    """Adds the filter to the uvicorn access logger once."""
    access_log = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, InviteTokenLogFilter) for f in access_log.filters):
        access_log.addFilter(InviteTokenLogFilter())


# --- creating an invite ---

def check_invite_fields(username: str, name: str) -> tuple[str, str]:
    """The normalized user name and the stripped name, or InviteError INVALID_REQUEST (the same rules as the commands)."""
    clean_username = normalize_username(username)
    clean_name = name.strip()
    problem = username_problem(clean_username) or name_problem(clean_name)
    if problem:
        raise InviteError("INVALID_REQUEST", problem)
    return clean_username, clean_name


def create_invite(
    connection: sqlite3.Connection, *, username: str, name: str, created_by: int, now: datetime, ttl_hours: int,
) -> CreatedInvite:
    """Opens an invite: creates the person (role user, no password) or replaces the invite of one without a password.

    InviteError: INVALID_REQUEST (rules), USERNAME_TAKEN (the person has a password), PERSON_INACTIVE (the person is
    inactive and has no password; nothing is written then). One BEGIN IMMEDIATE transaction.
    """
    clean_username, clean_name = check_invite_fields(username, name)
    token = new_invite_token()
    created_at = now.isoformat()
    expires_at = (now + timedelta(hours=ttl_hours)).isoformat()
    for attempt in (1, 2):
        try:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT id, password_hash IS NOT NULL, is_active FROM people WHERE username = ?", (clean_username,)
            ).fetchall()
            if row:
                person_id, has_password, is_active = row[0]
                if has_password:
                    raise InviteError("USERNAME_TAKEN", "A person with this user name already has a password.")
                if not is_active:
                    raise InviteError("PERSON_INACTIVE", "This person is inactive. Activate them first.")
                connection.execute("UPDATE people SET display_name = ? WHERE id = ?", (clean_name, person_id))
                # The old invites stop working; the rows stay.
                connection.execute(
                    "UPDATE invitations SET expires_at = ? WHERE person_id = ? AND used_at IS NULL AND expires_at > ?",
                    (created_at, person_id, created_at),
                )
            else:
                person_id = connection.execute(
                    "INSERT INTO people (username, display_name, role, password_hash, created_at) "
                    "VALUES (?, ?, 'user', NULL, ?)",
                    (clean_username, clean_name, created_at),
                ).lastrowid
            connection.execute(
                "INSERT INTO invitations (person_id, token_hash, created_by, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (person_id, hash_invite_token(token), created_by, created_at, expires_at),
            )
            connection.commit()
            return CreatedInvite(token=token, expires_at=expires_at)
        except sqlite3.IntegrityError:
            connection.rollback()
            if attempt == 2:
                raise
            # A parallel request created the same user name first: look again (it is now an existing person).
        except BaseException:
            connection.rollback()
            raise
    raise AssertionError("unreachable")


# --- reading and accepting an invite ---

def _find_usable(connection: sqlite3.Connection, token: str, now: datetime) -> tuple[int, int, str, str, str] | None:
    """(invitation id, person id, username, name, expires_at) of a usable invite, else None.

    Usable: unknown token hash found, not used, not expired, the person is active and has no password.
    The hash is computed for every input, so every failure takes the same time.
    """
    token_hash = hash_invite_token(token)
    rows = connection.execute(
        "SELECT i.id, p.id, p.username, p.display_name, i.expires_at "
        "FROM invitations i JOIN people p ON p.id = i.person_id "
        "WHERE i.token_hash = ? AND i.used_at IS NULL AND p.is_active = 1 AND p.password_hash IS NULL",
        (token_hash,),
    ).fetchall()
    if not rows or not is_invite_token(token):
        return None
    row = rows[0]
    if datetime.fromisoformat(row[4]) <= now:
        return None
    return row


def read_invite(connection: sqlite3.Connection, token: str, now: datetime) -> InviteInfo:
    """Who the invite is for. InviteError INVITE_INVALID for unknown, used, expired and unusable invites alike."""
    found = _find_usable(connection, token, now)
    if found is None:
        raise _invalid()
    return InviteInfo(username=found[2], name=found[3], expires_at=found[4])


def accept_invite(connection: sqlite3.Connection, token: str, password: str, now: datetime) -> AcceptedInvite:
    """Sets the password, signs the person in and writes a login event.

    Order (a user-correctable error never uses the invite up): token valid → password rules → one BEGIN IMMEDIATE
    transaction that marks the invite used (`used_at IS NULL` is checked in the UPDATE) and writes the password hash.
    InviteError: INVITE_INVALID, WEAK_PASSWORD.
    """
    found = _find_usable(connection, token, now)
    if found is None:
        raise _invalid()
    invitation_id, person_id = found[0], found[1]
    problem = password_problem(password)
    if problem:
        raise InviteError("WEAK_PASSWORD", problem)
    password_hash = hash_password(password)  # slow; done before the write lock is taken
    try:
        connection.execute("BEGIN IMMEDIATE")
        used = connection.execute(
            "UPDATE invitations SET used_at = ? WHERE id = ? AND used_at IS NULL", (now.isoformat(), invitation_id)
        ).rowcount
        changed = connection.execute(
            "UPDATE people SET password_hash = ? WHERE id = ? AND password_hash IS NULL AND is_active = 1",
            (password_hash, person_id),
        ).rowcount
        if used != 1 or changed != 1:
            connection.rollback()
            raise _invalid()
        connection.commit()
    except BaseException:
        if connection.in_transaction:
            connection.rollback()
        raise
    session_token = new_session_token()
    create_session(connection, person_id, session_token, now)
    person = resolve_session(connection, session_token, now)
    if person is None:
        raise RuntimeError("The new session cannot be read.")
    _write_login_event(connection, person.id, now)
    return AcceptedInvite(person=person, session_token=session_token)


def _invalid() -> InviteError:
    return InviteError("INVITE_INVALID", "This invite link is not valid.")


def _write_login_event(connection: sqlite3.Connection, person_id: int, now: datetime) -> None:
    """One `login` event (only codes). If it cannot be written, the sign-in still works and the error type is logged."""
    request_id = uuid.uuid4().hex[:12]
    try:
        with connection:
            write_event(
                connection, created_at=now.isoformat(), request_id=request_id, step="login", decision="passed",
                duration_ms=0.0, person_id=person_id,
            )
    except Exception as error:
        log.error("Failed to write login event (request %s): %s", request_id, type(error).__name__)


# --- people ---

def list_people(connection: sqlite3.Connection, now: datetime) -> list[dict[str, object]]:
    """The people list of the admin screen, by user name. Never a hash, a token or an account id."""
    pending = {
        person_id
        for person_id, expires_at in connection.execute(
            "SELECT person_id, expires_at FROM invitations WHERE used_at IS NULL"
        ).fetchall()
        if datetime.fromisoformat(expires_at) > now
    }
    rows = connection.execute(
        "SELECT p.id, p.username, p.display_name, p.role, p.is_active, p.password_hash IS NOT NULL, "
        "EXISTS (SELECT 1 FROM linked_accounts a WHERE a.person_id = p.id AND a.source = 'slack'), "
        "EXISTS (SELECT 1 FROM linked_accounts a WHERE a.person_id = p.id AND a.source = 'jira') "
        "FROM people p ORDER BY p.username"
    ).fetchall()
    return [
        {
            "username": username, "name": name, "role": role, "active": bool(active),
            "has_password": bool(has_password), "slack_linked": bool(slack), "jira_linked": bool(jira),
            "invite_pending": person_id in pending and not has_password and bool(active),
        }
        for person_id, username, name, role, active, has_password, slack, jira in rows
    ]


def set_person_active(connection: sqlite3.Connection, admin_id: int, username: str, active: bool) -> None:
    """Deactivates (ends the sessions) or activates a person. PeopleError NOT_FOUND or SELF_DEACTIVATE."""
    clean = normalize_username(username)
    person = None if username_problem(clean) else store.find_person(connection, clean)
    if person is None:
        raise PeopleError("NOT_FOUND")
    if active:
        store.activate(connection, person["id"])
        return
    if person["id"] == admin_id:
        raise PeopleError("SELF_DEACTIVATE")
    store.deactivate(connection, person["id"])


def first_active_admin_id(connection: sqlite3.Connection) -> int | None:
    """The id of the active admin with the smallest id (the creator of invites made with the command)."""
    row = connection.execute(
        "SELECT id FROM people WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1"
    ).fetchone()
    return None if row is None else row[0]
