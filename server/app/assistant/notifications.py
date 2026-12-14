"""Assistant notifications (S6-05): "You have a new task" and "<name> mentioned you", with no AI at all.

After every sync the server looks, for every active person, at the Slack messages and Jira issues of the last
NOTIFY_WINDOW_HOURS. A notification is made only when the person may read the place **by the question-time rule**
(the same functions as a "#channel" / "@KEY" question; the blocked list always wins), the text is not the person's
own, and the detector has passed it (a stored verdict, else a live one; no verdict = no notification, tried again
next run). The words of a message never start anything: the server's rule alone does.

What is stored holds no text; the `label` and the `question` are fixed templates whose only variable parts
are an issue key, a project key, a channel name and a person's name. Nothing is written to the audit log, the
`ai_calls` table or the server log by this module.
"""
import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from .. import settings
from ..actions import api as action_api
from ..actions import store as action_store
from ..actions.checks import project_decision
from ..data_selection.rules import author_name, decide_access, resolve_slack_mentions
from ..data_selection.selection import member_channel_ids, question_time_channels
from ..database.detector_scan import stored_verdict
from ..filters import injection

NOTIFY_WINDOW_HOURS = 24
FEED_NOTIFICATION_LIMIT = 30
NOTIFICATION_TEXT_MAX = 2000  # S6-K30: the mention shows its message, cut to this many characters (+ "…")

TASK_ASSIGNED = "task_assigned"
MENTIONED = "mentioned"

_MENTION = re.compile(r"<@([^>|\s]+)(?:\|[^>]*)?>")


@dataclass(frozen=True)
class NotificationRunResult:
    created: int
    skipped_suspicious: int


# --- fixed templates -------------------------------------------------------------------------------------------

def notification_label(
    kind: str, *, item_key: str | None = None, author: str | None = None, channel_name: str | None = None,
) -> str:
    if kind == TASK_ASSIGNED:
        return f"You have a new task: {item_key}"
    if kind == MENTIONED:
        return f"{author} mentioned you in #{channel_name}"
    raise ValueError("Unknown notification kind.")


def notification_question(
    kind: str, *, item_key: str | None = None, project_key: str | None = None, author: str | None = None,
    channel_name: str | None = None,
) -> str:
    if kind == TASK_ASSIGNED:
        return f"@{project_key} Summarize {item_key} and tell me what I need to do."
    if kind == MENTIONED:
        return f"#{channel_name} What did {author} write to me?"
    raise ValueError("Unknown notification kind.")


# --- helpers ---------------------------------------------------------------------------------------------------

def _utc(moment: datetime) -> datetime:
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def _moment(now: Callable[[], datetime] | datetime) -> datetime:
    return _utc(now() if callable(now) else now)


def _parse_time(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return _utc(datetime.fromisoformat(value))
    except ValueError:
        return None


def _channel_open(
    connection: sqlite3.Connection, channels: list[tuple[str, str, str]], channel_id: str, slack_user_id: str | None,
    members: dict[str, frozenset[str]],
) -> str | None:
    """The channel name when the Slack account may read the channel at question time, else None (fail-closed)."""
    if not slack_user_id:
        return None
    blocked = {str(v).strip() for v in settings.BLOCKED_CHANNELS}
    allowed = {str(v).strip() for v in settings.ALLOWED_CHANNELS}
    if channel_id in blocked or channel_id not in allowed:
        return None
    name = next((n for slack_id, n, _ in channels if slack_id == channel_id), None)
    if name is None:
        return None
    if slack_user_id not in members:
        members[slack_user_id] = member_channel_ids(connection, slack_user_id)
    decision = decide_access(f"#{name}", channels, members[slack_user_id], slack_linked=True)
    if decision.reason_code or decision.channel_ids != (channel_id,):
        return None
    return name


def _project_open(connection: sqlite3.Connection, project_key: str | None, project_id: str, jira_account_id: str | None) -> bool:
    if not project_key or not jira_account_id:
        return False
    decision = project_decision(connection, project_key, jira_account_id)
    return not decision.reason_code and decision.channel_ids == (project_id,)


class _Verdicts:
    """The detector's decision per stored text, asked once per run. None: no verdict (fail-closed)."""

    def __init__(self) -> None:
        self._cache: dict[tuple[str, int], bool | None] = {}

    def suspicious(self, table: str, row_id: int, text: str, stored: tuple) -> bool | None:
        key = (table, row_id)
        if key not in self._cache:
            self._cache[key] = self._decide(text, stored)
        return self._cache[key]

    @staticmethod
    def _decide(text: str, stored: tuple) -> bool | None:
        try:
            verdict = stored_verdict(*stored)
            if verdict is not None:
                return verdict.suspicious
            result = injection.detect(text)
            if result.score == injection.NO_SCORE and text.strip():
                return None  # the detector could not decide
            return bool(result.suspicious)
        except Exception:  # DetectorUnavailable or anything else: no verdict, tried again next run
            return None


# --- generation ------------------------------------------------------------------------------------------------

def generate_notifications(
    connection: sqlite3.Connection, now: Callable[[], datetime] | datetime,
) -> NotificationRunResult:
    """One run for every active person. Only INSERT OR IGNORE: a dismissed notification is never made again."""
    moment = _moment(now)
    cutoff = moment - timedelta(hours=NOTIFY_WINDOW_HOURS)
    created_at = moment.isoformat()
    people = connection.execute(
        "SELECT p.id, sl.source_account_id, jl.source_account_id FROM people p "
        "LEFT JOIN linked_accounts sl ON sl.person_id = p.id AND sl.source = 'slack' "
        "LEFT JOIN linked_accounts jl ON jl.person_id = p.id AND jl.source = 'jira' "
        "WHERE p.is_active = 1 ORDER BY p.id"
    ).fetchall()
    channels = question_time_channels(connection)
    members: dict[str, frozenset[str]] = {}
    verdicts = _Verdicts()
    created = 0
    suspicious_count = 0

    messages = []
    for row in connection.execute(
        "SELECT id, channel_id, ts, author_id, sent_at, clean_text, is_suspicious, detector_score, detector_rule_hit, "
        "detector_version FROM messages WHERE julianday(sent_at) >= julianday(?) ORDER BY id", (cutoff.isoformat(),),
    ).fetchall():
        sent = _parse_time(row[4])
        if sent is None or sent < cutoff or "<@" not in row[5]:
            continue
        messages.append((row, {m.group(1) for m in _MENTION.finditer(row[5])}))

    issues = connection.execute(
        "SELECT i.id, i.project_id, i.item_key, i.author_id, i.assignee_id, i.sent_at, i.clean_text, i.is_suspicious, "
        "i.detector_score, i.detector_rule_hit, i.detector_version, p.project_key FROM jira_items i "
        "JOIN jira_projects p ON p.jira_id = i.project_id "
        "WHERE i.kind = 'issue' AND i.assignee_id IS NOT NULL AND julianday(i.sent_at) >= julianday(?) ORDER BY i.id",
        (cutoff.isoformat(),),
    ).fetchall()

    def exists(person_id: int, kind: str, ref: str) -> bool:
        return connection.execute(
            "SELECT 1 FROM assistant_notifications WHERE person_id = ? AND kind = ? AND ref = ?", (person_id, kind, ref),
        ).fetchone() is not None

    def insert(person_id: int, kind: str, source: str, ref: str) -> int:
        with connection:
            return connection.execute(
                "INSERT OR IGNORE INTO assistant_notifications (person_id, kind, source, ref, created_at) "
                "VALUES (?, ?, ?, ?, ?)", (person_id, kind, source, ref, created_at),
            ).rowcount

    for person_id, slack_id, jira_id in people:
        if slack_id:
            for row, mentioned in messages:
                (row_id, channel_id, ts, author_id, _sent, text) = row[:6]
                if slack_id not in mentioned or author_id == slack_id:
                    continue
                if _channel_open(connection, channels, channel_id, slack_id, members) is None:
                    continue
                ref = f"{channel_id}:{ts}"
                if exists(person_id, MENTIONED, ref):
                    continue
                verdict = verdicts.suspicious("messages", row_id, text, row[6:10])
                if verdict is None:
                    continue
                if verdict:
                    suspicious_count += 1
                    continue
                created += insert(person_id, MENTIONED, "slack", ref)
        if jira_id:
            for row in issues:
                (row_id, project_id, item_key, author_id, assignee_id, _sent, text) = row[:7]
                if assignee_id != jira_id or author_id == jira_id:
                    continue
                if not _project_open(connection, row[11], project_id, jira_id):
                    continue
                if exists(person_id, TASK_ASSIGNED, item_key):
                    continue
                verdict = verdicts.suspicious("jira_items", row_id, text, row[7:11])
                if verdict is None:
                    continue
                if verdict:
                    suspicious_count += 1
                    continue
                created += insert(person_id, TASK_ASSIGNED, "jira", item_key)
    return NotificationRunResult(created=created, skipped_suspicious=suspicious_count)


# --- the feed --------------------------------------------------------------------------------------------------

def _message_text(connection: sqlite3.Connection, clean_text: str | None, channels: list) -> str | None:
    """The stored text (secrets already [REDACTED]) with Slack mentions as names, stripped and cut (S6-K30)."""
    if not isinstance(clean_text, str):
        return None
    user_names = {
        slack_id: author_name(real, display, slack_id)
        for slack_id, real, display in connection.execute("SELECT slack_id, real_name, display_name FROM slack_users")
    }
    channel_names = {slack_id: name for slack_id, name, _ in channels}
    text = resolve_slack_mentions(clean_text, user_names, channel_names).strip()
    if len(text) > NOTIFICATION_TEXT_MAX:
        text = text[:NOTIFICATION_TEXT_MAX] + "…"
    return text or None


def _display(
    connection: sqlite3.Connection, kind: str, ref: str, slack_id: str | None, jira_id: str | None,
    channels: list[tuple[str, str, str]], members: dict[str, frozenset[str]],
) -> tuple[str, str, str | None] | None:
    """(label, question, text) when the person may still read the place of the notification, else None."""
    if kind == TASK_ASSIGNED:
        for project_id, project_key in connection.execute(
            "SELECT i.project_id, p.project_key FROM jira_items i JOIN jira_projects p ON p.jira_id = i.project_id "
            "WHERE i.item_key = ? AND i.kind = 'issue' ORDER BY i.id", (ref,),
        ).fetchall():
            if _project_open(connection, project_key, project_id, jira_id):
                return (
                    notification_label(kind, item_key=ref),
                    notification_question(kind, item_key=ref, project_key=project_key),
                    None,
                )
        return None
    if kind == MENTIONED:
        channel_id, _, ts = ref.partition(":")
        row = connection.execute(
            "SELECT m.author_id, u.real_name, u.display_name, m.clean_text FROM messages m "
            "LEFT JOIN slack_users u ON u.slack_id = m.author_id WHERE m.channel_id = ? AND m.ts = ?", (channel_id, ts),
        ).fetchone()
        if row is None:
            return None
        name = _channel_open(connection, channels, channel_id, slack_id, members)
        if name is None:
            return None
        author = author_name(row[1], row[2], row[0])
        return (
            notification_label(kind, author=author, channel_name=name),
            notification_question(kind, author=author, channel_name=name),
            _message_text(connection, row[3], channels),
        )
    return None


def feed_for(connection: sqlite3.Connection, person_id: int, now: Callable[[], datetime] | datetime) -> dict:
    """The body of GET /api/assistant/feed: this person's notifications (access re-checked now) and suggestions."""
    moment = _moment(now)
    accounts = dict(connection.execute(
        "SELECT source, source_account_id FROM linked_accounts WHERE person_id = ? AND source IN ('slack', 'jira')",
        (person_id,),
    ).fetchall())
    channels = question_time_channels(connection)
    members: dict[str, frozenset[str]] = {}
    notifications = []
    for row_id, kind, source, ref, created_at in connection.execute(
        "SELECT id, kind, source, ref, created_at FROM assistant_notifications "
        "WHERE person_id = ? AND dismissed = 0 ORDER BY julianday(created_at) DESC, id DESC", (person_id,),
    ).fetchall():
        shown = _display(connection, kind, ref, accounts.get("slack"), accounts.get("jira"), channels, members)
        if shown is None:
            continue
        notifications.append({
            "id": row_id, "kind": kind, "source": source, "label": shown[0], "question": shown[1], "ref": ref,
            "created_at": created_at, "text": shown[2],
        })
        if len(notifications) >= FEED_NOTIFICATION_LIMIT:
            break
    suggestions = [
        action_api.list_item(row).model_dump()
        for row in action_store.list_assistant_feed(connection, person_id, moment, limit=action_api.ACTION_LIST_LIMIT)
    ]
    return {"notifications": notifications, "suggestions": suggestions}


def dismiss_notification(connection: sqlite3.Connection, person_id: int, notification_id: int) -> bool:
    """Sets dismissed = 1 for this person's own notification. False: unknown id or someone else's. Idempotent."""
    with connection:
        return connection.execute(
            "UPDATE assistant_notifications SET dismissed = 1 WHERE id = ? AND person_id = ?",
            (notification_id, person_id),
        ).rowcount == 1
