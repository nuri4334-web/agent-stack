"""GitHub sync (S6-02): the organization's repositories and the collaborators of the allowed ones.

Runs in the 5-minute loop of the sync scheduler and after an admin adds a repository. Reads only (the client only
sends GET). A new repository is "excluded" until an admin adds it; a repository on BLOCKED_GITHUB_REPOS is "blocked"
and always stays so. Collaborators are read only for allowed repositories (the blocked list is checked again right
before each call). When the collaborators of a repository cannot be read, its collaborator rows are deleted: nobody
may ask about it until a sync succeeds (fail-closed). Then (S6-03) the files and the repository map of each allowed
repository whose collaborators were read are updated (repo_map.builder.update_repo); its outcome never changes the
result of this sync, which is about collaborator access.

Every run is one sync_runs row and one audit row (step 'github_sync'; counts only). No repository name, login, path or
text goes into a log line or an audit row, and the token never leaves the client.
"""
import logging
import re
import sqlite3
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from .. import settings
from ..audit.log import write_event
from ..database.schema import create_tables
from .client import GitHubClient, GitHubError

log = logging.getLogger("agentstack")

STEP = "github_sync"
SOURCE = "github"

ALLOWED = "allowed"
EXCLUDED = "excluded"
BLOCKED = "blocked"


@dataclass
class GitHubSyncResult:
    """What run_github_sync did. result: "ok", "error" or "skipped" (the sync_runs value)."""

    result: str
    error_kind: str | None = None
    repos_seen: int = 0
    allowed_count: int = 0
    blocked_count: int = 0
    ok_count: int = 0  # allowed repositories whose collaborators were read
    failed_count: int = 0  # allowed repositories whose collaborators could not be read
    users_written: int = 0
    collaborators_written: int = 0
    maps_updated: int = 0  # S6-03: repository maps updated (result "ok")
    maps_failed: int = 0  # S6-03: repository maps whose update failed (result "error")


def is_configured() -> bool:
    """GitHub sync needs the token and the organization."""
    return bool(settings.github_configured() and settings.GITHUB_ORG)


def error_kind(error: Exception) -> str:
    """A short name for sync_runs.error_kind: a GitHub error code or a type name; never a message or a value."""
    if isinstance(error, GitHubError):
        return error.code
    return type(error).__name__


def _reason_code(kind: str | None) -> str | None:
    """The audit reason code for an error kind: upper case letters, digits and "_" (at most 40 characters)."""
    if kind is None:
        return None
    code = re.sub(r"[^A-Z0-9_]", "_", kind.upper())[:40].strip("_")
    return code or "ERROR"


def _blocked_ids() -> set[str]:
    return {str(v).strip() for v in settings.BLOCKED_GITHUB_REPOS if str(v).strip()}


def _repo_rows(items: list[dict]) -> list[dict]:
    """The usable repositories of the organization listing: id, full_name, lower case name, default branch."""
    prefix = settings.GITHUB_ORG.lower() + "/"
    rows: dict[str, dict] = {}
    for item in items:
        repo_id, full_name = item.get("id"), item.get("full_name")
        if not isinstance(repo_id, int) or isinstance(repo_id, bool) or repo_id <= 0:
            continue
        if not isinstance(full_name, str) or not full_name.lower().startswith(prefix):
            continue
        name = full_name[len(prefix):].lower()
        if not name or "/" in name:
            continue
        branch = item.get("default_branch")
        rows[str(repo_id)] = {
            "repo_id": str(repo_id), "full_name": full_name, "name": name,
            "default_branch": branch if isinstance(branch, str) and branch else None,
        }
    return list(rows.values())


def _clear_repo_data(connection: sqlite3.Connection, repo_id: str) -> None:
    connection.execute("DELETE FROM github_collaborators WHERE repo_id = ?", (repo_id,))
    connection.execute("DELETE FROM github_files WHERE repo_id = ?", (repo_id,))
    connection.execute("DELETE FROM repo_map WHERE repo_id = ?", (repo_id,))
    connection.execute(
        "UPDATE github_repos SET head_sha = NULL, map_status = 'none', map_updated_at = NULL WHERE repo_id = ?",
        (repo_id,),
    )


def _write_repos(connection: sqlite3.Connection, repos: list[dict], blocked: set[str]) -> None:
    """Steps 2 and 3 in one transaction: upsert the listing, then clear the data of blocked and vanished repositories."""
    seen = {r["repo_id"] for r in repos}
    with connection:
        for repo in repos:
            existing = connection.execute(
                "SELECT status FROM github_repos WHERE repo_id = ?", (repo["repo_id"],),
            ).fetchone()
            if existing is None:
                status = BLOCKED if repo["repo_id"] in blocked else EXCLUDED
            elif repo["repo_id"] in blocked:
                status = BLOCKED
            elif existing[0] == BLOCKED:
                status = EXCLUDED
            else:
                status = existing[0]
            connection.execute(
                "INSERT INTO github_repos (repo_id, full_name, name, status, default_branch) VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT (repo_id) DO UPDATE SET full_name = excluded.full_name, name = excluded.name, "
                "status = excluded.status, default_branch = excluded.default_branch",
                (repo["repo_id"], repo["full_name"], repo["name"], status, repo["default_branch"]),
            )
            if status == BLOCKED:
                connection.execute("UPDATE github_repos SET added_by = NULL WHERE repo_id = ?", (repo["repo_id"],))
                _clear_repo_data(connection, repo["repo_id"])
        for (repo_id, status) in connection.execute("SELECT repo_id, status FROM github_repos").fetchall():
            if repo_id in seen:
                continue
            # Not in the organization listing any more: nobody may read it; it only stays blocked if the list says so.
            new_status = BLOCKED if repo_id in blocked else EXCLUDED
            if status != new_status:
                connection.execute(
                    "UPDATE github_repos SET status = ?, added_by = NULL WHERE repo_id = ?", (new_status, repo_id),
                )
            _clear_repo_data(connection, repo_id)


def _replace_collaborators(
    connection: sqlite3.Connection, repo_id: str, collaborators: list[dict],
) -> tuple[int, int] | None:
    """One transaction: users upserted, this repository's collaborator rows replaced. (users, rows), or None when the
    repository is no longer allowed (an admin removed it meanwhile): then nothing is written."""
    clean = {}
    for item in collaborators:
        github_id, login, permission = item.get("id"), item.get("login"), item.get("permission")
        if isinstance(github_id, str) and github_id.isascii() and github_id.isdigit() and isinstance(login, str) \
                and login and isinstance(permission, str):
            clean[github_id] = (login, permission)
    connection.execute("BEGIN IMMEDIATE")
    try:
        row = connection.execute("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)).fetchone()
        if row is None or row[0] != ALLOWED or repo_id in _blocked_ids():
            connection.rollback()
            return None
        connection.execute("DELETE FROM github_collaborators WHERE repo_id = ?", (repo_id,))
        for github_id, (login, permission) in clean.items():
            connection.execute(
                "INSERT INTO github_users (github_id, login) VALUES (?, ?) "
                "ON CONFLICT (github_id) DO UPDATE SET login = excluded.login",
                (github_id, login),
            )
            connection.execute(
                "INSERT INTO github_collaborators (repo_id, github_id, permission) VALUES (?, ?, ?)",
                (repo_id, github_id, permission),
            )
        connection.commit()
    except Exception:
        if connection.in_transaction:
            connection.rollback()
        raise
    return len(clean), len(clean)


def _delete_collaborators(connection: sqlite3.Connection, repo_id: str) -> None:
    with connection:
        connection.execute("DELETE FROM github_collaborators WHERE repo_id = ?", (repo_id,))


def _start_run(connection: sqlite3.Connection, now: Callable[[], datetime], trigger: str) -> int:
    with connection:
        return connection.execute(
            "INSERT INTO sync_runs (source, trigger, started_at) VALUES (?, ?, ?)", (SOURCE, trigger, now().isoformat()),
        ).lastrowid


def _finish(
    connection: sqlite3.Connection, now: Callable[[], datetime], run_id: int, summary: GitHubSyncResult, started: float,
) -> GitHubSyncResult:
    """The sync_runs row and the audit row (counts only)."""
    with connection:
        connection.execute(
            "UPDATE sync_runs SET finished_at = ?, result = ?, error_kind = ?, ok_count = ?, failed_count = ? "
            "WHERE id = ?",
            (now().isoformat(), summary.result, summary.error_kind, summary.ok_count, summary.failed_count, run_id),
        )
    try:
        with connection:
            write_event(
                connection, created_at=now().isoformat(), request_id=uuid.uuid4().hex, step=STEP,
                decision="ok" if summary.result == "ok" else "error", reason_code=_reason_code(summary.error_kind),
                duration_ms=round((time.perf_counter() - started) * 1000, 2), channel_count=summary.repos_seen,
                user_count=summary.users_written, membership_count=summary.collaborators_written,
                blocked_count=summary.blocked_count,
            )
    except sqlite3.Error as error:
        log.error("GitHub sync: audit row not written (%s)", type(error).__name__)
    return summary


def _update_maps(
    connection: sqlite3.Connection, client: GitHubClient, now: Callable[[], datetime], repo_ids: list[str],
    summary: GitHubSyncResult,
) -> None:
    """The map update of each repository. Status and the blocked list are checked again right before each one.
    A failure here is logged by type name only and never changes the sync result."""
    from ..repo_map import builder  # here: the builder imports the gateway

    for repo_id in repo_ids:
        current = connection.execute("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)).fetchone()
        if current is None or current[0] != ALLOWED or repo_id in _blocked_ids():
            continue
        try:
            outcome = builder.update_repo(connection, client, repo_id, now)
        except Exception as error:
            log.error("GitHub sync: map update failed (%s)", type(error).__name__)
            if connection.in_transaction:
                connection.rollback()
            summary.maps_failed += 1
            continue
        if outcome is None:
            continue
        if outcome.result == "ok":
            summary.maps_updated += 1
        elif outcome.result == "error":
            summary.maps_failed += 1


def run_github_sync(
    connection: sqlite3.Connection, now: Callable[[], datetime], trigger: str, *, client: GitHubClient,
) -> GitHubSyncResult:
    """One GitHub sync: one sync_runs row and one audit row. Never raises for a GitHub error."""
    create_tables(connection)
    started = time.perf_counter()
    summary = GitHubSyncResult(result="ok")
    run_id = _start_run(connection, now, trigger)
    try:
        if settings.invalid_github_repo_ids(settings.BLOCKED_GITHUB_REPOS):
            summary.result, summary.error_kind = "error", "InvalidSettings"
            return _finish(connection, now, run_id, summary, started)

        # 1. The listing first: a failure changes nothing.
        try:
            repos = _repo_rows(client.org_repos(settings.GITHUB_ORG))
        except Exception as error:
            summary.result, summary.error_kind = "error", error_kind(error)
            log.error("GitHub sync: repository list failed (%s)", summary.error_kind)
            return _finish(connection, now, run_id, summary, started)

        # 2 + 3. Repositories, and the data of blocked and vanished ones.
        try:
            _write_repos(connection, repos, _blocked_ids())
        except sqlite3.Error as error:
            summary.result, summary.error_kind = "error", error_kind(error)
            log.error("GitHub sync: could not write repositories (%s)", summary.error_kind)
            return _finish(connection, now, run_id, summary, started)
        summary.repos_seen = len(repos)
        statuses = dict(connection.execute("SELECT repo_id, status FROM github_repos").fetchall())
        summary.blocked_count = sum(1 for r in repos if statuses.get(r["repo_id"]) == BLOCKED)
        summary.allowed_count = sum(1 for r in repos if statuses.get(r["repo_id"]) == ALLOWED)

        mapped: list[str] = []

        # 4. Collaborators of the allowed repositories (the blocked list and the status are checked again per repository).
        for repo in sorted(repos, key=lambda r: r["repo_id"]):
            repo_id = repo["repo_id"]
            current = connection.execute("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)).fetchone()
            if current is None or current[0] != ALLOWED or repo_id in _blocked_ids():
                continue
            try:
                answer = client.collaborators(repo["full_name"])
                written = _replace_collaborators(connection, repo_id, answer)
            except Exception as error:
                summary.failed_count += 1
                summary.error_kind = summary.error_kind or error_kind(error)
                log.error("GitHub sync: collaborators failed (%s)", error_kind(error))
                try:
                    _delete_collaborators(connection, repo_id)  # fail-closed
                except sqlite3.Error as db_error:
                    log.error("GitHub sync: could not clear collaborators (%s)", type(db_error).__name__)
                continue
            if written is None:
                continue
            summary.ok_count += 1
            summary.users_written += written[0]
            summary.collaborators_written += written[1]
            mapped.append(repo_id)

        # 4b. Files and repository map (S6-03) of the repositories whose collaborators were read in this run.
        _update_maps(connection, client, now, mapped, summary)

        # 5. The result.
        if summary.failed_count:
            summary.result, summary.error_kind = "error", "SOME_REPOS_FAILED"
        else:
            summary.error_kind = None
        return _finish(connection, now, run_id, summary, started)
    except Exception as error:  # last line of defense: the run row never stays open
        summary.result, summary.error_kind = "error", error_kind(error)
        log.error("GitHub sync failed (%s)", summary.error_kind)
        if connection.in_transaction:
            connection.rollback()
        try:
            return _finish(connection, now, run_id, summary, started)
        except sqlite3.Error:
            return summary
