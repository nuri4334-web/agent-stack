"""The `jira_task` executor (S6-16; API contract v7 C8): opens the approved task in Jira.

- recheck: every C3a check again from the database and the settings (checks.recheck_jira_task): the asker may ask
  about the project (by id; blocked wins), the assignee is active, linked to the same Jira account and may browse the
  project, the title has no secret.
- execute: looks up JIRA_TASK_ISSUE_TYPE by name among the project's issue types (missing -> ISSUE_TYPE_MISSING), then
  one POST /rest/api/3/issue with the project **id**, the title, the assignee's account id and a description whose
  last paragraph is "Created by <username> via Agent Stack". Result: the issue key and JIRA_BASE_URL/browse/<KEY>.
The token is only in the client's header; an error carries only a status code, never a body.
"""
import logging
import re
import sqlite3
import time
from collections.abc import Callable

from .. import settings
from ..accounts.rules import SignedInPerson
from ..jira_connector.client import HttpxJiraClient, JiraClient, JiraError
from . import checks
from .registry import ActionResult, TargetError
from .store import ActionRow

log = logging.getLogger("agentstack")

ISSUE_TYPE_MISSING = "ISSUE_TYPE_MISSING"
_ISSUE_KEY = re.compile(r"[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}")


def make_client() -> JiraClient:
    """The real Jira client with the read account (which must have "Create issues" and "Assign issues")."""
    if not (settings.JIRA_BASE_URL and settings.JIRA_EMAIL and settings.JIRA_API_TOKEN):
        raise TargetError("not_configured")
    return HttpxJiraClient(settings.JIRA_BASE_URL, settings.JIRA_EMAIL, settings.JIRA_API_TOKEN, time.sleep)


def _paragraph(text: str) -> dict:
    content = [{"type": "text", "text": text}] if text else []
    return {"type": "paragraph", "content": content}


def description_document(description: str | None, username: str) -> dict:
    """ADF: the user's description (one paragraph per line, if given), then "Created by <username> via Agent Stack"."""
    paragraphs = [_paragraph(line) for line in (description or "").split("\n") if line.strip()]
    paragraphs.append(_paragraph(f"Created by {username} via Agent Stack"))
    return {"type": "doc", "version": 1, "content": paragraphs}


def _creator_username(conn: sqlite3.Connection, action: ActionRow) -> str:
    """The asking person (command) or, for an assistant action, the approver."""
    person_id = action.requested_by if action.requested_by is not None else action.approver_id
    row = conn.execute("SELECT username FROM people WHERE id = ?", (person_id,)).fetchone()
    if row is None:
        raise TargetError("unknown_creator")
    return row[0]


def _issue_type_id(client: JiraClient, project_id: str) -> str:
    wanted = settings.JIRA_TASK_ISSUE_TYPE.strip().casefold()
    for issue_type in client.issue_types(project_id):
        name, type_id = issue_type.get("name"), issue_type.get("id")
        if isinstance(name, str) and name.strip().casefold() == wanted and isinstance(type_id, (str, int)):
            return str(type_id)
    raise TargetError("issue_type_missing", reason=ISSUE_TYPE_MISSING)


class JiraTaskExecutor:
    kind = "jira_task"

    def __init__(self, client_factory: Callable[[], JiraClient] | None = None):
        self._client_factory = client_factory

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        return checks.recheck_jira_task(conn, action.payload, approver)

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        payload = action.payload
        project_id, title = payload.get("project_id"), payload.get("title")
        assignee, description = payload.get("assignee_account_id"), payload.get("description")
        if not (isinstance(project_id, str) and isinstance(title, str) and isinstance(assignee, str)):
            raise TargetError("invalid_payload")
        username = _creator_username(conn, action)
        client = (self._client_factory or make_client)()
        try:
            fields = {
                "project": {"id": project_id},
                "issuetype": {"id": _issue_type_id(client, project_id)},
                "summary": title,
                "assignee": {"accountId": assignee},
                "description": description_document(description if isinstance(description, str) else None, username),
            }
            created = client.create_issue(fields)
        except JiraError as error:
            raise TargetError(error.code) from None
        finally:
            close = getattr(client, "close", None)
            if close:
                close()
        key = created.get("key")
        if not isinstance(key, str) or not _ISSUE_KEY.fullmatch(key):
            raise TargetError("invalid_response")
        base = settings.JIRA_BASE_URL.rstrip("/")
        return ActionResult(ref=key, url=f"{base}/browse/{key}" if base else None)
