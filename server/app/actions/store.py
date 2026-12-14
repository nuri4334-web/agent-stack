"""The actions table (S6-15; API contract v7 B1, C8). No web framework here.

- `payload` holds exactly what the card shows and what will be executed. On every terminal status (done, failed,
  cancelled, dismissed, expired) it is replaced by {} in the same statement: a text is kept only while a decision is
  open. `snoozed` keeps it until `expires_at`.
- An expired pending / snoozed row becomes `expired` the first time it is read or approved (no background job).
- A status change is one UPDATE with the expected old status in its WHERE, so two parallel requests can never both
  move the same row (the second one changes nothing and sees it).
Nothing here logs a payload.
"""
import json
import re
import secrets
import sqlite3
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

KINDS = frozenset({"jira_task", "slack_dm", "github_pr", "slack_post", "jira_transition", "jira_comment"})
ORIGINS = frozenset({"command", "assistant"})
OPEN_STATUSES = ("pending", "snoozed")
TERMINAL_STATUSES = frozenset({"done", "failed", "cancelled", "dismissed", "expired"})
TTL_MIN_MINUTES = 1
TTL_MAX_MINUTES = 1440

_ACTION_ID = re.compile(r"[0-9a-f]{32}", re.ASCII)
_ERROR_CODE = re.compile(r"[A-Z0-9_]{1,40}", re.ASCII)
_COLUMNS = (
    "id", "created_at", "expires_at", "kind", "origin", "requested_by", "approver_id", "request_id", "status",
    "payload", "decided_at", "result_ref", "result_url", "error_code",
)
_SELECT = f"SELECT {', '.join(_COLUMNS)} FROM actions"


def utc_now() -> datetime:
    """The clock of this module (whole seconds, UTC). Tests may replace it."""
    return datetime.now(timezone.utc).replace(microsecond=0)


def _time(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


@dataclass(frozen=True)
class ActionRow:
    """One row of the actions table. The payload is never in repr (it holds the text that will be sent)."""

    id: str
    created_at: str
    expires_at: str
    kind: str
    origin: str
    requested_by: int | None
    approver_id: int
    request_id: str | None
    status: str
    payload: Mapping[str, object] = field(repr=False)
    decided_at: str | None
    result_ref: str | None
    result_url: str | None
    error_code: str | None


def is_action_id(value: object) -> bool:
    """Does value have the format of an action id (32 lower case hex). Anything else is never looked up."""
    return isinstance(value, str) and _ACTION_ID.fullmatch(value) is not None


def is_error_code(value: object) -> bool:
    """A reason / error code: 1-40 of A-Z, 0-9 and "_" (the error_code check of the table)."""
    return isinstance(value, str) and _ERROR_CODE.fullmatch(value) is not None


def new_action_id() -> str:
    return secrets.token_hex(16)


def _row(values: tuple) -> ActionRow:
    data = dict(zip(_COLUMNS, values))
    data["payload"] = json.loads(data["payload"])
    return ActionRow(**data)


def create_action(
    conn: sqlite3.Connection,
    kind: str,
    origin: str,
    approver_id: int,
    payload: Mapping[str, object],
    ttl_minutes: int,
    requested_by: int | None = None,
    request_id: str | None = None,
) -> ActionRow:
    """Writes a new `pending` action and returns it (API contract C8). The only way an action comes into being.

    Server code (Nuri's assistant) calls it with origin "assistant"; the command flow of /api/ask with "command".
    ValueError for an unknown kind or origin, a payload that is not an object, or a lifetime outside 1-1440 minutes.
    """
    if kind not in KINDS:
        raise ValueError("Unknown action kind.")
    if origin not in ORIGINS:
        raise ValueError("Unknown action origin.")
    if not isinstance(payload, Mapping):
        raise ValueError("The payload must be an object.")
    if type(ttl_minutes) is not int or not TTL_MIN_MINUTES <= ttl_minutes <= TTL_MAX_MINUTES:
        raise ValueError("The lifetime must be a whole number of minutes from 1 to 1440.")
    created = utc_now()
    row = ActionRow(
        id=new_action_id(), created_at=_time(created), expires_at=_time(created + timedelta(minutes=ttl_minutes)),
        kind=kind, origin=origin, requested_by=requested_by, approver_id=approver_id, request_id=request_id,
        status="pending", payload=dict(payload), decided_at=None, result_ref=None, result_url=None, error_code=None,
    )
    with conn:
        conn.execute(
            f"INSERT INTO actions ({', '.join(_COLUMNS)}) VALUES ({', '.join('?' * len(_COLUMNS))})",
            (row.id, row.created_at, row.expires_at, row.kind, row.origin, row.requested_by, row.approver_id,
             row.request_id, row.status, json.dumps(row.payload, ensure_ascii=False, separators=(",", ":")),
             row.decided_at, row.result_ref, row.result_url, row.error_code),
        )
    return row


def get_action(conn: sqlite3.Connection, action_id: str) -> ActionRow | None:
    """The row with this id, or None (also for a value that is no action id). Does not mark it expired."""
    if not is_action_id(action_id):
        return None
    values = conn.execute(f"{_SELECT} WHERE id = ?", (action_id,)).fetchone()
    return _row(values) if values else None


def expire_due(conn: sqlite3.Connection, now: datetime | None = None) -> int:
    """Every pending / snoozed row past its expires_at becomes `expired` (payload {}). Returns how many."""
    when = _time(now or utc_now())
    with conn:
        return conn.execute(
            "UPDATE actions SET status = 'expired', payload = '{}', decided_at = ? "
            "WHERE status IN ('pending', 'snoozed') AND julianday(expires_at) <= julianday(?)",
            (when, when),
        ).rowcount


def is_expired(row: ActionRow, now: datetime | None = None) -> bool:
    return datetime.fromisoformat(row.expires_at) <= (now or utc_now())


def claim_for_run(conn: sqlite3.Connection, action_id: str, now: datetime | None = None) -> bool:
    """pending / snoozed -> running, in one UPDATE (C5 step 3). False if another request moved it first or it expired.

    The payload stays: the executor needs it. Two parallel approvals: exactly one gets True.
    """
    when = _time(now or utc_now())
    with conn:
        return conn.execute(
            "UPDATE actions SET status = 'running' "
            "WHERE id = ? AND status IN ('pending', 'snoozed') AND julianday(expires_at) > julianday(?)",
            (action_id, when),
        ).rowcount == 1


def finish(
    conn: sqlite3.Connection,
    action_id: str,
    status: str,
    *,
    result_ref: str | None = None,
    result_url: str | None = None,
    error_code: str | None = None,
    now: datetime | None = None,
) -> bool:
    """running -> done / failed, the payload cleared to {} in the same statement. False if the row was not running."""
    if status not in ("done", "failed"):
        raise ValueError("A running action ends as done or failed.")
    if error_code is not None and not _ERROR_CODE.fullmatch(error_code):
        raise ValueError("Invalid error code.")
    with conn:
        return conn.execute(
            "UPDATE actions SET status = ?, payload = '{}', decided_at = ?, result_ref = ?, result_url = ?, "
            "error_code = ? WHERE id = ? AND status = 'running'",
            (status, _time(now or utc_now()), result_ref, result_url, error_code, action_id),
        ).rowcount == 1


def decide_open(conn: sqlite3.Connection, action_id: str, status: str, now: datetime | None = None) -> bool:
    """pending / snoozed -> cancelled / dismissed / snoozed (C6). A terminal status clears the payload; snoozed keeps it.

    False if the row is not pending / snoozed any more (or has just expired).
    """
    if status not in ("cancelled", "dismissed", "snoozed"):
        raise ValueError("Unknown decision.")
    when = _time(now or utc_now())
    payload_sql = "payload" if status == "snoozed" else "'{}'"
    with conn:
        return conn.execute(
            f"UPDATE actions SET status = ?, payload = {payload_sql}, decided_at = ? "
            "WHERE id = ? AND status IN ('pending', 'snoozed') AND julianday(expires_at) > julianday(?)",
            (status, when, action_id, when),
        ).rowcount == 1


def list_for_approver(
    conn: sqlite3.Connection, approver_id: int, *, include_closed: bool, limit: int = 50,
) -> list[ActionRow]:
    """The approver's own rows, newest first, at most `limit`. Without include_closed only `pending` rows."""
    where = "approver_id = ?" + ("" if include_closed else " AND status = 'pending'")
    return [
        _row(values) for values in conn.execute(
            f"{_SELECT} WHERE {where} ORDER BY julianday(created_at) DESC, rowid DESC LIMIT ?", (approver_id, limit),
        ).fetchall()
    ]


def list_assistant_feed(
    conn: sqlite3.Connection, approver_id: int, now: datetime, *, limit: int = 50,
) -> list[ActionRow]:
    """The assistant suggestions the feed shows (S6-05): `origin = 'assistant'`, not expired, and `pending`, or `snoozed`
    on an earlier UTC day than today ("not now" hides a suggestion until the next day). Newest first."""
    when = _time(now)
    today = now.astimezone(timezone.utc).date().isoformat()
    return [
        _row(values) for values in conn.execute(
            f"{_SELECT} WHERE approver_id = ? AND origin = 'assistant' AND julianday(expires_at) > julianday(?) "
            "AND (status = 'pending' OR (status = 'snoozed' AND decided_at IS NOT NULL AND date(decided_at) < ?)) "
            "ORDER BY julianday(created_at) DESC, rowid DESC LIMIT ?",
            (approver_id, when, today, limit),
        ).fetchall()
    ]


def list_all(conn: sqlite3.Connection, limit: int) -> list[dict[str, object]]:
    """Every row for the admin page (C7), newest first: never the payload, a title, a text or a diff."""
    rows = conn.execute(
        "SELECT a.id, a.created_at, a.kind, a.origin, r.username, p.username, a.status, a.decided_at, a.result_ref, "
        "a.error_code FROM actions a "
        "LEFT JOIN people r ON r.id = a.requested_by "
        "LEFT JOIN people p ON p.id = a.approver_id "
        "ORDER BY julianday(a.created_at) DESC, a.rowid DESC LIMIT ?",
        (limit,),
    ).fetchall()
    names = ("id", "created_at", "kind", "origin", "requested_by", "approver", "status", "decided_at", "result_ref",
             "error_code")
    return [dict(zip(names, row)) for row in rows]
