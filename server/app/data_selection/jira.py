"""Jira side of data selection (S5-01 skeleton; S5-09 fills the bodies).

Every function here returns a safe default: no project is readable, nothing is selected, no name is known.
The only rule that is already real: a question that names a Jira project with "@KEY" is refused
(PROJECT_NOT_ALLOWED), so Jira data can never reach the AI before S5-09 writes the real access rule.
"""
import re
import sqlite3
from collections.abc import Collection
from dataclasses import dataclass, field

from ..schemas import SourceMessage
from .rules import AccessDecision

# "@KEY" in UPPER CASE only (decision K3c): "@" + a capital letter + 1-9 capital letters or digits (@DEV, @OPS2).
# Not a target: "@" right after a letter or digit (an e-mail address, a@b.com) or after "<" (a Slack mention <@U123>),
# a key that goes on past 10 characters, and any other case ("@Ali", "@dev"): that is plain text.
_JIRA_TARGET = re.compile(r"(?<![^\W_])(?<!<)@([A-Z][A-Z0-9]{1,9})(?![A-Z0-9])")


@dataclass
class JiraSelection:
    """The selected Jira items, newest last, and the secrets masked when they were synced (S5-01, decision P1).

    secret_counts: item id ("jira:<project_id>:<item_key>") -> kind -> count; only items with a count.
    Never a value.
    """

    items: list[SourceMessage] = field(default_factory=list)
    secret_counts: dict[str, dict[str, int]] = field(default_factory=dict)


def jira_targets_in_question(question: str) -> list[str]:
    """Project keys written as "@KEY" in the question (first-seen order, no repeats).

    Only the upper case form counts (decision K3c); the key is returned as written. S5-09 looks the key up.
    """
    keys: list[str] = []
    for match in _JIRA_TARGET.finditer(question):
        key = match.group(1)
        if key not in keys:
            keys.append(key)
    return keys


def decide_jira_access(
    connection: sqlite3.Connection, question: str, jira_account_id: str | None,
) -> AccessDecision:
    """Which Jira projects the person may read for this question.

    S5-01 (safe default): no "@KEY" in the question -> passes with no project; any "@KEY" -> PROJECT_NOT_ALLOWED.
    `AccessDecision.channel_ids` carries Jira project ids here (not channel ids): that class belongs to the Slack
    rules and gets no new field in S5-01.
    """
    if jira_targets_in_question(question):
        return AccessDecision("PROJECT_NOT_ALLOWED")
    return AccessDecision()


def select_jira_items(
    connection: sqlite3.Connection, question: str, readable_project_ids: Collection[str], limit: int,
) -> JiraSelection:
    """The newest `limit` Jira items of the readable projects. S5-01: nothing is selected."""
    return JiraSelection()


def listable_jira_projects(connection: sqlite3.Connection, jira_account_id: str | None) -> list[tuple[str, str]]:
    """(key, name) of the projects the person may ask about, sorted by key. S5-01: none."""
    return []


def jira_people_names(connection: sqlite3.Connection) -> tuple[str, ...]:
    """The display names of the Jira people, for name masking. S5-01: none."""
    return ()
