"""The `jira_transition` and `jira_comment` executors (S6-10; API contract v7 F3): change an issue's status or add a
comment in Jira, only for an approved action.

- recheck: every C3a check again from the database and the settings (checks.recheck_jira_transition / _comment: the
  approver may ask about the project by id, blocked wins, the issue is a synced row, no secret in the comment). For a
  status change the transition is also looked up again, live, by its name (a missing one is UNKNOWN_TRANSITION).
- execute: `jira_transition` reads the live transitions again and makes exactly one `transition_issue`; then the
  stored status changes so the Jira tab shows it at once. `jira_comment` makes exactly one `add_comment` with an ADF
  document (one paragraph per line, no visibility).
A Jira error is a TargetError that carries only a code, never a body or the token.
"""
import logging
import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass

from .. import settings
from ..accounts.rules import SignedInPerson
from ..jira_connector.client import JiraClient, JiraError
from . import checks, jira_task
from .checks import comment_text
from .registry import ActionResult, TargetError
from .store import ActionRow

log = logging.getLogger("agentstack")

_ISSUE_KEY = re.compile(r"[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}")


@dataclass(frozen=True)
class Transition:
    id: str
    name: str
    to_name: str  # the status the issue gets (falls back to the transition's own name)


def _make_client() -> JiraClient:
    return jira_task.make_client()  # looked up at call time; raises TargetError("not_configured")


def comment_document(username: str, text: str) -> dict:
    """ADF: one paragraph per non-empty line of the full comment text ("Comment from <username> via Agent Stack: ...")."""
    lines = [line for line in comment_text(username, text).replace("\r\n", "\n").split("\n") if line.strip()]
    paragraphs = [{"type": "paragraph", "content": [{"type": "text", "text": line}]} for line in lines]
    return {"type": "doc", "version": 1, "content": paragraphs}


def _parse_transitions(raw: list[dict]) -> list[Transition]:
    found = []
    for item in raw:
        transition_id, name = item.get("id"), item.get("name")
        if not isinstance(transition_id, (str, int)) or isinstance(transition_id, bool):
            continue
        if not isinstance(name, str) or not name.strip():
            continue
        target = item.get("to")
        to_name = target.get("name") if isinstance(target, dict) else None
        found.append(Transition(
            id=str(transition_id), name=name.strip(), to_name=to_name.strip() if isinstance(to_name, str) and to_name.strip() else name.strip(),
        ))
    return found


def _author(conn: sqlite3.Connection, action: ActionRow) -> str:
    """The asking person (command) or, for an assistant action, the approver."""
    person_id = action.requested_by if action.requested_by is not None else action.approver_id
    row = conn.execute("SELECT username FROM people WHERE id = ?", (person_id,)).fetchone()
    if row is None:
        raise TargetError("unknown_creator")
    return row[0]


def _result(key: str) -> ActionResult:
    base = settings.JIRA_BASE_URL.rstrip("/")
    return ActionResult(ref=key, url=f"{base}/browse/{key}" if base else None)


class _JiraUpdateExecutor:
    kind = ""

    def __init__(self, client_factory: Callable[[], JiraClient] | None = None):
        self._client_factory = client_factory

    def _client(self) -> JiraClient:
        return (self._client_factory or _make_client)()

    @staticmethod
    def _close(client: JiraClient) -> None:
        close = getattr(client, "close", None)
        if close:
            close()


class JiraTransitionExecutor(_JiraUpdateExecutor):
    kind = "jira_transition"

    def transitions(self, issue_key: str) -> list[Transition]:
        """The live transitions of an issue. Raises TargetError (a code only) when Jira cannot be asked."""
        client = self._client()
        try:
            return _parse_transitions(client.issue_transitions(issue_key))
        except JiraError as error:
            raise TargetError(error.code) from None
        finally:
            self._close(client)

    def _find(self, issue_key: str, name: str) -> Transition | None:
        wanted = name.strip().casefold()
        return next((t for t in self.transitions(issue_key) if t.name.casefold() == wanted), None)

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        reason = checks.recheck_jira_transition(conn, action.payload, approver)
        if reason:
            return reason
        key, name = action.payload.get("issue_key"), action.payload.get("transition_name")
        if not isinstance(key, str) or not isinstance(name, str):
            return checks.UNKNOWN_TRANSITION
        return None if self._find(key, name) else checks.UNKNOWN_TRANSITION  # a Jira error raises TargetError

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        payload = action.payload
        key, name, to_status = payload.get("issue_key"), payload.get("transition_name"), payload.get("to_status")
        project_id = payload.get("project_id")
        if not (isinstance(key, str) and _ISSUE_KEY.fullmatch(key) and isinstance(name, str)
                and isinstance(project_id, str)):
            raise TargetError("invalid_payload")
        client = self._client()
        try:
            wanted = name.strip().casefold()
            match = next(
                (t for t in _parse_transitions(client.issue_transitions(key)) if t.name.casefold() == wanted), None,
            )
            if match is None:
                raise TargetError("unknown_transition", reason=checks.UNKNOWN_TRANSITION)
            client.transition_issue(key, match.id)
        except JiraError as error:
            raise TargetError(error.code) from None
        finally:
            self._close(client)
        status = (to_status if isinstance(to_status, str) and to_status.strip() else match.to_name).strip()[:100]
        with conn:  # the tab shows the new status at once; the next sync writes the same value
            conn.execute(
                "UPDATE jira_items SET status = ? WHERE project_id = ? AND item_key = ? AND kind = 'issue'",
                (status, project_id, key),
            )
        return _result(key)


class JiraCommentExecutor(_JiraUpdateExecutor):
    kind = "jira_comment"

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        return checks.recheck_jira_comment(conn, action.payload, approver)

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        payload = action.payload
        key, text = payload.get("issue_key"), payload.get("text")
        if not (isinstance(key, str) and _ISSUE_KEY.fullmatch(key) and isinstance(text, str) and text.strip()):
            raise TargetError("invalid_payload")
        username = _author(conn, action)
        client = self._client()
        try:
            client.add_comment(key, comment_document(username, text))
        except JiraError as error:
            raise TargetError(error.code) from None
        finally:
            self._close(client)
        return _result(key)
