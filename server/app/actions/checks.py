"""Checks of an action (S6-15; API contract v7 C3a, C5 step 4): when a command is read and again at approval.

Every decision reuses the question-time rule, never a second one:
- a Jira project: `data_selection.jira.decide_project_access` (allowed by id, not blocked, the account may browse);
- a Slack channel (S6-17, F1): `data_selection.rules.decide_access` (allowed by id, not blocked, member).
Everything is read from the database and the settings at call time, so a change between the proposal and the approval
(a blocked project, a removed link, a person who left the project) stops the action. Blocked always wins.
No function here logs or returns a text other than the card values.
"""
import re
import sqlite3
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from ..accounts.rules import SignedInPerson
from ..data_selection.jira import browsable_project_ids, decide_project_access, question_time_projects
from ..data_selection.rules import AccessDecision, decide_access
from ..data_selection.selection import member_channel_ids, question_time_channels
from ..database.rules import ALLOWED
from ..filters.api import mask_secrets
from . import registry
from .commands import Command

TITLE_MAX = 200  # jira_task title (C3)
MESSAGE_MAX = 1000  # slack message (C3, F1)

CARD_TITLES = {
    "jira_task": "Add this task to Jira?",
    "slack_dm": "Send this Slack message?",
    "github_pr": "Open this pull request?",
    "slack_post": "Post this to Slack?",
    "jira_transition": "Change this Jira task?",
    "jira_comment": "Add this comment in Jira?",
}

ASSISTANT_JIRA_TASK_TITLE = "Create a Jira task for this bug and assign it to you?"  # S6-05b


def card_title(kind: str, origin: str) -> str:
    """The card title: an assistant-made jira_task asks differently from a command-made one."""
    if kind == "jira_task" and origin == "assistant":
        return ASSISTANT_JIRA_TASK_TITLE
    return CARD_TITLES[kind]


# Reason codes (C9; F1 for slack_post). The access codes of v6 (NOT_PROJECT_MEMBER, CHANNEL_NOT_ALLOWED,
# NOT_CHANNEL_MEMBER) come from the shared decision functions unchanged.
UNKNOWN_PERSON = "UNKNOWN_PERSON"
ASSIGNEE_NOT_LINKED = "ASSIGNEE_NOT_LINKED"
ASSIGNEE_NO_ACCESS = "ASSIGNEE_NO_ACCESS"
RECIPIENT_NOT_LINKED = "RECIPIENT_NOT_LINKED"
SECRET_IN_ACTION = "SECRET_IN_ACTION"
NO_TITLE = "NO_TITLE"
PROJECT_NOT_ALLOWED = "PROJECT_NOT_ALLOWED"
NO_JIRA_ACCOUNT = "NO_JIRA_ACCOUNT"
NO_SLACK_ACCOUNT = "NO_SLACK_ACCOUNT"
CHANNEL_NOT_ALLOWED = "CHANNEL_NOT_ALLOWED"
NOT_CHANNEL_MEMBER = "NOT_CHANNEL_MEMBER"
UNKNOWN_TRANSITION = "UNKNOWN_TRANSITION"  # S6-10
ISSUE_NOT_FOUND = "ISSUE_NOT_FOUND"  # S6-10
TARGET_ERROR = "TARGET_ERROR"  # S6-10: only as a card warning (Jira could not be asked)
_ISSUE_KEY = re.compile(r"[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}")


@dataclass(frozen=True)
class LinkedPerson:
    """An active person with their linked accounts (None: not linked)."""

    id: int
    username: str
    slack_user_id: str | None
    jira_account_id: str | None


@dataclass
class Proposal:
    """What a command would do. `no_access`: the asker may not do it at all (the v6 no_access answer, no card).

    Otherwise the card: `warnings` empty means it can be approved and `payload` is stored as it is.
    `secret_counts`: kind -> count of the secrets masked in the title / text (never a value).
    """

    kind: str
    no_access: str | None = None
    fields: list[tuple[str, str]] = field(default_factory=list, repr=False)
    payload: dict[str, object] = field(default_factory=dict, repr=False)
    warnings: list[str] = field(default_factory=list)
    secret_counts: dict[str, int] = field(default_factory=dict)
    channel_id: str | None = None  # the Slack channel of the audit rows (slack_post), never decides access


_PERSON_SQL = (
    "SELECT p.id, p.username, s.source_account_id, j.source_account_id FROM people p "
    "LEFT JOIN linked_accounts s ON s.person_id = p.id AND s.source = 'slack' "
    "LEFT JOIN linked_accounts j ON j.person_id = p.id AND j.source = 'jira' "
    "WHERE p.is_active = 1 AND "
)


def active_person(conn: sqlite3.Connection, *, username: str | None = None, person_id: int | None = None):
    """The active person with this user name or id and their links, or None (unknown or inactive)."""
    if username is not None:
        row = conn.execute(_PERSON_SQL + "p.username = ?", (username,)).fetchone()
    elif type(person_id) is int:
        row = conn.execute(_PERSON_SQL + "p.id = ?", (person_id,)).fetchone()
    else:
        return None
    return LinkedPerson(*row) if row else None


def project_decision(conn: sqlite3.Connection, key: str, jira_account_id: str | None) -> AccessDecision:
    """May this Jira account ask about the project `key`: the same function as an "@KEY" question."""
    browsable = browsable_project_ids(conn, jira_account_id) if jira_account_id else frozenset()
    return decide_project_access([key], question_time_projects(conn), browsable, jira_account_id)


def _project_key_of(conn: sqlite3.Connection, project_id: object) -> str | None:
    if not isinstance(project_id, str):
        return None
    row = conn.execute("SELECT project_key FROM jira_projects WHERE jira_id = ?", (project_id,)).fetchone()
    return row[0] if row else None


def text_warnings(text: str, limit: int) -> tuple[str, list[str], dict[str, int]]:
    """(masked text, warnings, secret counts). A secret is never kept: the text that goes on is the masked one."""
    masked = mask_secrets(text)
    clean = masked.text.strip()
    warnings = []
    if masked.counts:
        warnings.append(SECRET_IN_ACTION)
    if not clean or len(clean) > limit:
        warnings.append(NO_TITLE)
    return clean, warnings, dict(masked.counts)


def slack_message(asker_username: str, text: str) -> str:
    """The exact text that is sent (C3, F1)."""
    return f"Message from {asker_username} via Agent Stack: {text}"


# --- jira_task ---------------------------------------------------------------------------------------------------

def propose_jira_task(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    decision = project_decision(conn, command.project_key or "", asker.jira_account_id)
    if decision.reason_code or len(decision.channel_ids) != 1:
        return Proposal(kind="jira_task", no_access=decision.reason_code or PROJECT_NOT_ALLOWED)
    project_id = decision.channel_ids[0]
    key = command.project_key or ""
    warnings: list[str] = []
    assignee = active_person(conn, username=command.handle)
    if assignee is None:
        warnings.append(UNKNOWN_PERSON)
    elif not assignee.jira_account_id:
        warnings.append(ASSIGNEE_NOT_LINKED)
    elif project_decision(conn, key, assignee.jira_account_id).channel_ids != (project_id,):
        warnings.append(ASSIGNEE_NO_ACCESS)
    # A Jira summary is one line: runs of spaces and line breaks become one space (the card shows the result).
    title, text_problems, counts = text_warnings(re.sub(r"\s+", " ", command.text), TITLE_MAX)
    warnings += text_problems
    payload: dict[str, object] = {
        "project_id": project_id, "project_key": key, "title": title,
        "assignee_id": assignee.id if assignee else None,
        "assignee_username": command.handle,
        "assignee_account_id": assignee.jira_account_id if assignee else None,
    }
    return Proposal(
        kind="jira_task", fields=card_fields("jira_task", payload), payload=payload, warnings=warnings,
        secret_counts=counts,
    )


def recheck_jira_task(conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    """Every C3a check of jira_task again (C5 step 4). By project id: the key in the table now is used for the rule."""
    if not approver.jira_account_id:
        return NO_JIRA_ACCOUNT
    project_id = payload.get("project_id")
    key = _project_key_of(conn, project_id)
    if key is None:
        return PROJECT_NOT_ALLOWED
    decision = project_decision(conn, key, approver.jira_account_id)
    if decision.reason_code:
        return decision.reason_code
    if decision.channel_ids != (project_id,):
        return PROJECT_NOT_ALLOWED
    assignee = active_person(conn, person_id=payload.get("assignee_id"))
    if assignee is None:
        return UNKNOWN_PERSON
    if not assignee.jira_account_id or assignee.jira_account_id != payload.get("assignee_account_id"):
        return ASSIGNEE_NOT_LINKED
    if project_decision(conn, key, assignee.jira_account_id).channel_ids != (project_id,):
        return ASSIGNEE_NO_ACCESS
    return _recheck_text(payload.get("title"), TITLE_MAX) or _recheck_optional_text(payload.get("description"))


# --- slack_dm ----------------------------------------------------------------------------------------------------

def propose_slack_dm(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    if not asker.slack_user_id:
        return Proposal(kind="slack_dm", no_access=NO_SLACK_ACCOUNT)
    warnings: list[str] = []
    recipient = active_person(conn, username=command.handle)
    if recipient is None:
        warnings.append(UNKNOWN_PERSON)
    elif not recipient.slack_user_id:
        warnings.append(RECIPIENT_NOT_LINKED)
    text, text_problems, counts = text_warnings(command.text, MESSAGE_MAX)
    warnings += text_problems
    payload: dict[str, object] = {
        "recipient_id": recipient.id if recipient else None,
        "recipient_username": command.handle,
        "recipient_slack_id": recipient.slack_user_id if recipient else None,
        "text": slack_message(asker.username, text),
    }
    return Proposal(
        kind="slack_dm", fields=card_fields("slack_dm", payload), payload=payload, warnings=warnings,
        secret_counts=counts,
    )


def recheck_slack_dm(conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    """Every C3a check of slack_dm again: the asker's and the recipient's Slack links, the recipient active, no secret."""
    if not approver.slack_user_id:
        return NO_SLACK_ACCOUNT
    recipient = active_person(conn, person_id=payload.get("recipient_id"))
    if recipient is None:
        return UNKNOWN_PERSON
    if not recipient.slack_user_id or recipient.slack_user_id != payload.get("recipient_slack_id"):
        return RECIPIENT_NOT_LINKED
    return _recheck_text(payload.get("text"), None)


# --- slack_post (S6-17, F1) ----------------------------------------------------------------------------------------

def propose_slack_post(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    """The asker must be able to ask about "#name" (the same decide_access as a "#channel" question)."""
    if not asker.slack_user_id:
        return Proposal(kind="slack_post", no_access=NO_SLACK_ACCOUNT)
    channels = question_time_channels(conn)
    decision = decide_access(
        f"#{command.channel}", channels, member_channel_ids(conn, asker.slack_user_id), slack_linked=True,
    )
    if decision.reason_code or len(decision.channel_ids) != 1:
        return Proposal(kind="slack_post", no_access=decision.reason_code or CHANNEL_NOT_ALLOWED)
    channel_id = decision.channel_ids[0]
    name = next(name for slack_id, name, _ in channels if slack_id == channel_id)
    text, warnings, counts = text_warnings(command.text, MESSAGE_MAX)
    payload: dict[str, object] = {
        "channel_id": channel_id, "channel_name": name, "text": slack_message(asker.username, text),
    }
    return Proposal(
        kind="slack_post", fields=card_fields("slack_post", payload), payload=payload, warnings=warnings,
        secret_counts=counts, channel_id=channel_id,
    )


def recheck_slack_post(conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    """F1 again, by channel **id** (a channel with the same name and another id changes nothing): allowed in the table
    and by the settings now (blocked wins), the approver's Slack account a member, no secret."""
    if not approver.slack_user_id:
        return NO_SLACK_ACCOUNT
    channel_id = payload.get("channel_id")
    statuses = {slack_id: status for slack_id, _, status in question_time_channels(conn)}
    if not isinstance(channel_id, str) or statuses.get(channel_id) != ALLOWED:
        return CHANNEL_NOT_ALLOWED
    if channel_id not in member_channel_ids(conn, approver.slack_user_id):
        return NOT_CHANNEL_MEMBER
    return _recheck_text(payload.get("text"), None)


# --- jira_transition, jira_comment (S6-10, F3) -----------------------------------------------------------------------

def issue_decision(
    conn: sqlite3.Connection, issue_key: str, jira_account_id: str | None,
) -> tuple[str | None, str | None]:
    """(project id, reason) for an issue key: may this Jira account act on the issue (C3a, F3)?

    The project is decided by the very function of an "@KEY" question (blocked always wins). The issue must be a synced
    row of that project (a restricted or security-level issue is never stored, so it is "not found" here).
    A reason means refusal: the caller gives the plain no_access answer and never asks Jira.
    """
    if not jira_account_id:
        return None, NO_JIRA_ACCOUNT
    project_key = issue_key.rpartition("-")[0]
    decision = project_decision(conn, project_key, jira_account_id)
    if decision.reason_code:
        return None, decision.reason_code
    if len(decision.channel_ids) != 1:
        return None, PROJECT_NOT_ALLOWED
    project_id = decision.channel_ids[0]
    row = conn.execute(
        "SELECT 1 FROM jira_items WHERE project_id = ? AND item_key = ? AND kind = 'issue'", (project_id, issue_key),
    ).fetchone()
    if row is None:
        return project_id, ISSUE_NOT_FOUND
    return project_id, None


def comment_text(username: str, text: str) -> str:
    """The exact comment text that is added (F3)."""
    return f"Comment from {username} via Agent Stack: {text}"


def propose_jira_transition(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    key = command.issue_key or ""
    project_id, reason = issue_decision(conn, key, asker.jira_account_id)
    if reason or project_id is None:
        return Proposal(kind="jira_transition", no_access=reason or PROJECT_NOT_ALLOWED)
    typed = (command.transition or "").strip()
    row = conn.execute(
        "SELECT status FROM jira_items WHERE project_id = ? AND item_key = ? AND kind = 'issue'", (project_id, key),
    ).fetchone()
    from_status = row[0] if row and isinstance(row[0], str) and row[0] else None
    executor = registry.executor_for("jira_transition")
    try:
        if executor is None:
            raise registry.TargetError("no_executor")
        transitions = executor.transitions(key)
    except Exception:  # Jira is not configured or failed: the card cannot be approved (the cause is not shown)
        return Proposal(
            kind="jira_transition", fields=[("Task", key), ("From", from_status or "Unknown"), ("To", typed)],
            warnings=[TARGET_ERROR],
        )
    match = next((t for t in transitions if t.name.strip().casefold() == typed.casefold()), None)
    if match is None:
        return Proposal(
            kind="jira_transition", fields=[("Task", key), ("From", from_status or "Unknown"), ("To", typed)],
            warnings=[UNKNOWN_TRANSITION],
        )
    payload: dict[str, object] = {
        "project_id": project_id, "project_key": key.rpartition("-")[0], "issue_key": key,
        "transition_name": match.name, "to_status": match.to_name, "from_status": from_status,
    }
    return Proposal(kind="jira_transition", fields=card_fields("jira_transition", payload), payload=payload)


def _recheck_issue(conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    """F3 again, by project **id**: the key in jira_projects now must still decide to that id, the issue row is there."""
    if not approver.jira_account_id:
        return NO_JIRA_ACCOUNT
    project_id, issue_key = payload.get("project_id"), payload.get("issue_key")
    if not isinstance(project_id, str) or not isinstance(issue_key, str) or not _ISSUE_KEY.fullmatch(issue_key):
        return ISSUE_NOT_FOUND
    key = _project_key_of(conn, project_id)
    if key is None:
        return PROJECT_NOT_ALLOWED
    decision = project_decision(conn, key, approver.jira_account_id)
    if decision.reason_code:
        return decision.reason_code
    if decision.channel_ids != (project_id,):
        return PROJECT_NOT_ALLOWED
    if issue_key.rpartition("-")[0] != key:
        return ISSUE_NOT_FOUND
    row = conn.execute(
        "SELECT 1 FROM jira_items WHERE project_id = ? AND item_key = ? AND kind = 'issue'", (project_id, issue_key),
    ).fetchone()
    return None if row else ISSUE_NOT_FOUND


def recheck_jira_transition(
    conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson,
) -> str | None:
    reason = _recheck_issue(conn, payload, approver)
    if reason:
        return reason
    name = payload.get("transition_name")
    return None if isinstance(name, str) and name.strip() else UNKNOWN_TRANSITION


def propose_jira_comment(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    key = command.issue_key or ""
    project_id, reason = issue_decision(conn, key, asker.jira_account_id)
    if reason or project_id is None:
        return Proposal(kind="jira_comment", no_access=reason or PROJECT_NOT_ALLOWED)
    text, warnings, counts = text_warnings(command.text, MESSAGE_MAX)
    payload: dict[str, object] = {
        "project_id": project_id, "project_key": key.rpartition("-")[0], "issue_key": key, "text": text,
        "username": asker.username,  # only for the card text when a stored action is listed; the executor reads people
    }
    return Proposal(
        kind="jira_comment", fields=card_fields("jira_comment", payload), payload=payload,
        warnings=warnings, secret_counts=counts,
    )


def recheck_jira_comment(conn: sqlite3.Connection, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    return _recheck_issue(conn, payload, approver) or _recheck_text(payload.get("text"), MESSAGE_MAX)


# --- shared --------------------------------------------------------------------------------------------------------

def _recheck_text(text: object, limit: int | None) -> str | None:
    if not isinstance(text, str) or not text.strip() or (limit is not None and len(text) > limit):
        return NO_TITLE
    if mask_secrets(text).counts:
        return SECRET_IN_ACTION
    return None


def _recheck_optional_text(text: object) -> str | None:
    if text is None:
        return None
    if not isinstance(text, str):
        return NO_TITLE
    return SECRET_IN_ACTION if mask_secrets(text).counts else None


PROPOSERS: dict[str, Callable[[sqlite3.Connection, SignedInPerson, Command], Proposal]] = {
    "jira_task": propose_jira_task,
    "slack_dm": propose_slack_dm,
    "slack_post": propose_slack_post,
    "jira_transition": propose_jira_transition,
    "jira_comment": propose_jira_comment,
}

RECHECKS: dict[str, Callable[[sqlite3.Connection, Mapping[str, object], SignedInPerson], str | None]] = {
    "jira_task": recheck_jira_task,
    "slack_dm": recheck_slack_dm,
    "slack_post": recheck_slack_post,
    "jira_transition": recheck_jira_transition,
    "jira_comment": recheck_jira_comment,
}


def propose(conn: sqlite3.Connection, asker: SignedInPerson, command: Command) -> Proposal:
    return PROPOSERS[command.kind](conn, asker, command)


def recheck(conn: sqlite3.Connection, kind: str, payload: Mapping[str, object], approver: SignedInPerson) -> str | None:
    """The built-in recheck of a kind (None for a kind whose executor checks everything itself, e.g. github_pr)."""
    check = RECHECKS.get(kind)
    return check(conn, payload, approver) if check else None


def card_fields(kind: str, payload: Mapping[str, object]) -> list[tuple[str, str]]:
    """The (label, value) rows of a card, from the payload: exactly what will be done. Empty for a cleared payload."""
    def text(name: str) -> str:
        value = payload.get(name)
        return value if isinstance(value, str) else ""

    if not payload:
        return []
    if kind == "jira_task":
        rows = [("Project", text("project_key")), ("Assignee", text("assignee_username")), ("Title", text("title"))]
        if text("description"):
            rows.append(("Description", text("description")))
        return rows
    if kind == "slack_dm":
        return [("To", text("recipient_username")), ("Message", text("text"))]
    if kind == "slack_post":
        return [("Channel", f"#{text('channel_name')}"), ("Message", text("text"))]
    if kind == "jira_transition":
        return [("Task", text("issue_key")), ("From", text("from_status") or "Unknown"), ("To", text("transition_name"))]
    if kind == "jira_comment":
        return [("Task", text("issue_key")), ("Comment", comment_text(text("username"), text("text")))]
    # github_pr and later kinds: the creator writes the card rows into the payload (Nuri's cards).
    rows = payload.get("fields")
    if isinstance(rows, list):
        return [
            (str(row.get("label", "")), str(row.get("value", ""))) for row in rows if isinstance(row, Mapping)
        ]
    return []
