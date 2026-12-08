"""Executors of approved actions (S6-15; API contract v7 C8).

An executor is the only code that writes to an outside service, and it runs only for an approved action. It has two
parts: `recheck` (every check of the proposal again, from the database and the settings: blocked always wins) and
`execute` (the one write). S6-16 registers `jira_task`, S6-17 `slack_dm` and `slack_post`, Nuri `github_pr`.
S6-15 ships no executor of its own: tests register a fake one. A kind without an executor is never done
(ACTION_STALE / NO_EXECUTOR, the safe side).
"""
import sqlite3
from dataclasses import dataclass
from typing import Protocol

from ..accounts.rules import SignedInPerson
from .store import ActionRow

# The approver as the session gives them (read from the database on every request).
Person = SignedInPerson


@dataclass(frozen=True)
class ActionResult:
    ref: str  # e.g. "DEV-15" or a Slack message ts; 1-200 characters
    url: str | None  # a link to the result, or None


class TargetError(Exception):
    """The outside service failed (HTTP error, `ok: false`, timeout, an answer we do not accept).

    It carries only a short code for the server log, never a body, a token or a text. The action becomes `failed`
    and the answer is 502 TARGET_ERROR: an error is never shown as a success. `reason`: a C9 code for the action's
    error_code instead of TARGET_ERROR (e.g. ISSUE_TYPE_MISSING, S6-16).
    """

    def __init__(self, code: str = "target_error", *, reason: str | None = None):
        super().__init__(code)
        self.code = code
        self.reason = reason


class ActionExecutor(Protocol):
    kind: str

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: Person) -> str | None:
        """None = ok, else a reason code (C9)."""
        ...

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        """Raises TargetError."""
        ...


_executors: dict[str, ActionExecutor] = {}


def register(executor: ActionExecutor) -> None:
    """Registers the executor of its kind; a second one for the same kind replaces the first."""
    kind = getattr(executor, "kind", None)
    if not isinstance(kind, str) or not kind:
        raise ValueError("An executor needs a kind.")
    _executors[kind] = executor


def executor_for(kind: str) -> ActionExecutor | None:
    return _executors.get(kind)
