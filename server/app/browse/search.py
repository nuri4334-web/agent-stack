"""Search of the Slack, Jira and GitHub tabs (S6-29): stored, masked text only. Never the detector, the AI, an
external service or an audit row, and the query text is never stored or logged.

The scope of a search is exactly what the tab's own read endpoint allows, source by source: every source is first
resolved by the same functions as the tab (`browse.access`: channel by name, project by key, repository by name;
the blocked list always wins there). Nothing here decides access by itself. A source that is not resolved is never
queried. Only clean text is searched, and only rows the detector cleared (`is_suspicious = 0`).
"""
import sqlite3
from collections.abc import Callable
from datetime import datetime

from ..accounts.rules import SignedInPerson
from ..data_selection.github import listable_repo_names
from ..data_selection.jira import listable_jira_projects
from ..data_selection.rules import resolve_slack_mentions
from ..data_selection.selection import person_channel_names
from . import access, github_file
from .read import (
    _LEFT_CHANNEL, _LEFT_USER, UNKNOWN, _cutoff, _name, _status_select, _utc_now,
)

QUERY_MIN = 2
QUERY_MAX = 100
RESULT_MAX = 50
LINE_TEXT_MAX = 300
_ESCAPE = "\\"


def clean_query(value: str) -> str | None:
    """The trimmed query when it has 2 to 100 characters, else None. Plain text: nothing in it has a special meaning."""
    query = value.strip()
    return query if QUERY_MIN <= len(query) <= QUERY_MAX else None


def like_pattern(query: str) -> str:
    """A LIKE pattern that matches the query as plain text (`%`, `_` and the escape character are escaped)."""
    escaped = query.replace(_ESCAPE, _ESCAPE * 2).replace("%", _ESCAPE + "%").replace("_", _ESCAPE + "_")
    return f"%{escaped}%"


def _has(text: str, query: str) -> bool:
    return query.lower() in text.lower()


class _Collector:
    """At most RESULT_MAX results; one more match only sets `truncated`."""

    def __init__(self) -> None:
        self.results: list[dict] = []
        self.truncated = False

    def add(self, result: dict) -> bool:
        """False when the list is full (the result is dropped and `truncated` is set)."""
        if len(self.results) >= RESULT_MAX:
            self.truncated = True
            return False
        self.results.append(result)
        return True

    @property
    def full(self) -> bool:
        return self.truncated


def slack_search(
    connection: sqlite3.Connection, person: SignedInPerson, query: str, now: Callable[[], datetime] = _utc_now,
) -> dict:
    out = _Collector()
    names = person_channel_names(connection, person.slack_user_id)
    channels: list[tuple[str, str]] = []  # (id, name) of the channels the tab would open
    for name in names:
        channel_id = access.slack_channel_id(connection, person, name)
        if channel_id is not None:
            channels.append((channel_id, access.normalize_channel_name(name)))
    for _, name in channels:
        if _has(name, query):
            out.add({"type": "channel", "channel": name})
    if channels and not out.full:
        user_names: dict[str, str] = {}
        for slack_id, display_name, real_name in connection.execute(
            "SELECT slack_id, display_name, real_name FROM slack_users"
        ):
            shown = _name(real_name, display_name)
            if shown:
                user_names[slack_id] = shown
        channel_names = {slack_id: n for slack_id, n in connection.execute("SELECT slack_id, name FROM channels")}
        id_list = [channel_id for channel_id, _ in channels]
        marks = ",".join("?" for _ in id_list)
        shown_name = dict(channels)
        rows = connection.execute(
            "SELECT m.channel_id, m.ts, m.sent_at, u.real_name, u.display_name, m.clean_text "
            "FROM messages m LEFT JOIN slack_users u ON u.slack_id = m.author_id "
            f"WHERE m.channel_id IN ({marks}) AND julianday(m.sent_at) >= julianday(?) AND m.is_suspicious = 0 "
            "AND m.clean_text LIKE ? ESCAPE '\\' ORDER BY m.sent_at DESC, m.ts DESC",
            [*id_list, _cutoff(now), like_pattern(query)],
        )
        for channel_id, ts, sent_at, real_name, display_name, clean_text in rows:
            text = resolve_slack_mentions(clean_text, user_names, channel_names)
            text = _LEFT_CHANNEL.sub("#unknown", _LEFT_USER.sub("@unknown", text))
            if not _has(text, query):  # what the person sees must contain the query (never an id behind a mention)
                continue
            added = out.add({
                "type": "message", "channel": shown_name[channel_id], "ts": ts,
                "author": _name(real_name, display_name) or UNKNOWN, "sent_at": sent_at, "text": text,
            })
            if not added:
                break
    return {"query": query, "results": out.results, "truncated": out.truncated}


def jira_search(
    connection: sqlite3.Connection, person: SignedInPerson, query: str, now: Callable[[], datetime] = _utc_now,
) -> dict:
    out = _Collector()
    cutoff = _cutoff(now)
    pattern = like_pattern(query)
    status = _status_select(connection)
    for key, _ in listable_jira_projects(connection, person.jira_account_id):
        project_id = access.jira_project_id(connection, person, key)
        if project_id is None:
            continue
        rows = connection.execute(
            f"SELECT i.item_key, i.clean_text, {status}, i.sent_at FROM jira_items i "
            "WHERE i.project_id = ? AND i.kind = 'issue' AND julianday(i.sent_at) >= julianday(?) "
            "AND i.is_suspicious = 0 AND (i.clean_text LIKE ? ESCAPE '\\' OR i.item_key LIKE ? ESCAPE '\\') "
            "ORDER BY i.sent_at DESC, i.item_key DESC",
            (project_id, cutoff, pattern, pattern),
        )
        for item_key, clean_text, item_status, sent_at in rows:
            if not (_has(clean_text, query) or _has(item_key, query)):
                continue
            title = clean_text.partition("\n")[0]
            if not out.add({
                "key": item_key, "project": key.strip().upper(), "title": title, "status": item_status,
                "updated_at": sent_at,
            }):
                break
        if out.full:
            break
    return {"query": query, "results": out.results, "truncated": out.truncated}


def github_search(connection: sqlite3.Connection, person: SignedInPerson, query: str) -> dict:
    out = _Collector()
    pattern = like_pattern(query)
    for name in listable_repo_names(connection, person.github_account_id):
        repo_id = access.github_repo_id(connection, person, name)
        if repo_id is None:
            continue
        rows = connection.execute(
            "SELECT path, clean_text FROM github_files WHERE repo_id = ? AND skipped IS NULL "
            "AND clean_text IS NOT NULL AND is_suspicious = 0 "
            "AND (path LIKE ? ESCAPE '\\' OR clean_text LIKE ? ESCAPE '\\') ORDER BY path",
            (repo_id, pattern, pattern),
        )
        for path, clean_text in rows:
            if _has(path, query) and not out.add({"type": "file", "repo": name, "path": path}):
                break
            for number, line in enumerate(github_file._lines(clean_text), start=1):
                if _has(line, query) and not out.add({
                    "type": "line", "repo": name, "path": path, "line_no": number, "text": line[:LINE_TEXT_MAX],
                }):
                    break
            if out.full:
                break
        if out.full:
            break
    return {"query": query, "results": out.results, "truncated": out.truncated}
