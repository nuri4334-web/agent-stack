"""Assistant follow-up proposals (S6-05b): a Jira task for a bug report, a Slack message after a pull request.

Two proposals, both by server rules, with no AI call at all:
- a `jira_task` for the person the code fix suggestion went to, when a Slack bug report has no similar task in the
  configured project (ASSISTANT_JIRA_PROJECT) yet. The title is the first sentence of the report (at most
  JIRA_TITLE_MAX characters); a masked part in it means no proposal.
- a `slack_dm` for the author of the bug report when the approved `github_pr` is done: "PR #<n> for the <repo> fix
  is open." from a fixed template.
Both are ordinary actions (`origin = 'assistant'`): nothing is written anywhere until the person approves, and the
approval runs the same recheck as every action (C5). They count toward ASSISTANT_DAILY_SUGGESTIONS. A report whose
stored detector score is at least ASSISTANT_GRAY_MIN (or that is suspicious or has no verdict of the current
detector version) starts no chain.
Nothing here logs or audits a text.
"""
import re
import sqlite3
from datetime import datetime, timedelta, timezone

from .. import settings
from ..actions import checks
from ..actions import store as action_store
from ..database.detector_scan import stored_verdict
from . import risk

JIRA_TITLE_MAX = 80
SIMILAR_TASK_DAYS = 7
SIMILAR_RATIO = 0.6  # share of the title's words that another task of the project already holds
TRIGGER_REF = re.compile(r"slack:([A-Z0-9]{1,40}):([0-9]{1,12}\.[0-9]{1,12})")
PR_REF = re.compile(r"PR #[0-9]{1,9}")

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
_WORD = re.compile(r"[^\W_]{3,}")
_STOP = frozenset({"the", "and", "with", "when", "for", "this", "that", "from", "are", "was", "has", "have", "not"})


def _utc(moment: datetime) -> datetime:
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def detector_clear(is_suspicious: object, score: object, rule_hit: object, version: object) -> bool:
    """S6-K25: a stored verdict of the current detector version (stored_verdict), not suspicious, and clearly below the
    grey zone. Anything else: no chain."""
    verdict = stored_verdict(is_suspicious, score, rule_hit, version)
    return (
        verdict is not None and not verdict.suspicious and isinstance(verdict.score, (int, float))
        and not isinstance(verdict.score, bool) and verdict.score < settings.ASSISTANT_GRAY_MIN
    )


def _daily_count(connection: sqlite3.Connection, person_id: int, now: datetime) -> int:
    return connection.execute(
        "SELECT count(*) FROM actions WHERE approver_id = ? AND origin = 'assistant' AND date(created_at) = ?",
        (person_id, _utc(now).date().isoformat()),
    ).fetchone()[0]


def _ttl_minutes() -> int:
    return max(1, min(settings.ASSISTANT_SUGGESTION_TTL_HOURS * 60, action_store.TTL_MAX_MINUTES))


# --- the Jira task ---------------------------------------------------------------------------------------------

def task_title(text: str) -> str | None:
    """The first sentence of the (already masked) report, at most JIRA_TITLE_MAX characters; None when there is no
    usable one or it holds a masked part ([REDACTED], PERSON_1 ...), a secret or raw Slack markup."""
    if not isinstance(text, str):
        return None
    first = next((part for part in _SENTENCE_END.split(text.strip()) if part.strip()), "")
    sentence = re.sub(r"\s+", " ", first).strip().rstrip(".!?").strip()
    if len(sentence) > JIRA_TITLE_MAX:
        sentence = sentence[:JIRA_TITLE_MAX]
        sentence = sentence.rsplit(" ", 1)[0] if " " in sentence else sentence
    if not sentence or "<" in sentence or ">" in sentence or risk.has_placeholder(sentence):
        return None
    if checks.mask_secrets(sentence).counts:
        return None
    return sentence


def _words(text: str) -> set[str]:
    return {w for w in _WORD.findall(text.casefold()) if w not in _STOP}


def similar_task_exists(connection: sqlite3.Connection, project_id: str, title: str, now: datetime) -> bool:
    """An issue of the project from the last SIMILAR_TASK_DAYS days that holds most of the title's words."""
    wanted = _words(title)
    if not wanted:
        return True  # nothing to compare: the safe side is no proposal
    cutoff = (_utc(now) - timedelta(days=SIMILAR_TASK_DAYS)).isoformat()
    for (text,) in connection.execute(
        "SELECT clean_text FROM jira_items WHERE project_id = ? AND kind = 'issue' AND julianday(sent_at) >= julianday(?)",
        (project_id, cutoff),
    ):
        if len(wanted & _words(text)) / len(wanted) >= SIMILAR_RATIO:
            return True
    return False


def suggest_jira_task(
    connection: sqlite3.Connection, *, trigger_ref: str, report_text: str, person_id: int, now: datetime,
) -> bool:
    """One `jira_task` suggestion for `person_id` (assignee and approver) for a Slack bug report. True when made."""
    project_id = settings.ASSISTANT_JIRA_PROJECT
    if not project_id or not trigger_ref.startswith("slack:"):
        return False
    seen_ref = f"task:{trigger_ref}"
    if connection.execute(
        "SELECT 1 FROM assistant_seen WHERE ref = ? AND person_id = ?", (seen_ref, person_id),
    ).fetchone():
        return False
    person = checks.active_person(connection, person_id=person_id)
    if person is None or not person.jira_account_id:
        return False
    key = checks._project_key_of(connection, project_id)
    if key is None:
        return False
    decision = checks.project_decision(connection, key, person.jira_account_id)  # allowed by id, blocked wins
    if decision.reason_code or decision.channel_ids != (project_id,):
        return False
    title = task_title(report_text)
    if title is None or similar_task_exists(connection, project_id, title, now):
        return False
    if _daily_count(connection, person_id, now) >= settings.ASSISTANT_DAILY_SUGGESTIONS:
        return False
    payload: dict[str, object] = {
        "project_id": project_id, "project_key": key, "title": title, "assignee_id": person.id,
        "assignee_username": person.username, "assignee_account_id": person.jira_account_id,
    }
    with connection:
        connection.execute(
            "INSERT INTO assistant_seen (ref, person_id, created_at) VALUES (?, ?, ?) ON CONFLICT (ref, person_id) DO NOTHING",
            (seen_ref, person_id, _utc(now).isoformat()),
        )
    action_store.create_action(
        connection, "jira_task", "assistant", approver_id=person_id, payload=payload, ttl_minutes=_ttl_minutes(),
    )
    return True


# --- the Slack message -----------------------------------------------------------------------------------------

def suggest_slack_dm_after_pr(
    connection: sqlite3.Connection, action: action_store.ActionRow, result_ref: str, now: datetime,
) -> bool:
    """When an assistant `github_pr` is done: a `slack_dm` suggestion to the author of the bug report (for the person
    who approved the PR). `action` is the row as claimed (its payload is still there); True when made."""
    if action.kind != "github_pr" or action.origin != "assistant" or not PR_REF.fullmatch(result_ref or ""):
        return False
    payload = action.payload
    match = TRIGGER_REF.fullmatch(str(payload.get("trigger", "")))
    repo_name = payload.get("repo_name")
    if match is None or not isinstance(repo_name, str) or not repo_name:
        return False
    row = connection.execute(
        "SELECT author_id, is_suspicious, detector_score, detector_rule_hit, detector_version FROM messages "
        "WHERE channel_id = ? AND ts = ?", match.groups(),
    ).fetchone()
    if row is None or not detector_clear(*row[1:]):
        return False
    approver = checks.active_person(connection, person_id=action.approver_id)
    if approver is None or not approver.slack_user_id:
        return False
    recipient_id = connection.execute(
        "SELECT person_id FROM linked_accounts WHERE source = 'slack' AND source_account_id = ?", (row[0],),
    ).fetchone()
    recipient = checks.active_person(connection, person_id=recipient_id[0]) if recipient_id else None
    if recipient is None or not recipient.slack_user_id or recipient.id == approver.id:
        return False
    text, warnings, _counts = checks.text_warnings(f"{result_ref} for the {repo_name} fix is open.", checks.MESSAGE_MAX)
    if warnings or risk.has_placeholder(text):
        return False
    if _daily_count(connection, approver.id, now) >= settings.ASSISTANT_DAILY_SUGGESTIONS:
        return False
    body: dict[str, object] = {
        "recipient_id": recipient.id, "recipient_username": recipient.username,
        "recipient_slack_id": recipient.slack_user_id, "text": checks.slack_message(approver.username, text),
    }
    action_store.create_action(
        connection, "slack_dm", "assistant", approver_id=approver.id, payload=body, ttl_minutes=_ttl_minutes(),
    )
    return True
