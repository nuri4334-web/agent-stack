"""Admin repo map (S6-03; API contract C4): read the map, correct one line, check a rebuild request.

Database only: never calls GitHub or the AI. A blocked repository never shows its rows. A corrected line goes through
the same secret filter and detector as an AI line; one that changes under the filter or is flagged is refused.
No path, name or line goes into the audit row.
"""
import sqlite3
import time
import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, StrictStr

from .. import settings
from ..audit.log import write_event
from ..filters import injection
from ..filters.api import mask_secrets
from .builder import MAX_LINE_CHARS

NOT_FOUND = "NOT_FOUND"
NO_SUCH_LINE = "NO_SUCH_LINE"
REPO_BLOCKED = "REPO_BLOCKED"
INVALID_REQUEST = "INVALID_REQUEST"
MAP_LINE_REFUSED = "MAP_LINE_REFUSED"
GITHUB_NOT_CONFIGURED = "GITHUB_NOT_CONFIGURED"
UPDATES_SHOWN = 20


class MapLineRequest(BaseModel):  # PUT /api/admin/repos/{repo_id}/map
    model_config = ConfigDict(extra="forbid")

    path: StrictStr
    line: StrictStr


def _blocked_ids() -> set[str]:
    return {str(v).strip() for v in settings.BLOCKED_GITHUB_REPOS if str(v).strip()}


def _is_blocked(repo_id: str, status: str) -> bool:
    return status == "blocked" or repo_id in _blocked_ids() or bool(
        settings.invalid_github_repo_ids(settings.BLOCKED_GITHUB_REPOS))


def _row(connection: sqlite3.Connection, repo_id: str):
    if not isinstance(repo_id, str) or not repo_id.isascii() or not repo_id.isdigit():
        return None
    return connection.execute(
        "SELECT status, map_status, map_updated_at FROM github_repos WHERE repo_id = ?", (repo_id,),
    ).fetchone()


def get_map(connection: sqlite3.Connection, repo_id: str) -> dict | str:
    """The body of GET .../map, or NOT_FOUND."""
    row = _row(connection, repo_id)
    if row is None:
        return NOT_FOUND
    status, map_status, map_updated_at = row
    lines: list[dict] = []
    if not _is_blocked(repo_id, status):
        for path, line, edited_by, file_changed, updated_at in connection.execute(
            "SELECT path, line, edited_by, file_changed, updated_at FROM repo_map WHERE repo_id = ? ORDER BY path",
            (repo_id,),
        ):
            lines.append({"path": path, "line": line, "edited": edited_by is not None,
                          "file_changed": bool(file_changed), "updated_at": updated_at})
    updates = [
        dict(zip(("id", "created_at", "trigger", "files_new", "files_changed", "files_deleted", "result", "ai_calls"),
                 values, strict=True))
        for values in connection.execute(
            "SELECT id, created_at, trigger, files_new, files_changed, files_deleted, result, ai_calls "
            "FROM repo_map_updates WHERE repo_id = ? ORDER BY id DESC LIMIT ?", (repo_id, UPDATES_SHOWN),
        )
    ]
    return {"map_status": map_status, "map_updated_at": map_updated_at, "lines": lines, "updates": updates}


def _audit(connection: sqlite3.Connection, now: datetime, request_id: str, decision: str, reason: str | None,
           admin_id: int, started: float) -> None:
    write_event(
        connection, created_at=now.isoformat(), request_id=request_id, step="repo_map", decision=decision,
        reason_code=reason, person_id=admin_id, duration_ms=round((time.perf_counter() - started) * 1000, 2),
    )


def put_line(connection: sqlite3.Connection, repo_id: str, path: str, line: str, admin_id: int,
             now: datetime) -> str | None:
    """None when the line was saved, else NOT_FOUND, REPO_BLOCKED, NO_SUCH_LINE, INVALID_REQUEST, MAP_LINE_REFUSED."""
    started = time.perf_counter()
    row = _row(connection, repo_id)
    if row is None:
        return NOT_FOUND
    if _is_blocked(repo_id, row[0]):
        return REPO_BLOCKED
    if row[0] != "allowed":
        return NOT_FOUND
    if connection.execute("SELECT 1 FROM repo_map WHERE repo_id = ? AND path = ?", (repo_id, path)).fetchone() is None:
        return NO_SUCH_LINE
    text = line.strip()
    if not text or len(text) > MAX_LINE_CHARS:
        return INVALID_REQUEST
    masked = mask_secrets(text)
    if masked.text != text or masked.alarm or injection.check(text, "repo").suspicious:
        with connection:
            _audit(connection, now, uuid.uuid4().hex, "stopped", "MAP_LINE_REFUSED", admin_id, started)
        return MAP_LINE_REFUSED
    with connection:
        # Checked again in the same transaction: a repository removed or blocked meanwhile is not written.
        changed = connection.execute(
            "UPDATE repo_map SET line = ?, edited_by = ?, file_changed = 0, updated_at = ? "
            "WHERE repo_id = ? AND path = ? AND EXISTS (SELECT 1 FROM github_repos WHERE repo_id = ? AND status = 'allowed')",
            (text, admin_id, now.isoformat(), repo_id, path, repo_id),
        ).rowcount
        if changed:
            _audit(connection, now, uuid.uuid4().hex, "ok", None, admin_id, started)
    return None if changed else NO_SUCH_LINE


def check_rebuild(connection: sqlite3.Connection, repo_id: str) -> str | None:
    """None when a rebuild may start, else NOT_FOUND, REPO_BLOCKED or GITHUB_NOT_CONFIGURED."""
    from ..github_connector import sync as github_sync

    row = _row(connection, repo_id)
    if row is None:
        return NOT_FOUND
    if _is_blocked(repo_id, row[0]):
        return REPO_BLOCKED
    if row[0] != "allowed":
        return NOT_FOUND
    if not github_sync.is_configured():
        return GITHUB_NOT_CONFIGURED
    return None
