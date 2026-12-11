"""Admin repositories (S6-02; API contract C4): the list, Add and Remove. Database only: never calls GitHub.

Add and Remove change only what the admin may change: a repository goes between "excluded" and "allowed". A blocked
repository (the table or BLOCKED_GITHUB_REPOS) can never be added. Blocked repositories are never listed, not even
by name: the screen gets only their number.
"""
import sqlite3

from .. import settings
from . import sync as github_sync

NOT_FOUND = "NOT_FOUND"
REPO_BLOCKED = "REPO_BLOCKED"
GITHUB_NOT_CONFIGURED = "GITHUB_NOT_CONFIGURED"


def _blocked_ids() -> set[str]:
    return {str(v).strip() for v in settings.BLOCKED_GITHUB_REPOS if str(v).strip()}


def _last_run(connection: sqlite3.Connection) -> dict | None:
    row = connection.execute(
        "SELECT trigger, started_at, finished_at, result, ok_count, failed_count FROM sync_runs "
        "WHERE source = 'github' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    if row is None:
        return None
    keys = ("trigger", "started_at", "finished_at", "result", "ok_count", "failed_count")
    return dict(zip(keys, row, strict=True))


def list_repos(connection: sqlite3.Connection) -> dict:
    """The body of GET /api/admin/repos. Blocked repositories (table or settings) only as `blocked_count`."""
    blocked = _blocked_ids()
    repos = []
    for repo_id, full_name, status, map_status, map_updated_at in connection.execute(
        "SELECT repo_id, full_name, status, map_status, map_updated_at FROM github_repos ORDER BY full_name"
    ).fetchall():
        if status == "blocked" or repo_id in blocked:
            continue
        files, skipped = connection.execute(
            "SELECT count(*) FILTER (WHERE skipped IS NULL), count(*) FILTER (WHERE skipped IS NOT NULL) "
            "FROM github_files WHERE repo_id = ?", (repo_id,),
        ).fetchone()
        collaborators = connection.execute(
            "SELECT count(*) FROM github_collaborators WHERE repo_id = ?", (repo_id,),
        ).fetchone()[0]
        repos.append({
            "repo_id": repo_id, "full_name": full_name, "status": status, "map_status": map_status,
            "map_updated_at": map_updated_at, "files": files, "skipped": skipped, "collaborators": collaborators,
        })
    return {
        "configured": github_sync.is_configured(),
        "org": settings.GITHUB_ORG,
        "last_sync": _last_run(connection),
        "blocked_count": len(blocked),
        "repos": repos,
    }


def _row(connection: sqlite3.Connection, repo_id: str) -> tuple[str] | None:
    if not isinstance(repo_id, str) or not repo_id.isascii() or not repo_id.isdigit():
        return None
    return connection.execute("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)).fetchone()


def add_repo(connection: sqlite3.Connection, repo_id: str, admin_id: int) -> str | None:
    """None when the repository is now allowed, else NOT_FOUND, REPO_BLOCKED or GITHUB_NOT_CONFIGURED."""
    row = _row(connection, repo_id)
    if row is None:
        return NOT_FOUND
    if row[0] == "blocked" or repo_id in _blocked_ids() or settings.invalid_github_repo_ids(settings.BLOCKED_GITHUB_REPOS):
        return REPO_BLOCKED
    if not github_sync.is_configured():
        return GITHUB_NOT_CONFIGURED
    with connection:
        # The status is checked again in the same statement: a repository that became blocked meanwhile stays so.
        connection.execute(
            "UPDATE github_repos SET status = 'allowed', added_by = ? WHERE repo_id = ? AND status <> 'blocked'",
            (admin_id, repo_id),
        )
    return None


def remove_repo(connection: sqlite3.Connection, repo_id: str) -> str | None:
    """None when done, else NOT_FOUND. One transaction: the status, the collaborators, files and map are cleared.

    A blocked row stays blocked. The map history (repo_map_updates) is kept.
    """
    if _row(connection, repo_id) is None:
        return NOT_FOUND
    with connection:
        connection.execute(
            "UPDATE github_repos SET status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'excluded' END, "
            "added_by = NULL, head_sha = NULL, map_status = 'none', map_updated_at = NULL WHERE repo_id = ?",
            (repo_id,),
        )
        connection.execute("DELETE FROM github_collaborators WHERE repo_id = ?", (repo_id,))
        connection.execute("DELETE FROM github_files WHERE repo_id = ?", (repo_id,))
        connection.execute("DELETE FROM repo_map WHERE repo_id = ?", (repo_id,))
    return None
