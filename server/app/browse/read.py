"""Read side of the browse endpoints (S6-09): stored rows only. Never the detector, the AI or an audit row.

Nothing here returns an id, an e-mail, a score or secret counts; a person without a name is "Unknown".
"""
import re
import sqlite3
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from ..data_selection.rules import resolve_slack_mentions

BROWSE_DAYS = 30
LIMIT_DEFAULT = 50
LIMIT_MAX = 100
COMMENT_LIMIT = 50
UNKNOWN = "Unknown"
REDACTED = "[REDACTED]"

TS_FORM = re.compile(r"\d{10}\.\d{6}")
_LEFT_USER = re.compile(r"<@[UW][A-Z0-9]+(?:\|[^>]*)?>")
_LEFT_CHANNEL = re.compile(r"<#[CG][A-Z0-9]+(?:\|[^>]*)?>")


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _name(*values: str | None) -> str | None:
    for value in values:
        if value and value.strip():
            return value.strip()
    return None


def _verdict(value: int | None) -> bool | None:
    return None if value is None else bool(value)


def _cutoff(now: Callable[[], datetime]) -> str:
    return (now() - timedelta(days=BROWSE_DAYS)).astimezone(timezone.utc).isoformat()


def slack_messages(
    connection: sqlite3.Connection, channel_id: str, channel_name: str, *, before: str | None, limit: int,
    now: Callable[[], datetime] = _utc_now,
) -> dict:
    user_names: dict[str, str] = {}
    for slack_id, display_name, real_name in connection.execute(
        "SELECT slack_id, display_name, real_name FROM slack_users"
    ):
        name = _name(real_name, display_name)
        if name:
            user_names[slack_id] = name
    channel_names = {slack_id: name for slack_id, name in connection.execute("SELECT slack_id, name FROM channels")}
    sql = (
        "SELECT m.ts, m.sent_at, u.real_name, u.display_name, m.clean_text, m.is_suspicious "
        "FROM messages m LEFT JOIN slack_users u ON u.slack_id = m.author_id "
        "WHERE m.channel_id = ? AND julianday(m.sent_at) >= julianday(?)"
    )
    params: list = [channel_id, _cutoff(now)]
    if before is not None:
        sql += " AND m.ts < ?"
        params.append(before)
    sql += " ORDER BY m.sent_at DESC, m.ts DESC LIMIT ?"
    params.append(limit + 1)
    rows = connection.execute(sql, params).fetchall()
    more = len(rows) > limit
    rows = rows[:limit]
    messages = []
    for ts, sent_at, real_name, display_name, clean_text, suspicious in rows:
        text = resolve_slack_mentions(clean_text, user_names, channel_names)
        text = _LEFT_CHANNEL.sub("#unknown", _LEFT_USER.sub("@unknown", text))
        messages.append({
            "ts": ts, "sent_at": sent_at, "author": _name(real_name, display_name) or UNKNOWN, "text": text,
            "suspicious": _verdict(suspicious), "masked": text.count(REDACTED),
        })
    return {
        "channel": {"name": channel_name}, "messages": messages,
        "next_before": messages[-1]["ts"] if more and messages else None,
    }


def _status_select(connection: sqlite3.Connection) -> str:
    columns = {row[1] for row in connection.execute("PRAGMA table_info(jira_items)")}
    return "i.status" if "status" in columns else "NULL"


def jira_items(
    connection: sqlite3.Connection, project_id: str, key: str, *, before: str | None, limit: int,
    now: Callable[[], datetime] = _utc_now,
) -> dict:
    cutoff = _cutoff(now)
    sql = (
        "SELECT i.item_key, i.clean_text, a.display_name, i.sent_at, " + _status_select(connection) + ", "
        "s.display_name, i.is_suspicious, i.assignee_id FROM jira_items i "
        "LEFT JOIN jira_users a ON a.account_id = i.author_id "
        "LEFT JOIN jira_users s ON s.account_id = i.assignee_id "
        "WHERE i.project_id = ? AND i.kind = 'issue' AND julianday(i.sent_at) >= julianday(?)"
    )
    params: list = [project_id, cutoff]
    if before is not None:
        sql += " AND i.sent_at < ?"
        params.append(before)
    sql += " ORDER BY i.sent_at DESC, i.item_key DESC LIMIT ?"
    params.append(limit + 1)
    rows = connection.execute(sql, params).fetchall()
    more = len(rows) > limit
    rows = rows[:limit]
    items = []
    for item_key, clean_text, author, sent_at, status, assignee, suspicious, assignee_id in rows:
        title, _, text = clean_text.partition("\n")
        comments = _comments(connection, project_id, item_key, cutoff)
        items.append({
            "key": item_key, "title": title, "text": text, "author": _name(author) or UNKNOWN, "sent_at": sent_at,
            "status": status, "assignee": None if assignee_id is None else (_name(assignee) or UNKNOWN), "suspicious": _verdict(suspicious),
            "masked": title.count(REDACTED) + text.count(REDACTED), "comments": comments,
        })
    return {"project": {"key": key}, "items": items, "next_before": items[-1]["sent_at"] if more and items else None}


def _comments(connection: sqlite3.Connection, project_id: str, issue_key: str, cutoff: str) -> list[dict]:
    prefix = issue_key + "#c"
    rows = connection.execute(
        "SELECT a.display_name, i.sent_at, i.clean_text, i.is_suspicious FROM jira_items i "
        "LEFT JOIN jira_users a ON a.account_id = i.author_id "
        "WHERE i.project_id = ? AND i.kind = 'comment' AND substr(i.item_key, 1, ?) = ? "
        "AND julianday(i.sent_at) >= julianday(?) ORDER BY i.sent_at DESC, i.item_key DESC LIMIT ?",
        (project_id, len(prefix), prefix, cutoff, COMMENT_LIMIT),
    ).fetchall()
    return [
        {"author": _name(author) or UNKNOWN, "sent_at": sent_at, "text": text, "suspicious": _verdict(suspicious),
         "masked": text.count(REDACTED)}
        for author, sent_at, text, suspicious in reversed(rows)
    ]


def github_repo_map(connection: sqlite3.Connection, repo_id: str, repo_name: str) -> dict:
    """The repository map as the person sees it: the stored lines in path order (the repo line, path "", first).

    Only the status, its time and the stored lines: no edit marks, no ids, no file text. Never the AI, GitHub or an audit row.
    """
    row = connection.execute(
        "SELECT map_status, map_updated_at FROM github_repos WHERE repo_id = ?", (repo_id,),
    ).fetchone()
    map_status, map_updated_at = row if row else ("none", None)
    lines = [
        {"path": path, "line": line}
        for path, line in connection.execute("SELECT path, line FROM repo_map WHERE repo_id = ? ORDER BY path", (repo_id,))
    ]
    return {"repo": repo_name, "map_status": map_status, "map_updated_at": map_updated_at, "lines": lines}
