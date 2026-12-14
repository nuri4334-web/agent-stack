"""Jira sync (S5-08): projects, people, who may browse what, and the issues and comments of allowed projects.

Run (inside server/): .venv/Scripts/python -m app.jira_connector.sync [--days 30] [--from-scratch]

- Which project is read is decided only by the project id (rules.project_status): the blocked list always wins, and
  no request ever carries the id of a blocked or excluded project (not even the permission check).
- Everything is fetched first; the lists (projects, people, access) are written in one transaction, then every allowed
  project in its own transaction. A project that fails (429 after 3 attempts, a filter error) writes nothing.
- Secrets are masked before writing ([REDACTED], the same filter as the Slack sync); there is no raw text column.
- Running it again does not duplicate items (UNIQUE project_id + item_key); a changed text is updated.
- S6-14: an issue with a security level and a comment with a visibility rule are never stored (skip reasons
  restricted_issue / restricted_comment). What Jira no longer gives is removed: an issue of the project that Jira
  returned but that is not stored now (restricted, moved, emptied) and an issue created in the sync window that Jira
  did not return (deleted, moved) are deleted with their comments; the comments of every synced issue are made equal
  to Jira's list. Known limit: a deleted or moved issue created before the window stays until --from-scratch.
- S6-10: an issue keeps its status name (status; NULL when Jira gives none, and always for comments).
- S6-16: an issue keeps who it is assigned to (assignee_id; NULL when unassigned, for a person not in jira_users, and
  always for comments).
- Every run is one sync_runs row. The e-mail, the token and the body of an error answer never reach the output.
- S6-11: a changed item loses its detector verdict; at the end every item without a current verdict is checked by
  the hidden instruction detector once (database/detector_scan.py).
"""
import argparse
import logging
import sqlite3
import sys
import time
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .. import settings
from ..database.detector_scan import scan_pending
from ..database.schema import connect, create_tables
from ..slack_connector import sanitize
from .client import HttpxJiraClient, JiraClient, JiraError
from .rules import ALLOWED, BLOCKED, EXCLUDED, blocked_list_error, project_list_warnings, project_status
from .transform import comment_item, issue_item, project_row, user_row

log = logging.getLogger("agentstack")

SOURCE = "jira"
DEFAULT_DAYS = 30
MIN_DAYS = 1
MAX_DAYS = 365


@dataclass
class ProjectResult:
    """The result of one project in this run. Carries no item text."""

    key: str
    name: str
    status: str  # "ok", "error", "excluded" or "blocked"
    new_items: int = 0
    updated_items: int = 0
    fetched: int = 0
    skipped: Counter = field(default_factory=Counter)
    people: int = 0
    deleted_items: int = 0
    removed_items: int = 0  # S6-14: rows deleted because Jira no longer gives them
    error_kind: str | None = None


@dataclass
class SyncResult:
    """What run_jira_sync did. result: "ok", "error" or "skipped" (the sync_runs value)."""

    result: str
    error_kind: str | None = None
    run_id: int | None = None  # sync_runs.id; None when nothing was written
    failed_to_start: bool = False
    projects: list[ProjectResult] = field(default_factory=list)
    project_count: int = 0
    allowed_count: int = 0
    blocked_count: int = 0
    user_count: int = 0
    access_rows: int = 0
    item_count: int = 0
    detector_checked: int = 0  # S6-11: items that got a detector verdict in this run
    detector_unchecked: int = 0  # S6-11: items left without one (checked at question time); -1: the check failed

    @property
    def ok_count(self) -> int:
        return sum(1 for p in self.projects if p.status == "ok")

    @property
    def failed_count(self) -> int:
        return sum(1 for p in self.projects if p.status == "error")


def error_kind(error: Exception) -> str:
    """A short type name for sync_runs.error_kind: never a message, a body or a value."""
    if isinstance(error, JiraError):
        if error.code == "rate_limited":
            return "RateLimited"
        if error.code == "connection_error":
            return "ConnectionError"
        if error.code.startswith("http_"):
            return "Http" + error.code[5:]
        return "InvalidResponse"
    if isinstance(error, sqlite3.Error):
        return "DatabaseError"
    return type(error).__name__


# --- sync_runs ------------------------------------------------------------------------------------------------

def _start_run(connection: sqlite3.Connection, now: Callable[[], datetime], trigger: str) -> int:
    with connection:
        cursor = connection.execute(
            "INSERT INTO sync_runs (source, trigger, started_at) VALUES (?, ?, ?)",
            (SOURCE, trigger, now().isoformat()),
        )
    return cursor.lastrowid


def _finish_run(connection: sqlite3.Connection, run_id: int, now: Callable[[], datetime], result: SyncResult) -> None:
    with connection:
        connection.execute(
            "UPDATE sync_runs SET finished_at = ?, result = ?, error_kind = ?, ok_count = ?, failed_count = ? "
            "WHERE id = ?",
            (now().isoformat(), result.result, result.error_kind, result.ok_count, result.failed_count, run_id),
        )


# --- lists ----------------------------------------------------------------------------------------------------

def _write_lists(
    connection: sqlite3.Connection, projects: list[dict], users: list[dict], access: dict[str, set[str]],
    allowed: list[str], blocked: list[str], updated_at: str, *, from_scratch: bool,
) -> dict[str, ProjectResult]:
    """Projects, people and access in one transaction; data of excluded and blocked projects is deleted."""
    seen_projects = {p["jira_id"] for p in projects}
    seen_users = {u["account_id"] for u in users}
    previously_allowed = {r[0] for r in connection.execute(
        "SELECT jira_id FROM jira_projects WHERE status = ?", (ALLOWED,)
    )}
    results: dict[str, ProjectResult] = {}
    with connection:
        if from_scratch:
            connection.execute("DELETE FROM jira_project_access")
            connection.execute("DELETE FROM jira_items")
        for p in projects:
            connection.execute(
                "INSERT INTO jira_projects (jira_id, project_key, name, status) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (jira_id) DO UPDATE SET project_key = excluded.project_key, name = excluded.name, "
                "status = excluded.status",
                (p["jira_id"], p["key"], p["name"], project_status(p["jira_id"], allowed, blocked)),
            )
        # A project no longer in the Jira list is never "allowed" (an empty allow list gives blocked or excluded).
        for (jira_id,) in connection.execute("SELECT jira_id FROM jira_projects").fetchall():
            if jira_id not in seen_projects:
                connection.execute(
                    "UPDATE jira_projects SET status = ? WHERE jira_id = ?",
                    (project_status(jira_id, [], blocked), jira_id),
                )
        for u in users:
            connection.execute(
                "INSERT INTO jira_users (account_id, display_name, is_active) VALUES (?, ?, 1) "
                "ON CONFLICT (account_id) DO UPDATE SET display_name = excluded.display_name, is_active = 1",
                (u["account_id"], u["display_name"]),
            )
        # Someone no longer in the user list (left, deactivated) keeps their items but browses nothing.
        for (account_id,) in connection.execute("SELECT account_id FROM jira_users").fetchall():
            if account_id not in seen_users:
                connection.execute("UPDATE jira_users SET is_active = 0 WHERE account_id = ?", (account_id,))
        # Access of allowed projects: as Jira says now (added and removed rows, no stale permission stays).
        for (jira_id,) in connection.execute(
            "SELECT jira_id FROM jira_projects WHERE status = ?", (ALLOWED,)
        ).fetchall():
            wanted = {account for account, ids in access.items() if jira_id in ids}
            for account in sorted(wanted):
                connection.execute(
                    "INSERT INTO jira_project_access (project_id, account_id, updated_at) VALUES (?, ?, ?) "
                    "ON CONFLICT (project_id, account_id) DO UPDATE SET updated_at = excluded.updated_at",
                    (jira_id, account, updated_at),
                )
            for (account,) in connection.execute(
                "SELECT account_id FROM jira_project_access WHERE project_id = ?", (jira_id,)
            ).fetchall():
                if account not in wanted:
                    connection.execute(
                        "DELETE FROM jira_project_access WHERE project_id = ? AND account_id = ?", (jira_id, account),
                    )
        # Old data of an excluded or blocked project is not kept.
        for jira_id, key, name, status in connection.execute(
            "SELECT jira_id, project_key, name, status FROM jira_projects WHERE status IN (?, ?)", (EXCLUDED, BLOCKED)
        ).fetchall():
            connection.execute("DELETE FROM jira_project_access WHERE project_id = ?", (jira_id,))
            deleted = connection.execute("DELETE FROM jira_items WHERE project_id = ?", (jira_id,)).rowcount
            if jira_id in seen_projects or jira_id in previously_allowed or deleted:
                results[jira_id] = ProjectResult(key=key, name=name, status=status, deleted_items=deleted)
    return results


# --- one project ----------------------------------------------------------------------------------------------

def _fetch_project(
    client: JiraClient, jira_id: str, days: int, result: ProjectResult, returned: set[str] | None = None,
) -> list[dict]:
    """Issues and their comments as rows (not masked yet). Issues of another project are dropped.

    returned (S6-14): filled with the key of every issue Jira gave for this project, stored or not.
    """
    rows: list[dict] = []
    for issue in client.search_issues(jira_id, days):
        result.fetched += 1
        if returned is not None and isinstance(issue, dict) and isinstance(issue.get("key"), str):
            returned.add(issue["key"])  # S6-14: Jira gave it here; if it is not stored now, the old row goes
        project = (issue.get("fields") or {}).get("project") if isinstance(issue, dict) else None
        if isinstance(project, dict) and str(project.get("id", jira_id)) != jira_id:
            result.skipped["other_project"] += 1
            continue
        row, reason = issue_item(issue, jira_id)
        if row is None:
            result.skipped[reason] += 1
            continue
        rows.append(row)
        for comment in client.issue_comments(row["item_key"]):
            result.fetched += 1
            comment_row, reason = comment_item(comment, row["item_key"], jira_id)
            if comment_row is None:
                result.skipped[reason] += 1
            else:
                rows.append(comment_row)
    return rows


def _remove_gone(
    connection: sqlite3.Connection, jira_id: str, rows: list[dict], returned: set[str], window_start: str,
) -> int:
    """S6-14: deletes what Jira no longer gives for this project (in the open transaction); returns the row count.

    - an issue Jira returned but that is not stored now (restricted, emptied, ...), with its comments;
    - an issue created since window_start that Jira did not return (deleted or moved), with its comments;
    - a comment of a synced issue that is not in Jira's comment list now (deleted or restricted).
    """
    kept_issues = {r["item_key"] for r in rows if r["kind"] == "issue"}
    kept_comments = {r["item_key"] for r in rows if r["kind"] == "comment"}
    gone = [
        key for key, sent_at_in_window in connection.execute(
            "SELECT item_key, julianday(sent_at) >= julianday(?) FROM jira_items "
            "WHERE project_id = ? AND kind = 'issue'",
            (window_start, jira_id),
        )
        if key not in kept_issues and (key in returned or sent_at_in_window)
    ]
    removed = 0
    for key in gone:
        removed += connection.execute(
            "DELETE FROM jira_items WHERE project_id = ? AND (item_key = ? OR (kind = 'comment' AND "
            "substr(item_key, 1, length(?) + 2) = ? || '#c'))",
            (jira_id, key, key, key),
        ).rowcount
    for key in sorted(kept_issues):
        for (comment_key,) in connection.execute(
            "SELECT item_key FROM jira_items WHERE project_id = ? AND kind = 'comment' "
            "AND substr(item_key, 1, length(?) + 2) = ? || '#c'",
            (jira_id, key, key),
        ).fetchall():
            if comment_key not in kept_comments:
                removed += connection.execute(
                    "DELETE FROM jira_items WHERE project_id = ? AND item_key = ?", (jira_id, comment_key),
                ).rowcount
    return removed


def _sync_project(
    connection: sqlite3.Connection, client: JiraClient, project: dict, allowed: list[str], blocked: list[str],
    *, days: int, window_start: str | None = None,
) -> ProjectResult:
    jira_id = project["jira_id"]
    result = ProjectResult(key=project["key"], name=project["name"], status="ok")

    def failed(error: Exception) -> ProjectResult:
        result.status, result.error_kind = "error", error_kind(error)
        return result

    # Defense: right before the requests the status is computed again from the project id.
    status = project_status(jira_id, allowed, blocked)
    if status != ALLOWED:
        result.status = status
        return result
    returned: set[str] = set()
    try:
        rows = _fetch_project(client, jira_id, days, result, returned)
    except JiraError as error:
        return failed(error)
    # Secrets are masked before the transaction: if the filter fails nothing of this project is written.
    try:
        for row in rows:
            masked = sanitize.sanitize(row.pop("text"))
            row["clean_text"] = masked.text
            row["secret_counts"] = sanitize.counts_json(masked)
    except Exception:  # the filter's own error carries no text we keep; only "FilterError" is recorded
        result.status, result.error_kind = "error", "FilterError"
        return result
    try:
        with connection:
            existing = {r[0] for r in connection.execute(
                "SELECT item_key FROM jira_items WHERE project_id = ?", (jira_id,)
            )}
            for row in rows:
                # An author who is not in the user list (an app, a former member): a row that browses nothing.
                connection.execute(
                    "INSERT INTO jira_users (account_id, display_name, is_active) VALUES (?, ?, 0) "
                    "ON CONFLICT (account_id) DO NOTHING",
                    (row["author_id"], row["author_name"]),
                )
                # S6-16: the assignee only on an issue, and only a person in jira_users (otherwise NULL).
                row["assignee_id"] = row.get("assignee_id") if row["kind"] == "issue" else None
                row["status"] = row.get("status") if row["kind"] == "issue" else None  # S6-10
                changed = connection.execute(
                    "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, "
                    "secret_counts, assignee_id, status) VALUES (:project_id, :item_key, :kind, :author_id, :sent_at, "
                    ":clean_text, :secret_counts, "
                    "(SELECT account_id FROM jira_users WHERE account_id = :assignee_id), :status) "
                    "ON CONFLICT (project_id, item_key) DO UPDATE SET kind = excluded.kind, "
                    "author_id = excluded.author_id, sent_at = excluded.sent_at, clean_text = excluded.clean_text, "
                    "secret_counts = excluded.secret_counts, is_suspicious = NULL, detector_score = NULL, "
                    "detector_rule_hit = NULL, detector_version = NULL, assignee_id = excluded.assignee_id, "
                    "status = excluded.status "
                    "WHERE jira_items.clean_text IS NOT excluded.clean_text "
                    "OR jira_items.author_id IS NOT excluded.author_id OR jira_items.sent_at IS NOT excluded.sent_at "
                    "OR jira_items.kind IS NOT excluded.kind "
                    "OR jira_items.secret_counts IS NOT excluded.secret_counts "
                    "OR jira_items.assignee_id IS NOT excluded.assignee_id OR jira_items.status IS NOT excluded.status",
                    row,
                ).rowcount
                if row["item_key"] in existing:
                    result.updated_items += changed
                else:
                    result.new_items += changed
            if window_start is not None:
                result.removed_items = _remove_gone(connection, jira_id, rows, returned, window_start)
    except sqlite3.Error as error:
        return failed(error)
    result.people = connection.execute(
        "SELECT count(*) FROM jira_project_access WHERE project_id = ?", (jira_id,)
    ).fetchone()[0]
    return result


# --- the run --------------------------------------------------------------------------------------------------

def is_configured() -> bool:
    """Jira sync needs the site address and the read account (e-mail + API token)."""
    return bool(settings.JIRA_BASE_URL and settings.JIRA_EMAIL and settings.JIRA_API_TOKEN)


def run_jira_sync(
    connection: sqlite3.Connection,
    now: Callable[[], datetime],
    trigger: str,
    *,
    client: JiraClient | None = None,
    days: int = DEFAULT_DAYS,
    from_scratch: bool = False,
    allowed: Iterable[str] | None = None,
    blocked: Iterable[str] | None = None,
) -> SyncResult:
    """One Jira sync. S5-11 calls it as run_jira_sync(connection, now, trigger).

    Without a client and without the Jira settings: "skipped", no request, nothing written. A blocked list with a
    value that is not a project id: "error", nothing written. Otherwise one sync_runs row (trigger as given).
    """
    allowed = list(settings.ALLOWED_JIRA_PROJECTS if allowed is None else allowed)
    blocked = list(settings.BLOCKED_JIRA_PROJECTS if blocked is None else blocked)
    if client is None and not is_configured():
        return SyncResult(result="skipped", error_kind="NotConfigured")
    if blocked_list_error(blocked):
        return SyncResult(result="error", error_kind="InvalidSettings", failed_to_start=True)

    create_tables(connection)
    own_client = client is None
    if own_client:
        client = HttpxJiraClient(settings.JIRA_BASE_URL, settings.JIRA_EMAIL, settings.JIRA_API_TOKEN, time.sleep)
    summary = SyncResult(result="ok")
    summary.run_id = _start_run(connection, now, trigger)
    try:
        # 1. Everything first; only allowed project ids are ever sent.
        try:
            projects = [row for row in map(project_row, client.list_projects()) if row]
            users = [row for row in map(user_row, client.list_users()) if row]
            allowed_ids = sorted(
                p["jira_id"] for p in projects if project_status(p["jira_id"], allowed, blocked) == ALLOWED
            )
            access = {u["account_id"]: client.browsable_project_ids(u["account_id"], allowed_ids) for u in users}
        except JiraError as error:
            summary.result, summary.error_kind, summary.failed_to_start = "error", error_kind(error), True
            _finish_run(connection, summary.run_id, now, summary)
            return summary

        # 2. Projects, people and access in one transaction.
        try:
            results = _write_lists(
                connection, projects, users, access, allowed, blocked, now().isoformat(), from_scratch=from_scratch,
            )
        except sqlite3.Error as error:
            summary.result, summary.error_kind, summary.failed_to_start = "error", error_kind(error), True
            _finish_run(connection, summary.run_id, now, summary)
            return summary

        # 3. Allowed projects, each in its own transaction.
        for project in sorted(projects, key=lambda p: p["key"]):
            if project_status(project["jira_id"], allowed, blocked) == ALLOWED:
                results[project["jira_id"]] = _sync_project(
                    connection, client, project, allowed, blocked, days=days,
                    window_start=(now() - timedelta(days=days)).isoformat(),
                )

        # 4. Summary and the sync_runs row.
        summary.projects = sorted(results.values(), key=lambda r: r.key)
        failed = [p for p in summary.projects if p.status == "error"]
        if failed:
            summary.result, summary.error_kind = "error", failed[0].error_kind
        statuses = Counter(
            project_status(p["jira_id"], allowed, blocked) for p in projects
        )
        summary.project_count = len(projects)
        summary.allowed_count = statuses[ALLOWED]
        summary.blocked_count = statuses[BLOCKED]
        summary.user_count = len(users)
        summary.access_rows = connection.execute("SELECT count(*) FROM jira_project_access").fetchone()[0]
        summary.item_count = connection.execute(
            "SELECT count(*) FROM jira_items i JOIN jira_projects p ON p.jira_id = i.project_id WHERE p.status = ?",
            (ALLOWED,),
        ).fetchone()[0]
        # 5. S6-11: the detector checks every item without a current verdict (a failure never fails the sync).
        try:
            scan = scan_pending(connection, "jira_items")
            summary.detector_checked, summary.detector_unchecked = scan.scanned, scan.unscanned
        except sqlite3.Error as error:
            summary.detector_unchecked = -1
            log.warning("Detector check at Jira sync failed: %s", type(error).__name__)
        _finish_run(connection, summary.run_id, now, summary)
        return summary
    finally:
        if own_client:
            client.close()


# --- command line ---------------------------------------------------------------------------------------------

def _project_line(r: ProjectResult, width: int) -> str:
    key = r.key.ljust(width)
    if r.status in (EXCLUDED, BLOCKED):
        extra = f", {r.deleted_items} old items deleted" if r.deleted_items else ""
        return f"{key} {r.status.ljust(9)} (no request made{extra})"
    if r.status == "error":
        return f"{key} ERROR     {r.error_kind} (nothing of this project was written)"
    skipped = sum(r.skipped.values())
    restricted = r.skipped["restricted_issue"] + r.skipped["restricted_comment"]
    extra = f" ({restricted} restricted)" if restricted else ""  # S6-14
    removed = f" · {r.removed_items} removed" if r.removed_items else ""  # S6-14: gone from Jira
    return (f"{key} ok        {r.new_items} new, {r.updated_items} updated / {r.fetched} fetched / "
            f"{skipped} skipped{extra} · {r.people} people{removed}")


def print_summary(result: SyncResult, write: Callable[[str], None]) -> None:
    """The result on the screen: counts per project. No item text is written."""
    if result.failed_to_start:
        write(f"ERROR {result.error_kind}. No project was synced.")
        return
    width = max((len(r.key) for r in result.projects), default=0) + 1
    for r in result.projects:
        write(_project_line(r, width))
    if result.detector_unchecked < 0:
        write("Detector: the check at sync failed; items are checked at question time.")
    else:
        write(f"Detector: {result.detector_checked} items checked, {result.detector_unchecked} not checked "
              "(checked at question time).")
    write(f"Loaded: {result.project_count} projects (allowed {result.allowed_count}, blocked {result.blocked_count}), "
          f"{result.user_count} users, {result.access_rows} access rows, {result.item_count} items.")


def run_command(
    argv: list[str],
    *,
    base_url: str,
    email: str,
    token: str,
    client_factory: Callable[[str, str, str], JiraClient],
    database_path: str | Path,
    allowed_projects: Iterable[str],
    blocked_projects: Iterable[str],
    now: Callable[[], datetime],
    write: Callable[[str], None],
) -> int:
    """Command line. Exit: 0 all ok (or Jira not configured), 1 at least one project failed, 2 could not start."""
    parser = argparse.ArgumentParser(
        prog="python -m app.jira_connector.sync",
        description="Fetches projects, people, access and the issues and comments of allowed projects from Jira.",
    )
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS,
                        help=f"Items updated in the last how many days (default {DEFAULT_DAYS}, "
                             f"minimum {MIN_DAYS}, maximum {MAX_DAYS}).")
    parser.add_argument("--from-scratch", action="store_true",
                        help="Deletes all Jira items and access rows before syncing.")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exit_:
        return 0 if exit_.code == 0 else 2
    if not MIN_DAYS <= args.days <= MAX_DAYS:
        write(f"--days must be at least {MIN_DAYS} and at most {MAX_DAYS}.")
        return 2
    if not base_url:
        write("Jira is not configured (JIRA_BASE_URL is empty in .env). Nothing was synced.")
        return 0
    if not email or not token:
        write("JIRA_EMAIL and JIRA_API_TOKEN are needed in .env for the Jira sync. Nothing was synced.")
        return 2
    allowed, blocked = list(allowed_projects), list(blocked_projects)
    # A wrongly written blocked list must not look like protection: nothing is fetched or written.
    error = blocked_list_error(blocked)
    if error:
        write(f"ERROR: {error}. Nothing was synced.")
        return 2
    for warning in project_list_warnings(allowed, blocked):
        write(f"WARNING: {warning}")

    client = client_factory(base_url, email, token)
    connection = connect(database_path)
    try:
        create_tables(connection)
        scratch_note = ", items and access rows will be deleted first" if args.from_scratch else ""
        write(f"Jira sync started (last {args.days} days{scratch_note}).")
        result = run_jira_sync(
            connection, now, "command", client=client, days=args.days, from_scratch=args.from_scratch,
            allowed=allowed, blocked=blocked,
        )
    finally:
        connection.close()
        close = getattr(client, "close", None)
        if close:
            close()
    print_summary(result, write)
    if result.failed_to_start:
        return 2
    return 1 if result.result == "error" else 0


def main() -> None:
    sys.exit(run_command(
        sys.argv[1:],
        base_url=settings.JIRA_BASE_URL,
        email=settings.JIRA_EMAIL,
        token=settings.JIRA_API_TOKEN,
        client_factory=lambda url, email, token: HttpxJiraClient(url, email, token, time.sleep),
        database_path=settings.DATABASE_PATH,
        allowed_projects=settings.ALLOWED_JIRA_PROJECTS,
        blocked_projects=settings.BLOCKED_JIRA_PROJECTS,
        now=lambda: datetime.now(timezone.utc),
        write=print,
    ))


if __name__ == "__main__":
    main()
