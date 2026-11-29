"""Jira project rules (S5-08): which project may be read, decided only by the project id.

The same idea as the Slack channel rules (database/rules.py): a project id (digits, e.g. 10001) on the blocked list is
never read (it always wins), an id on the allowed list is read, everything else is "excluded". A key (DEV) or a name
never allows a project. Sync, seed load and (from S5-09) question time all use project_status.
"""
from collections.abc import Iterable
from typing import Literal

from ..settings import invalid_jira_project_ids

ALLOWED = "allowed"
EXCLUDED = "excluded"
BLOCKED = "blocked"


def project_ids(values: Iterable[str]) -> frozenset[str]:
    """The valid project ids (ASCII digits) of a setting list, spaces stripped."""
    invalid = set(invalid_jira_project_ids(values))
    return frozenset(v.strip() for v in values if v.strip() and v.strip() not in invalid)


def project_status(
    jira_id: object, allowed_projects: Iterable[str], blocked_projects: Iterable[str]
) -> Literal["allowed", "excluded", "blocked"]:
    """"blocked" if the id is on the blocked list (always wins); "allowed" if it is on the allow list; else "excluded"."""
    jira_id = str(jira_id).strip() if isinstance(jira_id, (str, int)) else ""
    if jira_id in project_ids(blocked_projects):
        return BLOCKED
    if jira_id and jira_id in project_ids(allowed_projects):
        return ALLOWED
    return EXCLUDED


def blocked_list_error(blocked_projects: Iterable[str]) -> str | None:
    """Error text if BLOCKED_JIRA_PROJECTS has a value that is not a project id: sync and seed stop then (exit 2)."""
    invalid = invalid_jira_project_ids(blocked_projects)
    if invalid:
        return f"BLOCKED_JIRA_PROJECTS takes Jira project ids (digits); invalid values: {', '.join(invalid)}"
    return None


def project_list_warnings(allowed_projects: Iterable[str], blocked_projects: Iterable[str]) -> list[str]:
    """Warnings about the two lists. They contain only setting values (ids or keys), never secrets."""
    allowed, blocked = list(allowed_projects), list(blocked_projects)
    warnings = []
    invalid = invalid_jira_project_ids(allowed)
    if invalid:
        warnings.append(
            "ALLOWED_JIRA_PROJECTS takes Jira project ids (digits, e.g. 10001), not keys or names; "
            f"these values open no project: {', '.join(invalid)}"
        )
    if not project_ids(allowed):
        warnings.append("ALLOWED_JIRA_PROJECTS has no project id; no Jira project will be read.")
    both = sorted(project_ids(allowed) & project_ids(blocked))
    if both:
        warnings.append(f"These ids are on both lists and are never read (blocked wins): {', '.join(both)}")
    return warnings
