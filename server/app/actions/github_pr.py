"""The `github_pr` executor (S6-06; GitHub contract C6): opens the approved pull request.

- recheck (every approval, from the database, the settings and live GitHub): the payload is complete; GitHub is on and
  the repository is allowed (by id; blocked wins); the approver has a linked GitHub account; no placeholder in the
  change; the risk rules still pass; the approver still has write access on GitHub **now**; the file is still the one
  the suggestion was made from; `old` still occurs exactly once. The first failing check gives the reason code.
- execute: a new branch `agent-stack/fix-<8 of the action id>` from the base branch head, the one file changed on it,
  a pull request to the base branch. Never merges, never writes the base branch, never force-pushes, never deletes.
Nothing of the payload (text, path, code) is logged. An error of GitHub carries only a short code.
"""
import logging
import sqlite3
import time
from collections.abc import Callable, Mapping

from .. import settings
from ..accounts.rules import SignedInPerson
from ..assistant import risk
from ..github_connector import files as github_files
from ..github_connector.client import GitHubError
from ..github_connector.writer import GitHubWriter, HttpxGitHubWriter
from .registry import ActionResult, TargetError
from .store import ActionRow

log = logging.getLogger("agentstack")

NO_GITHUB_ACCOUNT = "NO_GITHUB_ACCOUNT"
REPO_NOT_ALLOWED = "REPO_NOT_ALLOWED"
NO_WRITE_PERMISSION = "NO_WRITE_PERMISSION"
FILE_CHANGED = "FILE_CHANGED"
PATCH_NOT_APPLICABLE = "PATCH_NOT_APPLICABLE"
RISKY_CHANGE = risk.RISKY_CHANGE

WRITE_PERMISSIONS = frozenset({"write", "maintain", "admin"})
_PAYLOAD_TEXTS = ("repo_id", "repo_name", "base_branch", "path", "blob_sha", "old", "new", "title")
_SIGNATURE = "Requested and approved by {username} in Agent Stack."


def make_client() -> GitHubWriter:
    """The real GitHub client with the machine account's token. Tests replace this function."""
    if not settings.GITHUB_TOKEN:
        raise TargetError("not_configured")
    return HttpxGitHubWriter(settings.GITHUB_TOKEN, time.sleep)


def _close(client: object) -> None:
    close = getattr(client, "close", None)
    if close:
        close()


def _text(payload: Mapping[str, object], name: str) -> str | None:
    value = payload.get(name)
    return value if isinstance(value, str) else None


def _payload_ok(payload: Mapping[str, object]) -> bool:
    values = [_text(payload, name) for name in _PAYLOAD_TEXTS]
    # old / new / title must not be empty (new may be empty: a deleted line); the ids and paths must not be empty either.
    return all(v is not None for v in values) and all(
        _text(payload, name) for name in ("repo_id", "repo_name", "base_branch", "path", "blob_sha", "old", "title")
    )


def _repo_row(conn: sqlite3.Connection, repo_id: str) -> tuple[str, str] | None:
    """(full_name, status) of the repository row, or None. Access is decided by the id, never by the name."""
    return conn.execute("SELECT full_name, status FROM github_repos WHERE repo_id = ?", (repo_id,)).fetchone()


def _stored_text(conn: sqlite3.Connection, repo_id: str, path: str) -> str:
    row = conn.execute(
        "SELECT clean_text FROM github_files WHERE repo_id = ? AND path = ?", (repo_id, path),
    ).fetchone()
    return row[0] if row and isinstance(row[0], str) else ""


def _live_file_text(client: GitHubWriter, full_name: str, base: str, path: str, blob_sha: str) -> tuple[str, str]:
    """(head commit sha, the file text now). FILE_CHANGED / PATCH_NOT_APPLICABLE are raised as TargetError reasons."""
    head = client.branch_head(full_name, base)
    entry = github_files.read_tree(client, full_name, head).get(path)
    if entry is None or entry[0] != blob_sha:
        raise TargetError("file_changed", reason=FILE_CHANGED)
    try:
        return head, client.blob(full_name, entry[0]).decode("utf-8")
    except UnicodeDecodeError:
        raise TargetError("not_text", reason=PATCH_NOT_APPLICABLE) from None


class GitHubPrExecutor:
    kind = "github_pr"

    def __init__(self, client_factory: Callable[[], GitHubWriter] | None = None):
        self._client_factory = client_factory

    def _client(self) -> GitHubWriter:
        return (self._client_factory or make_client)()

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        payload = action.payload
        if not _payload_ok(payload):
            return PATCH_NOT_APPLICABLE
        repo_id, path, old, new = (_text(payload, name) or "" for name in ("repo_id", "path", "old", "new"))
        repo = _repo_row(conn, repo_id)
        blocked = {str(v).strip() for v in settings.BLOCKED_GITHUB_REPOS}
        if (
            not settings.GITHUB_TOKEN or repo is None or repo[1] != "allowed" or repo_id in blocked
            or settings.invalid_github_repo_ids(settings.BLOCKED_GITHUB_REPOS)
        ):
            return REPO_NOT_ALLOWED
        full_name = repo[0]
        login = None
        if approver.github_account_id:
            row = conn.execute(
                "SELECT login FROM github_users WHERE github_id = ?", (approver.github_account_id,),
            ).fetchone()
            login = row[0] if row else None
        if not login:
            return NO_GITHUB_ACCOUNT
        if risk.has_placeholder(old) or risk.has_placeholder(new):
            return PATCH_NOT_APPLICABLE
        stored = _stored_text(conn, repo_id, path)
        if action.origin == "assistant":
            risky = risk.risk_reason(path, old, new, stored)
        elif action.origin == "command":
            risky = risk.person_change_risk_reason(path, old, stored)  # a person's own change (S6-K37)
        else:
            risky = RISKY_CHANGE  # fail closed
        if risky:
            return RISKY_CHANGE
        client = self._client()
        try:
            if client.collaborator_permission(full_name, login) not in WRITE_PERMISSIONS:
                return NO_WRITE_PERMISSION
            try:
                _, text = _live_file_text(client, full_name, _text(payload, "base_branch") or "", path,
                                          _text(payload, "blob_sha") or "")
            except TargetError as error:
                return error.reason  # FILE_CHANGED or PATCH_NOT_APPLICABLE: a reason, not a failure of GitHub
            if risk.occurrences(text, old) != 1:
                return PATCH_NOT_APPLICABLE
        except GitHubError as error:
            raise TargetError(error.code) from None
        finally:
            _close(client)
        return None

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        payload = action.payload
        if not _payload_ok(payload):
            raise TargetError("invalid_payload", reason=PATCH_NOT_APPLICABLE)
        repo_id, base, path, blob_sha = (_text(payload, n) or "" for n in ("repo_id", "base_branch", "path", "blob_sha"))
        old, new, title = (_text(payload, n) or "" for n in ("old", "new", "title"))
        repo = _repo_row(conn, repo_id)
        approver = conn.execute("SELECT username FROM people WHERE id = ?", (action.approver_id,)).fetchone()
        if repo is None or approver is None:
            raise TargetError("invalid_payload")
        full_name = repo[0]
        client = self._client()
        try:
            head, text = _live_file_text(client, full_name, base, path, blob_sha)
            if risk.occurrences(text, old) != 1:
                raise TargetError("patch_not_applicable", reason=PATCH_NOT_APPLICABLE)
            content = text.replace(old, new, 1).encode("utf-8")
            branch = f"agent-stack/fix-{action.id[:8]}"
            client.create_branch(full_name, branch, head)
            client.update_file(full_name, path, content=content, blob_sha=blob_sha, branch=branch, message=title)
            explanation = _text(payload, "explanation") or ""
            body = _SIGNATURE.format(username=approver[0])
            if explanation.strip() and not risk.has_placeholder(explanation):
                body = f"{explanation}\n\n{body}"
            pull = client.open_pull_request(full_name, title=title, head=branch, base=base, body=body)
        except GitHubError as error:
            raise TargetError(error.code) from None
        finally:
            _close(client)
        return ActionResult(ref=f"PR #{pull['number']}", url=pull["html_url"])
