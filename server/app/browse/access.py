"""Access for the browse endpoints: one function per source, reusing the question-time rules (no second rule).

A name or key never gives access by itself: it is resolved to an id by the same functions that decide "#channel" and
"@KEY" questions (the blocked list always wins). None means "not available" for every reason alike.
"""
import sqlite3

from ..accounts.rules import SignedInPerson
from ..data_selection import github as github_selection
from ..data_selection.jira import (
    browsable_project_ids, decide_project_access, jira_targets_in_question, question_time_projects,
)
from ..data_selection.rules import channels_in_question, decide_access
from ..data_selection.selection import member_channel_ids, question_time_channels
from ..database.rules import normalize_channel_name  # noqa: F401 (also used by main)


def slack_channel_id(connection: sqlite3.Connection, person: SignedInPerson, name: str) -> str | None:
    """The id of the channel the person may ask about as "#name", else None."""
    if person.slack_user_id is None:
        return None
    n = normalize_channel_name(name)
    if channels_in_question(f"#{n}") != [n]:
        return None
    decision = decide_access(
        f"#{n}", question_time_channels(connection), member_channel_ids(connection, person.slack_user_id),
        slack_linked=True,
    )
    if decision.reason_code or len(decision.channel_ids) != 1:
        return None
    return decision.channel_ids[0]


def jira_project_id(connection: sqlite3.Connection, person: SignedInPerson, key: str) -> str | None:
    """The id of the project the person may ask about as "@KEY", else None."""
    if not person.jira_account_id:
        return None
    k = key.strip().upper()
    if jira_targets_in_question(f"@{k}") != [k]:
        return None
    decision = decide_project_access(
        [k], question_time_projects(connection), browsable_project_ids(connection, person.jira_account_id),
        person.jira_account_id,
    )
    if decision.reason_code or len(decision.channel_ids) != 1:
        return None
    return decision.channel_ids[0]


def github_repo_id(connection: sqlite3.Connection, person: SignedInPerson, name: str) -> str | None:
    """The id of the repository the person may ask about as "repo:name", else None (the same decision for the
    folder list and the map: unknown, not allowed, blocked, not a collaborator and no linked GitHub account alike)."""
    github_id = person.github_account_id
    if not github_id:
        return None
    lowered = name.lower()
    if github_selection.repo_names_in_question(f"repo:{lowered}") != [lowered]:
        return None
    decision = github_selection.decide_repo_access(
        [lowered], github_selection.question_time_repos(connection),
        github_selection.collaborator_repo_ids(connection, github_id), github_id,
    )
    if decision.reason_code or len(decision.channel_ids) != 1:
        return None
    return decision.channel_ids[0]
