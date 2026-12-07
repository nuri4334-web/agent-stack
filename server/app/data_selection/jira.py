"""Jira side of data selection (S5-09): "@KEY" targets, the access rule, item selection and the project list.

Access is decided only by the project **id**: the key written in the question is looked up in `jira_projects`, and the
row must be "allowed" in the table AND by the settings at question time (BLOCKED_JIRA_PROJECTS always wins). Then the
person's linked Jira account must be able to browse the project (`jira_project_access`, from the last sync).
Rule order (API contract D, the same as Slack): no linked account -> project rule -> access.
The role plays no part. The project list for the screen uses the very same decision (no second rule).
"""
import json
import re
import sqlite3
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field

from .. import settings
from ..audit.rules import kind_counts
from ..database.detector_scan import StoredVerdict, stored_verdict
from ..filters.types import SECRET_KINDS
from ..jira_connector.rules import ALLOWED, BLOCKED, blocked_list_error, project_status
from ..schemas import SourceMessage
from .rules import AccessDecision

# "@KEY" in UPPER CASE only (decision K3c): "@" + a capital letter + 1-9 capital letters or digits (@DEV, @OPS2).
# Not a target: "@" right after a letter or digit (an e-mail address, a@b.com) or after "<" (a Slack mention <@U123>),
# a key that goes on past 10 characters, and any other case ("@Ali", "@dev"): that is plain text.
_JIRA_TARGET = re.compile(r"(?<![^\W_])(?<!<)@([A-Z][A-Z0-9]{1,9})(?![A-Z0-9])")

# (jira_id, key, name, question-time status)
ProjectRow = tuple[str, str, str, str]


@dataclass
class JiraSelection:
    """The selected Jira items, oldest first, and the secrets masked when they were synced (S5-01, decision P1).

    secret_counts: item id ("jira:<project_id>:<item_key>") -> kind -> count; only items with a count.
    Never a value. no_jira_data: the database has no Jira project at all (data selection answers NO_JIRA_DATA,
    the same way as NO_SLACK_DATA).
    """

    items: list[SourceMessage] = field(default_factory=list)
    secret_counts: dict[str, dict[str, int]] = field(default_factory=dict)
    no_jira_data: bool = False
    # S6-11: the detector verdict of sync time, per item, only when it is of the current detector version.
    stored_verdicts: dict[str, StoredVerdict] = field(default_factory=dict)


def jira_targets_in_question(question: str) -> list[str]:
    """Project keys written as "@KEY" in the question (first-seen order, no repeats).

    Only the upper case form counts (decision K3c); the key is returned as written.
    """
    keys: list[str] = []
    for match in _JIRA_TARGET.finditer(question):
        key = match.group(1)
        if key not in keys:
            keys.append(key)
    return keys


def item_source_id(project_id: str, item_key: str) -> str:
    """The stable id of a Jira item in the answer (API contract C5)."""
    return f"jira:{project_id}:{item_key}"


def question_time_projects(
    connection: sqlite3.Connection,
    *,
    allowed_projects: Iterable[str] | None = None,
    blocked_projects: Iterable[str] | None = None,
) -> list[ProjectRow]:
    """(jira_id, key, name, status) rows. The status is "allowed" only if the table AND the current settings say so.

    The lists are read at call time (None -> the settings), so a project blocked in .env is refused before any sync.
    A BLOCKED_JIRA_PROJECTS value that is not a project id stops sync and seed; here it makes every project "blocked"
    (fail-closed: we cannot tell which project the admin meant to block).
    """
    allowed = list(settings.ALLOWED_JIRA_PROJECTS if allowed_projects is None else allowed_projects)
    blocked = list(settings.BLOCKED_JIRA_PROJECTS if blocked_projects is None else blocked_projects)
    broken_block_list = blocked_list_error(blocked) is not None
    rows: list[ProjectRow] = []
    for jira_id, key, name, status in connection.execute(
        "SELECT jira_id, project_key, name, status FROM jira_projects ORDER BY jira_id"
    ).fetchall():
        if broken_block_list:
            status = BLOCKED
        elif status == ALLOWED:
            status = project_status(jira_id, allowed, blocked)
        rows.append((jira_id, key, name, status))
    return rows


def browsable_project_ids(connection: sqlite3.Connection, jira_account_id: str) -> frozenset[str]:
    """The projects the Jira account may browse, as of the last sync. An inactive Jira user browses nothing."""
    return frozenset(project_id for (project_id,) in connection.execute(
        "SELECT a.project_id FROM jira_project_access a "
        "JOIN jira_users u ON u.account_id = a.account_id "
        "WHERE a.account_id = ? AND u.is_active = 1",
        (jira_account_id,),
    ))


def decide_project_access(
    keys: Sequence[str],
    projects: Sequence[ProjectRow],
    browsable: Collection[str],
    jira_account_id: str | None,
) -> AccessDecision:
    """The pure access rule (no database). `channel_ids` carries Jira project ids (AccessDecision is the Slack class).

    No key: passes with no project. No linked account: NO_JIRA_ACCOUNT. An empty project table passes with no project,
    so "no Jira data" stays the decision of data selection (like Slack). Every key must be exactly one "allowed" row
    (else PROJECT_NOT_ALLOWED), then every project must be browsable (else NOT_PROJECT_MEMBER).
    """
    if not keys:
        return AccessDecision()
    if not jira_account_id:
        return AccessDecision("NO_JIRA_ACCOUNT")
    if not projects:
        return AccessDecision()
    by_key: dict[str, list[tuple[str, str]]] = {}
    for jira_id, key, _, status in projects:
        by_key.setdefault(key, []).append((jira_id, status))
    project_ids = []
    for key in keys:
        rows = by_key.get(key, [])
        # Unknown key, a key with more than one row (stale data) or a project that is not allowed now: refused.
        if len(rows) != 1 or rows[0][1] != ALLOWED:
            return AccessDecision("PROJECT_NOT_ALLOWED")
        project_ids.append(rows[0][0])
    for project_id in project_ids:
        if project_id not in browsable:
            return AccessDecision("NOT_PROJECT_MEMBER")
    return AccessDecision(channel_ids=tuple(project_ids))


def decide_jira_access(
    connection: sqlite3.Connection, question: str, jira_account_id: str | None,
) -> AccessDecision:
    """Which Jira projects the person may read for this question; read from the database on every question.

    No "@KEY": passes with no project. Otherwise, in order: no linked Jira account -> NO_JIRA_ACCOUNT; a key that is
    unknown, ambiguous, not "allowed" or on BLOCKED_JIRA_PROJECTS now -> PROJECT_NOT_ALLOWED; the account may not
    browse the project -> NOT_PROJECT_MEMBER. The first refused key refuses the whole question.
    """
    keys = jira_targets_in_question(question)
    if not keys or not jira_account_id:
        return decide_project_access(keys, [], frozenset(), jira_account_id)
    return decide_project_access(
        keys, question_time_projects(connection), browsable_project_ids(connection, jira_account_id), jira_account_id,
    )


def _item_counts(raw: str) -> dict[str, int]:
    """The secret_counts of an item row. A wrong value is a ValueError: it must stop the question, never count as 0."""
    return kind_counts(json.loads(raw), SECRET_KINDS)


def select_jira_items(
    connection: sqlite3.Connection, question: str, readable_project_ids: Collection[str], limit: int,
) -> JiraSelection:
    """The newest `limit` Jira items of the projects the question names and the decision allows (oldest first).

    Defense in depth: a project is read only if the question names it, it is in the decision, and it is "allowed" in
    the table and by the current settings. Without "@KEY" nothing is read. No Jira project at all -> `no_jira_data`.
    """
    keys = jira_targets_in_question(question)
    if not keys:
        return JiraSelection()
    projects = question_time_projects(connection)
    if not projects:
        return JiraSelection(no_jira_data=True)
    readable = set(readable_project_ids)
    targets = [
        jira_id for jira_id, key, _, status in projects if key in keys and status == ALLOWED and jira_id in readable
    ]
    if not targets or limit <= 0:
        return JiraSelection()
    placeholders = ", ".join("?" * len(targets))
    rows = connection.execute(
        "SELECT i.project_id, i.item_key, i.sent_at, i.clean_text, i.secret_counts, p.project_key, u.display_name, "
        "i.is_suspicious, i.detector_score, i.detector_rule_hit, i.detector_version "
        "FROM jira_items i "
        "JOIN jira_projects p ON p.jira_id = i.project_id "
        "JOIN jira_users u ON u.account_id = i.author_id "
        f"WHERE p.status = ? AND i.project_id IN ({placeholders}) "
        "ORDER BY i.sent_at DESC, i.id DESC "
        "LIMIT ?",
        (ALLOWED, *targets, limit),
    ).fetchall()
    items: list[SourceMessage] = []
    secret_counts: dict[str, dict[str, int]] = {}
    verdicts: dict[str, StoredVerdict] = {}
    for (
        project_id, item_key, sent_at, clean_text, raw_counts, project_key, display_name,
        is_suspicious, score, rule_hit, version,
    ) in reversed(rows):
        item_id = item_source_id(project_id, item_key)
        items.append(SourceMessage(
            id=item_id,
            source="jira",
            channel=project_key,
            author=(display_name or "").strip() or "Unknown",
            time=sent_at,
            text=clean_text,
        ))
        counts = _item_counts(raw_counts)
        if counts:
            secret_counts[item_id] = counts
        verdict = stored_verdict(is_suspicious, score, rule_hit, version)
        if verdict is not None:
            verdicts[item_id] = verdict
    return JiraSelection(items=items, secret_counts=secret_counts, stored_verdicts=verdicts)


def listable_jira_projects(connection: sqlite3.Connection, jira_account_id: str | None) -> list[tuple[str, str]]:
    """(key, name) of the projects the person may ask about, sorted by key. No linked Jira account: none.

    A project is listed only if asking "@<KEY>" would pass the question-time rule (`decide_project_access`, the same
    function, no second rule) and "@<KEY>" is read back as exactly that key.
    """
    if not jira_account_id:
        return []
    projects = question_time_projects(connection)
    browsable = browsable_project_ids(connection, jira_account_id)
    listed = []
    for _, key, name, _ in sorted(projects, key=lambda row: row[1]):
        if jira_targets_in_question(f"@{key}") != [key]:
            continue
        decision = decide_project_access([key], projects, browsable, jira_account_id)
        if not decision.reason_code and decision.channel_ids:
            listed.append((key, name))
    return listed


def jira_people_names(connection: sqlite3.Connection) -> tuple[str, ...]:
    """The display names of the Jira people, for name masking (full name rule of the name filter, S4-05).

    Spaces around a name are removed; empty names and repeats are left out; sorted.
    """
    names = {
        name.strip()
        for (name,) in connection.execute("SELECT display_name FROM jira_users")
        if name and name.strip()
    }
    return tuple(sorted(names))
