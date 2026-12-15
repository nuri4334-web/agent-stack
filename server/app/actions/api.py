"""The action endpoints without the web framework (S6-15; API contract v7 C1, C4-C7). main.py's S6-15 block wraps them.

Approval (C5), in order:
1. unknown id or another person's action -> 404 NOT_FOUND (the same body: nobody learns that an id exists);
2. not pending / snoozed -> 409 ACTION_NOT_PENDING; past expires_at -> `expired`, 410 ACTION_EXPIRED;
3. pending / snoozed -> running in one UPDATE (two parallel approvals run the executor once);
4. the built-in recheck (checks.py) and the executor's own recheck: a reason -> `failed`, 409 ACTION_STALE;
   a TargetError raised by the recheck (S6-06, a live check) -> `failed`, 502 TARGET_ERROR like a failure of execute;
   no executor for the kind -> the same with reason NO_EXECUTOR (the safe side);
5. execute: a result -> `done`, 200; any error of the outside service -> `failed`, 502 TARGET_ERROR. Never 200.
Every outcome writes one audit row of step `action` (decision ok / stopped / error, a reason code, never a text).
"""
import logging
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime

from ..accounts.rules import SignedInPerson
from ..audit.log import write_event
from ..schemas import ActionDiff, ActionField, ActionListItem, ActionResultRef, ActionView
from . import checks, registry, store

log = logging.getLogger("agentstack")

ACTION_LIST_LIMIT = 50
ADMIN_LIMIT_DEFAULT = 100
ADMIN_LIMIT_MAX = 500

NOT_FOUND = ("NOT_FOUND", "There is no such action.")
ACTION_NOT_PENDING = ("ACTION_NOT_PENDING", "This action is not waiting for a decision any more.")
ACTION_EXPIRED = ("ACTION_EXPIRED", "This action has expired. Ask again to create a new one.")
ACTION_STALE = ("ACTION_STALE", "Something changed since this action was proposed, so it was not done.")
TARGET_ERROR = ("TARGET_ERROR", "The service did not accept the action. Nothing was confirmed.")
NO_EXECUTOR = "NO_EXECUTOR"

CANCEL_STATUS = {"cancel": "cancelled", "dismiss": "dismissed", "not_now": "snoozed"}


@dataclass(frozen=True)
class Outcome:
    """An endpoint answer: the HTTP status and the JSON body (None for 204)."""

    status_code: int
    body: dict | None = None


def _error(status_code: int, error: tuple[str, str], reason: str | None = None) -> Outcome:
    detail: dict[str, str] = {"code": error[0], "message": error[1]}
    if reason is not None:
        detail["reason"] = reason
    return Outcome(status_code, {"error": detail})


# --- views -----------------------------------------------------------------------------------------------------------

def action_view(row: store.ActionRow, *, warnings: list[str] | None = None) -> ActionView:
    """The action object of C3 for a stored row. A cleared payload (terminal) gives no fields."""
    diff = row.payload.get("diff") if row.kind == "github_pr" else None
    return ActionView(
        id=row.id, kind=row.kind, origin=row.origin, status=row.status, created_at=row.created_at,
        expires_at=row.expires_at, title=checks.card_title(row.kind, row.origin),
        fields=[ActionField(label=label, value=value) for label, value in checks.card_fields(row.kind, row.payload)],
        diff=ActionDiff.model_validate(diff) if isinstance(diff, dict) and diff else None,
        warnings=list(warnings or []), can_approve=row.status in store.OPEN_STATUSES and not store.is_expired(row),
    )


def list_item(row: store.ActionRow) -> ActionListItem:
    result = ActionResultRef(ref=row.result_ref, url=row.result_url) if row.result_ref else None
    return ActionListItem(**action_view(row).model_dump(), result=result, error_code=row.error_code)


# --- audit -----------------------------------------------------------------------------------------------------------

def _audit(
    conn: sqlite3.Connection, request_id: str, person_id: int, decision: str, reason_code: str | None,
) -> None:
    """One `action` row: codes only. A failure is logged by type and does not change the answer already decided."""
    try:
        with conn:
            write_event(
                conn, created_at=store.utc_now().isoformat(), request_id=request_id, step="action",
                decision=decision, reason_code=reason_code, person_id=person_id, duration_ms=0.0,
            )
    except Exception as error:
        log.error("Failed to write action audit event (request %s): %s", request_id, type(error).__name__)


def _new_request_id() -> str:
    return uuid.uuid4().hex[:12]


def _own_open_action(
    conn: sqlite3.Connection, action_id: str, person: SignedInPerson,
) -> tuple[store.ActionRow | None, Outcome | None]:
    """The asker's own action, or the error answer (404 / 409 / 410) already audited."""
    row = store.get_action(conn, action_id)
    if row is None or row.approver_id != person.id:
        # Audited under the action's own id when it exists (another person's), else under a new request id.
        _audit(conn, row.id if row else _new_request_id(), person.id, "stopped", NOT_FOUND[0])
        return None, _error(404, NOT_FOUND)
    if row.status == "expired" or (row.status in store.OPEN_STATUSES and store.is_expired(row)):
        store.expire_due(conn)
        _audit(conn, row.id, person.id, "stopped", ACTION_EXPIRED[0])
        return None, _error(410, ACTION_EXPIRED)
    if row.status not in store.OPEN_STATUSES:
        _audit(conn, row.id, person.id, "stopped", ACTION_NOT_PENDING[0])
        return None, _error(409, ACTION_NOT_PENDING)
    return row, None


# --- endpoints -------------------------------------------------------------------------------------------------------

def people_handles(conn: sqlite3.Connection) -> list[dict[str, str]]:
    """C1: every active person's user name, sorted; nothing else."""
    return [
        {"username": username}
        for (username,) in conn.execute("SELECT username FROM people WHERE is_active = 1 ORDER BY username")
    ]


def list_actions(conn: sqlite3.Connection, person: SignedInPerson, include_closed: bool) -> list[ActionListItem]:
    """C4: the asker's own actions, newest first, at most 50; expired rows are marked first."""
    store.expire_due(conn)
    rows = store.list_for_approver(conn, person.id, include_closed=include_closed, limit=ACTION_LIST_LIMIT)
    return [list_item(row) for row in rows]


def _target_failed(conn: sqlite3.Connection, row: store.ActionRow, person: SignedInPerson, error: Exception) -> Outcome:
    """The action failed at the outside service: `failed`, an audit `error` row, 502 TARGET_ERROR."""
    # Only the code of a TargetError (no body, no token) or the type of anything else goes to the log.
    code = error.code if isinstance(error, registry.TargetError) else type(error).__name__
    log.warning("Action %s (%s) failed at the target: %s", row.id, row.kind, code)
    reason = getattr(error, "reason", None) if isinstance(error, registry.TargetError) else None
    error_code = reason if isinstance(reason, str) and store.is_error_code(reason) else TARGET_ERROR[0]
    store.finish(conn, row.id, "failed", error_code=error_code)
    _audit(conn, row.id, person.id, "error", error_code)
    return _error(502, TARGET_ERROR)


def _assistant_followup(conn: sqlite3.Connection, row: store.ActionRow, result_ref: str) -> None:
    """S6-05b: after an assistant pull request is done, the assistant may suggest a Slack message (a new pending
    action; nothing is sent). A failure here never changes the approval's answer: it is logged by its type only."""
    if row.kind != "github_pr" or row.origin != "assistant":
        return
    try:
        from ..assistant import followups  # here: the assistant package imports this module

        followups.suggest_slack_dm_after_pr(conn, row, result_ref, store.utc_now())
    except Exception as error:
        log.error("Assistant follow-up failed: %s", type(error).__name__)


def approve(conn: sqlite3.Connection, action_id: str, person: SignedInPerson) -> Outcome:
    """C5. `person` is the session's person, read from the database on this request."""
    row, refused = _own_open_action(conn, action_id, person)
    if refused:
        return refused
    if not store.claim_for_run(conn, row.id):
        again = store.get_action(conn, row.id)
        if again is not None and again.status in store.OPEN_STATUSES and store.is_expired(again):
            store.expire_due(conn)
            _audit(conn, row.id, person.id, "stopped", ACTION_EXPIRED[0])
            return _error(410, ACTION_EXPIRED)
        _audit(conn, row.id, person.id, "stopped", ACTION_NOT_PENDING[0])
        return _error(409, ACTION_NOT_PENDING)

    executor = registry.executor_for(row.kind)
    try:
        reason = checks.recheck(conn, row.kind, row.payload, person)
        if reason is None:
            reason = NO_EXECUTOR if executor is None else executor.recheck(conn, row, person)
    except registry.TargetError as error:
        # S6-06: an executor's recheck that asks the outside service (a live permission check) may fail there.
        # Same as a failure of `execute`: failed, 502 TARGET_ERROR, never a success and never a 500.
        return _target_failed(conn, row, person, error)
    except Exception as error:
        log.error("Action recheck failed (action %s): %s", row.id, type(error).__name__)
        store.finish(conn, row.id, "failed")
        _audit(conn, row.id, person.id, "error", None)
        raise
    if reason is not None:
        store.finish(conn, row.id, "failed", error_code=reason)
        _audit(conn, row.id, person.id, "stopped", reason)
        return _error(409, ACTION_STALE, reason)

    try:
        result = executor.execute(conn, row)
        if not isinstance(result, registry.ActionResult) or not isinstance(result.ref, str) or not result.ref:
            raise registry.TargetError("invalid_result")
    except Exception as error:
        return _target_failed(conn, row, person, error)

    store.finish(conn, row.id, "done", result_ref=result.ref[:200], result_url=(result.url or None) and result.url[:500])
    _audit(conn, row.id, person.id, "ok", None)
    _assistant_followup(conn, row, result.ref)
    done = store.get_action(conn, row.id)
    return Outcome(200, {"action": list_item(done).model_dump()})


def cancel(conn: sqlite3.Connection, action_id: str, person: SignedInPerson, reason: str) -> Outcome:
    """C6: cancel -> cancelled, dismiss -> dismissed, not_now -> snoozed (only for an assistant action; for a command
    it is the same as cancel). -> 204."""
    row, refused = _own_open_action(conn, action_id, person)
    if refused:
        return refused
    status = CANCEL_STATUS[reason]
    if status == "snoozed" and row.origin != "assistant":
        status = "cancelled"
    if not store.decide_open(conn, row.id, status):
        _audit(conn, row.id, person.id, "stopped", ACTION_NOT_PENDING[0])
        return _error(409, ACTION_NOT_PENDING)
    _audit(conn, row.id, person.id, "ok", None)
    return Outcome(204)


def admin_actions(conn: sqlite3.Connection, limit: int) -> list[dict[str, object]]:
    """C7: every action, newest first; never payload, title, text or diff."""
    store.expire_due(conn)
    return store.list_all(conn, limit)
