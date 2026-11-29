"""Data of the Security screen (S5-02; API contract 9h). Admin only; reads only, never writes.

Never a raw value, a token, a hash or a session id. Every text is shown the way it is stored (secrets are already
[REDACTED]) and goes through the secret filter once more on the way out (defense in depth).
Details: docs/api-contract.md 9h.
"""
import json
import re
import sqlite3
from datetime import datetime

from ..data_selection.rules import author_name
from ..filters.api import mask_secrets
from .log import list_request_events

FLAGGED_KINDS = ("all", "removed", "secret_masked", "question_secret")
LIST_LIMIT_DEFAULT = 100
LIST_LIMIT_MAX = 500

_REQUEST_ID = re.compile(r"[0-9a-f]{1,64}", re.ASCII)
# The text sent to the AI starts like this (gateway.ask_ai); the question ends at the first blank line before the messages.
_QUESTION_PREFIX = "User question: "
_QUESTION_END = "\n\nRelevant messages:\n"


def is_request_id(value: object) -> bool:
    return isinstance(value, str) and _REQUEST_ID.fullmatch(value) is not None


def _recheck(text: str | None) -> str | None:
    """The text unchanged unless the secret filter still finds a secret in it; then that text with [REDACTED]."""
    if text is None:
        return None
    result = mask_secrets(text)
    return result.text if result.counts else text


def _when(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _question_of(masked_text: str | None) -> str | None:
    """The masked question out of the stored data text; never any message text. None if the format is unknown."""
    if masked_text is None or not masked_text.startswith(_QUESTION_PREFIX):
        return None
    return masked_text[len(_QUESTION_PREFIX):].split(_QUESTION_END, 1)[0]


# --- flagged messages ---

def _removed_items(
    connection: sqlite3.Connection, limit: int, request_id: str | None = None,
) -> list[dict[str, object]]:
    where, params = ("WHERE request_id = ?", (request_id,)) if request_id else ("", ())
    rows = connection.execute(
        "SELECT id, request_id, created_at, source, channel_name, author_name, masked_text "
        f"FROM suspicious_messages {where} ORDER BY id DESC LIMIT ?",
        (*params, limit),
    ).fetchall()
    if not rows:
        return []
    # Score and rule hit: the k-th removed message of a (request, source, channel) pairs with the k-th removed
    # detector row of the same group; if the counts differ, nothing is paired.
    ids = sorted({row[1] for row in rows})
    marks = ", ".join("?" * len(ids))
    group_rows: dict[tuple[str, str, str], list[int]] = {}
    for sid, rid, source, channel in connection.execute(
        f"SELECT id, request_id, source, channel_name FROM suspicious_messages WHERE request_id IN ({marks}) ORDER BY id",
        ids,
    ).fetchall():
        group_rows.setdefault((rid, source, channel), []).append(sid)
    detector: dict[tuple[str, str, str], list[tuple[float | None, int]]] = {}
    for rid, source, channel, score, rule_hit in connection.execute(
        "SELECT request_id, source, channel_name, score, rule_hit FROM detector_scores "
        f"WHERE removed = 1 AND request_id IN ({marks}) ORDER BY id",
        ids,
    ).fetchall():
        detector.setdefault((rid, source, channel), []).append((score, rule_hit))
    items = []
    for sid, rid, created_at, source, channel, author, text in rows:
        key = (rid, source, channel)
        score = rule_hit = None
        if len(group_rows[key]) == len(detector.get(key, ())):
            score, rule_hit_value = detector[key][group_rows[key].index(sid)]
            rule_hit = bool(rule_hit_value)
        items.append({
            "kind": "removed", "source": source, "channel": channel, "author": author or None, "time": created_at,
            "masked_text": _recheck(text), "kinds": {}, "score": score, "rule_hit": rule_hit, "request_id": rid,
        })
    return items


def _secret_masked_items(connection: sqlite3.Connection, limit: int) -> list[dict[str, object]]:
    """Stored Slack messages and Jira items that had secrets masked at sync. A blocked channel or project is never listed."""
    items: list[dict[str, object]] = []
    for sent_at, channel, slack_id, real_name, display_name, text, counts in connection.execute(
        "SELECT m.sent_at, c.name, m.author_id, u.real_name, u.display_name, m.clean_text, m.secret_counts "
        "FROM messages m JOIN channels c ON c.slack_id = m.channel_id "
        "LEFT JOIN slack_users u ON u.slack_id = m.author_id "
        "WHERE c.status != 'blocked' AND EXISTS (SELECT 1 FROM json_each(m.secret_counts)) "
        "ORDER BY julianday(m.sent_at) DESC, m.id DESC LIMIT ?",
        (limit,),
    ).fetchall():
        items.append({
            "kind": "secret_masked", "source": "slack", "channel": channel,
            "author": author_name(real_name, display_name, slack_id), "time": sent_at,
            "masked_text": _recheck(text), "kinds": json.loads(counts), "score": None, "rule_hit": None,
            "request_id": None,
        })
    for sent_at, key, display_name, text, counts in connection.execute(
        "SELECT i.sent_at, p.project_key, u.display_name, i.clean_text, i.secret_counts "
        "FROM jira_items i JOIN jira_projects p ON p.jira_id = i.project_id "
        "LEFT JOIN jira_users u ON u.account_id = i.author_id "
        "WHERE p.status != 'blocked' AND EXISTS (SELECT 1 FROM json_each(i.secret_counts)) "
        "ORDER BY julianday(i.sent_at) DESC, i.id DESC LIMIT ?",
        (limit,),
    ).fetchall():
        items.append({
            "kind": "secret_masked", "source": "jira", "channel": key, "author": display_name or None,
            "time": sent_at, "masked_text": _recheck(text), "kinds": json.loads(counts), "score": None,
            "rule_hit": None, "request_id": None,
        })
    return items


def _question_secret_items(connection: sqlite3.Connection, limit: int) -> list[dict[str, object]]:
    rows = connection.execute(
        "SELECT e.created_at, e.request_id, p.username, c.name, e.masked_kinds "
        "FROM audit_events e LEFT JOIN people p ON p.id = e.person_id "
        "LEFT JOIN channels c ON c.slack_id = e.channel_id "
        "WHERE e.step = 'sanitization' AND e.alarm = 1 ORDER BY e.id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    if not rows:
        return []
    ids = [row[1] for row in rows]
    marks = ", ".join("?" * len(ids))
    texts = dict(connection.execute(
        f"SELECT request_id, masked_text FROM masked_texts WHERE request_id IN ({marks})", ids
    ).fetchall())
    return [
        {
            "kind": "question_secret", "source": None, "channel": channel, "author": username, "time": created_at,
            "masked_text": _recheck(_question_of(texts.get(request_id))), "kinds": json.loads(kinds),
            "score": None, "rule_hit": None, "request_id": request_id,
        }
        for created_at, request_id, username, channel, kinds in rows
    ]


def flagged_items(connection: sqlite3.Connection, kind: str, limit: int) -> list[dict[str, object]]:
    """Every flagged message of the chosen kind(s), newest first; `limit` always applies to the merged list."""
    if kind not in FLAGGED_KINDS:
        raise ValueError("Unknown kind.")
    items: list[dict[str, object]] = []
    if kind in ("all", "removed"):
        items += _removed_items(connection, limit)
    if kind in ("all", "secret_masked"):
        items += _secret_masked_items(connection, limit)
    if kind in ("all", "question_secret"):
        items += _question_secret_items(connection, limit)
    items.sort(key=lambda item: _when(str(item["time"])), reverse=True)
    return items[:limit]


# --- one request ---

def request_detail(connection: sqlite3.Connection, request_id: str) -> dict[str, object] | None:
    """Everything stored about one request, or None if it has no event."""
    if not is_request_id(request_id):
        return None
    events = list_request_events(connection, request_id)
    if not events:
        return None
    call = connection.execute(
        "SELECT created_at, model, result, messages_sent, duration_ms, input_tokens, output_tokens "
        "FROM ai_calls WHERE request_id = ? ORDER BY id DESC LIMIT 1",
        (request_id,),
    ).fetchone()
    scores = connection.execute(
        "SELECT created_at, source, channel_name, score, rule_hit, removed FROM detector_scores "
        "WHERE request_id = ? ORDER BY id DESC",
        (request_id,),
    ).fetchall()
    text = connection.execute("SELECT masked_text FROM masked_texts WHERE request_id = ?", (request_id,)).fetchone()
    return {
        "events": events,
        "ai_call": None if call is None else dict(zip(
            ("created_at", "model", "result", "messages_sent", "duration_ms", "input_tokens", "output_tokens"), call
        )),
        "detector_scores": [
            {"created_at": created_at, "source": source, "channel": channel, "score": score,
             "rule_hit": bool(rule_hit), "removed": bool(removed)}
            for created_at, source, channel, score, rule_hit, removed in scores
        ],
        "masked_text": _recheck(text[0]) if text else None,
        "removed": _removed_items(connection, LIST_LIMIT_MAX, request_id),
    }


# --- AI calls and sessions ---

def ai_calls_overview(connection: sqlite3.Connection, limit: int) -> dict[str, object]:
    calls_total, tokens, avg_duration, failed = connection.execute(
        "SELECT COUNT(*), COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0), "
        "COALESCE(AVG(duration_ms), 0), COALESCE(SUM(result != 'ok'), 0) FROM ai_calls"
    ).fetchone()
    rows = connection.execute(
        "SELECT a.request_id, a.created_at, "
        "(SELECT p.username FROM audit_events e JOIN people p ON p.id = e.person_id "
        " WHERE e.request_id = a.request_id ORDER BY e.id LIMIT 1), "
        "a.model, a.result, a.messages_sent, a.duration_ms, a.input_tokens, a.output_tokens "
        "FROM ai_calls a ORDER BY julianday(a.created_at) DESC, a.id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    targets: dict[str, set[str]] = {}
    if rows:
        ids = sorted({row[0] for row in rows})
        marks = ", ".join("?" * len(ids))
        for rid, name in connection.execute(
            f"SELECT DISTINCT e.request_id, c.name FROM audit_events e JOIN channels c ON c.slack_id = e.channel_id "
            f"WHERE e.request_id IN ({marks})", ids,
        ).fetchall():
            targets.setdefault(rid, set()).add(name)
        # Jira projects have no column in audit_events; their keys come from the detector rows of the request.
        for rid, key in connection.execute(
            f"SELECT DISTINCT request_id, channel_name FROM detector_scores "
            f"WHERE source = 'jira' AND request_id IN ({marks})", ids,
        ).fetchall():
            targets.setdefault(rid, set()).add(key)
    return {
        "totals": {
            "calls": calls_total, "tokens": tokens, "avg_duration_ms": round(avg_duration, 2), "failed": failed,
        },
        "calls": [
            {
                "request_id": rid, "created_at": created_at, "username": username,
                "targets": sorted(targets.get(rid, ())), "model": model, "result": result,
                "messages_sent": messages_sent, "duration_ms": duration_ms,
                "input_tokens": input_tokens, "output_tokens": output_tokens,
            }
            for rid, created_at, username, model, result, messages_sent, duration_ms, input_tokens, output_tokens
            in rows
        ],
    }


def active_sessions(connection: sqlite3.Connection, now: datetime) -> list[dict[str, str]]:
    """Sessions that have not expired, newest first. Never the session id or the token hash (not even selected)."""
    rows = connection.execute(
        "SELECT p.username, p.display_name, s.created_at, s.last_seen_at, s.expires_at "
        "FROM sessions s JOIN people p ON p.id = s.person_id ORDER BY julianday(s.created_at) DESC, s.id DESC"
    ).fetchall()
    return [
        dict(zip(("username", "name", "created_at", "last_seen_at", "expires_at"), row))
        for row in rows if _when(row[4]) > now
    ]
