"""Jira seed data (S5-08): the demo Jira data without a real Jira site, and export of synced Jira data.

Run (inside server/):
  .venv/Scripts/python -m app.jira_connector.seed load [--file PATH]
  .venv/Scripts/python -m app.jira_connector.seed export [--file PATH] [--overwrite]

Only allowed projects, who may browse them, their items and the people they mention go into the file. Project status is
computed again from the project id when loading (rules.project_status, blocked wins): an item of a project that is not
allowed is never loaded. Load masks secrets like sync does ([REDACTED]); export writes only the masked text stored in
the database. The secret check runs on every file read and written: the token patterns must contain "EXAMPLE", and the
Jira API token and e-mail of the read account may not appear.
S6-16: an issue row may have an optional "assignee_id" (who it is assigned to); a comment row may not. A file without it
loads as before (NULL), and export writes it only for an assigned issue, so an unassigned file stays the same.
"""
import argparse
import json
import re
import sqlite3
import sys
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from pathlib import Path

from .. import settings
from ..database.detector_scan import scan_pending
from ..database.schema import connect, create_tables
from ..slack_connector import sanitize
from ..slack_connector.seed import check_for_secrets as check_slack_patterns
from .rules import ALLOWED, BLOCKED, blocked_list_error, project_list_warnings, project_status

FORMAT = "agentstack-jira-seed"
VERSION = 1
SEED_PATH = settings.ROOT / "demo-data" / "jira-seed.json"

JIRA_TABLES = ("jira_projects", "jira_users", "jira_project_access", "jira_items")
# An Atlassian API token looks like this; in a seed file it must be a fake one (with EXAMPLE).
_ATLASSIAN_PATTERN = re.compile(r"ATATT[A-Za-z0-9_\-=]+")
_PROJECT_ID = re.compile(r"[0-9]{1,18}")


class SeedError(ValueError):
    """The seed could not be written or read. Its message never contains secrets or item text."""


def _is_id(v: object) -> bool:
    return isinstance(v, str) and len(v) > 0


def _is_project_id(v: object) -> bool:
    return isinstance(v, str) and _PROJECT_ID.fullmatch(v) is not None


def _is_text(v: object) -> bool:
    return isinstance(v, str)


def _is_bit(v: object) -> bool:
    return type(v) is int and v in (0, 1)


def _is_kind(v: object) -> bool:
    return v in ("issue", "comment")


FIELDS = {
    "jira_projects": {"jira_id": _is_project_id, "key": _is_id, "name": _is_text},
    "jira_users": {"account_id": _is_id, "display_name": _is_text, "is_active": _is_bit},
    "jira_project_access": {"project_id": _is_project_id, "account_id": _is_id},
    "jira_items": {
        "project_id": _is_project_id, "item_key": _is_id, "kind": _is_kind, "author_id": _is_id,
        "sent_at": _is_id, "clean_text": _is_text,
    },
}


def check_for_secrets(content: str, *, token: str = "", email: str = "") -> None:
    """SeedError if the read account's token or e-mail is in the content, or a token pattern has no EXAMPLE.

    The message names only the pattern, never the matching text.
    """
    if token and token in content:
        raise SeedError("The seed content contains the Jira API token used for syncing.")
    if email and email in content:
        raise SeedError("The seed content contains the e-mail of the Jira read account.")
    for match in _ATLASSIAN_PATTERN.finditer(content):
        if "EXAMPLE" not in match.group():
            raise SeedError("The seed content has a secret pattern without EXAMPLE (atlassian_token).")
    try:
        check_slack_patterns(content)
    except ValueError as error:  # same patterns as the Slack seed (Slack, GitHub, Google, AWS keys)
        raise SeedError(str(error)) from None


def _serialize(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def _rows(connection: sqlite3.Connection, sql: str, params=()) -> list[dict]:
    cursor = connection.execute(sql, params)
    names = [c[0] for c in cursor.description]
    return [dict(zip(names, row)) for row in cursor.fetchall()]


def export_seed(connection: sqlite3.Connection) -> dict:
    """The allowed projects in the database, who may browse them, their (masked) items and the people involved."""
    projects = _rows(
        connection,
        "SELECT jira_id, project_key AS key, name FROM jira_projects WHERE status = ? ORDER BY jira_id", (ALLOWED,),
    )
    access = _rows(
        connection,
        "SELECT a.project_id, a.account_id FROM jira_project_access a "
        "JOIN jira_projects p ON p.jira_id = a.project_id WHERE p.status = ? ORDER BY a.project_id, a.account_id",
        (ALLOWED,),
    )
    items = _rows(
        connection,
        "SELECT i.project_id, i.item_key, i.kind, i.author_id, i.sent_at, i.clean_text, i.assignee_id "
        "FROM jira_items i "
        "JOIN jira_projects p ON p.jira_id = i.project_id WHERE p.status = ? ORDER BY i.project_id, i.item_key",
        (ALLOWED,),
    )
    for item in items:  # S6-16: written only for an assigned issue
        if item["assignee_id"] is None:
            del item["assignee_id"]
    involved = (
        {a["account_id"] for a in access} | {i["author_id"] for i in items}
        | {i["assignee_id"] for i in items if "assignee_id" in i}
    )
    users = [
        u for u in _rows(
            connection, "SELECT account_id, display_name, is_active FROM jira_users ORDER BY account_id",
        )
        if u["account_id"] in involved
    ]
    return {
        "format": FORMAT, "version": VERSION, "jira_projects": projects, "jira_users": users,
        "jira_project_access": access, "jira_items": items,
    }


def write_seed_file(data: dict, path: Path, *, overwrite: bool = False, token: str = "", email: str = "") -> None:
    """Writes the seed as JSON (UTF-8, LF). Writes nothing if the secret check fails."""
    content = _serialize(data)
    check_for_secrets(content, token=token, email=email)
    if path.exists() and not overwrite:
        raise SeedError(f"{path.name} already exists; use --overwrite to overwrite it.")
    with open(path, "w", encoding="utf-8", newline="\n") as file:
        file.write(content)


# S6-16: the one optional field of an item row (issues only).
OPTIONAL_ITEM_FIELDS = {"assignee_id": _is_id}


def _validate(data: object) -> None:
    if not isinstance(data, dict) or data.get("format") != FORMAT or data.get("version") != VERSION:
        raise SeedError(f"Seed file is invalid: format must be '{FORMAT}' and version {VERSION}.")
    if set(data) != {"format", "version", *FIELDS}:
        raise SeedError("Seed file is invalid: an unexpected or missing list.")
    for list_name, checks in FIELDS.items():
        rows = data[list_name]
        if not isinstance(rows, list):
            raise SeedError(f"Seed file is invalid: {list_name} must be a list.")
        optional = OPTIONAL_ITEM_FIELDS if list_name == "jira_items" else {}
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or not set(checks) <= set(row) <= set(checks) | set(optional):
                raise SeedError(f"Seed file is invalid: {list_name}[{index}] has wrong fields.")
            for name, check in (checks | {n: c for n, c in optional.items() if n in row}).items():
                if not check(row[name]):
                    raise SeedError(f"Seed file is invalid: {list_name}[{index}].{name}")
            if "assignee_id" in row and row["kind"] != "issue":
                raise SeedError(f"Seed file is invalid: {list_name}[{index}].assignee_id (only an issue has one)")


def read_seed(path: Path, *, token: str = "", email: str = "") -> dict:
    """Reads the seed file, checks its format and runs the secret check (also on the decoded text)."""
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as error:
        raise SeedError(f"Seed file could not be read: {path} ({type(error).__name__})") from None
    check_for_secrets(raw, token=token, email=email)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise SeedError("Seed file is not valid JSON.") from None
    _validate(data)
    check_for_secrets(_serialize(data), token=token, email=email)  # text hidden with \u escapes is checked too
    return data


def load_seed(
    connection: sqlite3.Connection,
    data: dict,
    allowed_projects: Iterable[str],
    now: Callable[[], datetime],
    *,
    blocked_projects: Iterable[str],
) -> dict[str, int]:
    """Loads the seed into empty Jira tables in one transaction. Only allowed projects get access rows and items."""
    create_tables(connection)
    for table in JIRA_TABLES:
        if connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]:
            raise SeedError(
                "The Jira tables are not empty; nothing was loaded. "
                "For a new database, delete the database file (server/agentstack.db)."
            )
    allowed, blocked = list(allowed_projects), list(blocked_projects)
    statuses = {p["jira_id"]: project_status(p["jira_id"], allowed, blocked) for p in data["jira_projects"]}
    readable = {jira_id for jira_id, status in statuses.items() if status == ALLOWED}
    # Secrets are masked before the transaction, the same way as in sync: a failing filter loads nothing.
    try:
        items = []
        for item in data["jira_items"]:
            if item["project_id"] in readable:
                masked = sanitize.sanitize(item["clean_text"])
                items.append(item | {"clean_text": masked.text, "secret_counts": sanitize.counts_json(masked)})
    except Exception:
        raise SeedError("The secret filter failed; nothing was loaded.") from None
    updated_at = now().isoformat()
    counts = {"projects": 0, "allowed_projects": len(readable), "blocked_projects": 0, "users": 0,
              "access_rows": 0, "items": 0}
    try:
        with connection:
            for p in data["jira_projects"]:
                connection.execute(
                    "INSERT INTO jira_projects (jira_id, project_key, name, status) VALUES (?, ?, ?, ?)",
                    (p["jira_id"], p["key"], p["name"], statuses[p["jira_id"]]),
                )
                counts["projects"] += 1
                counts["blocked_projects"] += statuses[p["jira_id"]] == BLOCKED
            for u in data["jira_users"]:
                connection.execute(
                    "INSERT INTO jira_users (account_id, display_name, is_active) VALUES (?, ?, ?)",
                    (u["account_id"], u["display_name"], u["is_active"]),
                )
                counts["users"] += 1
            for a in data["jira_project_access"]:
                if a["project_id"] in readable:
                    connection.execute(
                        "INSERT INTO jira_project_access (project_id, account_id, updated_at) VALUES (?, ?, ?)",
                        (a["project_id"], a["account_id"], updated_at),
                    )
                    counts["access_rows"] += 1
            for item in items:
                # S6-16: an assignee who is not in the file's people is NULL, the same rule as sync.
                connection.execute(
                    "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, "
                    "secret_counts, assignee_id) VALUES (:project_id, :item_key, :kind, :author_id, :sent_at, "
                    ":clean_text, :secret_counts, (SELECT account_id FROM jira_users WHERE account_id = :assignee_id))",
                    {"assignee_id": None} | item,
                )
                counts["items"] += 1
    except sqlite3.IntegrityError:
        raise SeedError("Seed file is inconsistent (missing project/person or a repeated row); "
                        "nothing was loaded.") from None
    return counts


def run_command(
    argv: list[str],
    *,
    database_path: str | Path,
    allowed_projects: Iterable[str],
    blocked_projects: Iterable[str],
    now: Callable[[], datetime],
    write: Callable[[str], None],
    token: str = "",
    email: str = "",
) -> int:
    """Command line. Exit: 0 ok, 1 error, 2 wrong usage or an invalid blocked list."""
    parser = argparse.ArgumentParser(prog="python -m app.jira_connector.seed", description="Jira seed data.")
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export", help="Writes the allowed project data in the database to JSON.")
    export.add_argument("--file", type=Path, default=SEED_PATH)
    export.add_argument("--overwrite", action="store_true", help="Overwrites an existing file.")
    load = sub.add_parser("load", help="Loads the JSON file into empty Jira tables.")
    load.add_argument("--file", type=Path, default=SEED_PATH)
    try:
        args = parser.parse_args(argv)
    except SystemExit as exit_:
        return 0 if exit_.code == 0 else 2

    try:
        if args.command == "export":
            connection = connect(database_path)
            try:
                create_tables(connection)
                data = export_seed(connection)
            finally:
                connection.close()
            if not data["jira_projects"]:
                write("No allowed Jira project in the database; run 'python -m app.jira_connector.sync' first.")
                return 1
            write_seed_file(data, args.file, overwrite=args.overwrite, token=token, email=email)
            write(f"{args.file} written: {len(data['jira_projects'])} projects, {len(data['jira_users'])} users, "
                  f"{len(data['jira_project_access'])} access rows, {len(data['jira_items'])} items.")
            return 0

        allowed, blocked = list(allowed_projects), list(blocked_projects)
        # A wrongly written blocked list must not look like protection: nothing is loaded.
        error = blocked_list_error(blocked)
        if error:
            write(f"ERROR: {error}. Nothing was loaded.")
            return 2
        for warning in project_list_warnings(allowed, blocked):
            write(f"WARNING: {warning}")
        data = read_seed(args.file, token=token, email=email)
        connection = connect(database_path)
        try:
            create_tables(connection)
            counts = load_seed(connection, data, allowed, now, blocked_projects=blocked)
            scan = scan_pending(connection, "jira_items")  # S6-11: the same check as sync
        finally:
            connection.close()
        write(f"Detector: {scan.scanned} items checked, {scan.unscanned} not checked (checked at question time).")
        write(f"Loaded: {counts['projects']} projects (allowed {counts['allowed_projects']}, "
              f"blocked {counts['blocked_projects']}), {counts['users']} users, "
              f"{counts['access_rows']} access rows, {counts['items']} items.")
        return 0
    except SeedError as error:
        write(f"ERROR: {error}")
        return 1


def main() -> None:
    sys.exit(run_command(
        sys.argv[1:],
        database_path=settings.DATABASE_PATH,
        allowed_projects=settings.ALLOWED_JIRA_PROJECTS,
        blocked_projects=settings.BLOCKED_JIRA_PROJECTS,
        now=lambda: datetime.now(timezone.utc),
        write=print,
        token=settings.JIRA_API_TOKEN,
        email=settings.JIRA_EMAIL,
    ))


if __name__ == "__main__":
    main()
