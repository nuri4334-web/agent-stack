"""The GitHub tab's file view and change proposal (S6-28; API contract v7 9q, GitHub contract C5-C7).

Read side (`file_view`): the text of a stored file as the person may see it. Only the stored, masked `clean_text` is
ever shown, never a raw text and never a request to GitHub. A path is only looked up among the stored `github_files`
rows of the repository (an exact match), so a path can never leave the repository or build a GitHub address.
A file the detector held back is `withheld` and a file that was never read (secret file, binary, too large) is
`skipped`: both come without any text.

Write side (`propose_edit`): the person's own change becomes a `github_pr` action (origin "command", requested_by =
approver = the person) that the **existing** executor approves and opens (live write permission, file unchanged,
`old` once, placeholders, risk rules). Nothing is written to GitHub here. A proposal is refused (422 with a short
code) when a change could not be applied or approved anyway: the answer for a refusal never repeats a text.

No AI is called, no request goes to GitHub, and the audit row holds only a decision and a code (no text, no path).
"""
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import timedelta

from .. import settings
from ..accounts.rules import SignedInPerson
from ..actions import api as action_api
from ..actions import checks as action_checks
from ..actions import store as action_store
from ..assistant import risk
from ..audit.log import write_event
from ..filters.api import mask_secrets
from ..schemas import ActionField, ActionView, AskResponse, SecuritySummary

PATH_LOOKUP_MAX = 1000  # a longer path is never a stored path
TITLE_MAX = 250  # GitHub allows 256 characters in a pull request title
TITLE_PREFIX = "Agent Stack: change in "
WRITE_PERMISSIONS = frozenset({"write", "maintain", "admin"})

NOT_EDITABLE = "NOT_EDITABLE"
NO_WRITE_PERMISSION = "NO_WRITE_PERMISSION"
RISKY_CHANGE = risk.RISKY_CHANGE
PATCH_NOT_APPLICABLE = "PATCH_NOT_APPLICABLE"

PROPOSED_ANSWER = "Please check the action below. Nothing happens until you approve it."

NOTE_WITHHELD = "This file is not shown because of the security check."
NOTE_SKIPPED = {
    "secret_file": "This file is not shown because it may hold secrets.",
    "binary": "This file is not shown because it is not a text file.",
    "too_large": "This file is not shown because it is too large.",
}
NOTE_NO_WRITE = "You need write access on this repository to change files."
NOTE_RISKY = "This file cannot be changed from Agent Stack."
NOTE_OFF = "Changes are not available right now."

REFUSAL_MESSAGES = {
    NOT_EDITABLE: "This file cannot be changed from Agent Stack.",
    NO_WRITE_PERMISSION: NOTE_NO_WRITE,
    RISKY_CHANGE: "This change cannot be made from Agent Stack.",
    PATCH_NOT_APPLICABLE: "This change cannot be applied to the file.",
}


@dataclass(frozen=True)
class StoredFile:
    path: str
    blob_sha: str
    skipped: str | None
    clean_text: str | None
    is_suspicious: int | None


def is_lookup_path(value: object) -> bool:
    """A value that may be looked up as a stored path: text, 1 to 1000 characters, no NUL."""
    return isinstance(value, str) and 0 < len(value) <= PATH_LOOKUP_MAX and "\x00" not in value


def stored_file(connection: sqlite3.Connection, repo_id: str, path: str) -> StoredFile | None:
    """The stored row of this exact path in this repository, or None (an unknown path is never turned into a request)."""
    if not is_lookup_path(path):
        return None
    row = connection.execute(
        "SELECT path, blob_sha, skipped, clean_text, is_suspicious FROM github_files WHERE repo_id = ? AND path = ?",
        (repo_id, path),
    ).fetchone()
    return StoredFile(*row) if row else None


def file_status(file: StoredFile) -> str:
    """ok / withheld / skipped. Fail closed: a text the detector did not clear is held back."""
    if file.skipped is not None:
        return "skipped"
    if file.clean_text is None or file.is_suspicious != 0:
        return "withheld"
    return "ok"


def line_ending(text: str) -> str | None:
    """The line ending of a stored text: "\\n", "\\r\\n" (every line break is CRLF), or None (mixed or a lone CR)."""
    crlf = text.count("\r\n")
    if text.count("\r") != crlf:
        return None
    if crlf == 0:
        return "\n"
    return "\r\n" if text.count("\n") == crlf else None


def pr_title(path: str) -> str:
    """The pull request title; a long path is shortened to its last part (the full path stays on the card)."""
    title = TITLE_PREFIX + path
    if len(title) <= TITLE_MAX:
        return title
    return TITLE_PREFIX + "\u2026" + path[-(TITLE_MAX - len(TITLE_PREFIX) - 1):]


def _lines(text: str) -> list[str]:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()  # a trailing empty last line is not counted
    return [line[:-1] if line.endswith("\r") else line for line in lines]


def _repo_info(connection: sqlite3.Connection, repo_id: str) -> tuple[str, str, str | None] | None:
    return connection.execute(
        "SELECT full_name, name, default_branch FROM github_repos WHERE repo_id = ?", (repo_id,),
    ).fetchone()


def _permission(connection: sqlite3.Connection, repo_id: str, person: SignedInPerson) -> str | None:
    """The stored role of the person's linked GitHub account on the repository (as of the last sync)."""
    if not person.github_account_id:
        return None
    row = connection.execute(
        "SELECT permission FROM github_collaborators WHERE repo_id = ? AND github_id = ?",
        (repo_id, person.github_account_id),
    ).fetchone()
    return row[0] if row else None


def edit_decision(
    connection: sqlite3.Connection, person: SignedInPerson, repo_id: str, file: StoredFile,
) -> tuple[str | None, str | None]:
    """(reason code, short note) why the person cannot change this file, or (None, None) when they can."""
    status = file_status(file)
    if status == "withheld":
        return NOT_EDITABLE, NOTE_WITHHELD
    if status == "skipped":
        return NOT_EDITABLE, NOTE_SKIPPED.get(file.skipped or "", NOTE_WITHHELD)
    text = file.clean_text or ""
    info = _repo_info(connection, repo_id)
    if not settings.GITHUB_TOKEN or info is None or not info[2]:
        return NOT_EDITABLE, NOTE_OFF
    if _permission(connection, repo_id, person) not in WRITE_PERMISSIONS:
        return NO_WRITE_PERMISSION, NOTE_NO_WRITE
    if risk.path_is_risky(file.path):
        return RISKY_CHANGE, NOTE_RISKY
    if line_ending(text) is None:
        return NOT_EDITABLE, NOTE_RISKY  # mixed or lone carriage returns: a block could not be matched exactly
    return None, None


def file_view(
    connection: sqlite3.Connection, person: SignedInPerson, repo_id: str, repo_name: str, file: StoredFile,
) -> dict:
    """The answer of GET .../file: only the fixed fields; `lines` only for status ok, from the stored clean text."""
    status = file_status(file)
    code, note = edit_decision(connection, person, repo_id, file)
    return {
        "repo": repo_name,
        "path": file.path,
        "status": status,
        "lines": _lines(file.clean_text or "") if status == "ok" else [],
        "can_edit": code is None,
        "edit_note": note,
    }


# --- the proposal ----------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Refusal:
    """A proposal that is refused: HTTP 422 with a short code (never a text of the change)."""

    code: str

    @property
    def message(self) -> str:
        return REFUSAL_MESSAGES.get(self.code, REFUSAL_MESSAGES[NOT_EDITABLE])


def _audit(connection: sqlite3.Connection, request_id: str, person_id: int, decision: str, code: str | None) -> None:
    """One `action` row, like the other action steps: a decision and a code, never a text, a path or code."""
    with connection:
        write_event(
            connection, created_at=action_store.utc_now().isoformat(), request_id=request_id, step="action",
            decision=decision, reason_code=code, person_id=person_id, duration_ms=0.0,
        )


def _fields(full_name: str, path: str) -> list[ActionField]:
    return [ActionField(label="Repository", value=full_name), ActionField(label="File", value=path)]


def _check(
    connection: sqlite3.Connection, person: SignedInPerson, repo_id: str, file: StoredFile, old: str, new: str,
) -> str | None:
    """The code of the first rule the change breaks, else None. Every rule the approval would apply is applied now."""
    code, _ = edit_decision(connection, person, repo_id, file)
    if code is not None:
        return code
    stored = file.clean_text or ""
    limit = settings.REPO_FILE_MAX_BYTES  # a whole stored file fits
    if not old or len(new) > limit or len(old) > limit:
        return PATCH_NOT_APPLICABLE
    if risk.has_placeholder(old) or risk.has_placeholder(new):
        return PATCH_NOT_APPLICABLE
    if risk.occurrences(stored, old) != 1:
        return PATCH_NOT_APPLICABLE
    if risk.person_change_risk_reason(file.path, old, stored):
        return RISKY_CHANGE
    return None


def propose_edit(
    connection: sqlite3.Connection, person: SignedInPerson, repo_id: str, file: StoredFile, old: str, new: str,
    take_slot,
) -> AskResponse | Refusal | int:
    """The card of a change (the `action_proposed` answer of /api/ask), a Refusal, or the seconds to wait (the limit).

    `take_slot()` returns None when the person may make one more proposal this hour, else the seconds to wait; it is
    only called when a card with a stored action would be made.
    """
    request_id = uuid.uuid4().hex[:12]
    shown_old, shown_new = old.replace("\r\n", "\n"), new.replace("\r\n", "\n")
    if line_ending(file.clean_text or "") == "\r\n":
        # The stored (and live) text uses CRLF: old and new get the same line ends so that old matches exactly.
        old, new = shown_old.replace("\n", "\r\n"), shown_new.replace("\n", "\r\n")
    code = _check(connection, person, repo_id, file, old, new)
    if code is not None:
        _audit(connection, request_id, person.id, "stopped", code)
        return Refusal(code)
    info = _repo_info(connection, repo_id)
    if info is None or not info[2]:
        _audit(connection, request_id, person.id, "stopped", NOT_EDITABLE)
        return Refusal(NOT_EDITABLE)
    full_name, repo_name, base_branch = info
    created = action_store.utc_now()
    found = mask_secrets(new).counts or mask_secrets(old).counts
    if found:
        # The same behaviour as the other actions: a card that cannot be approved, nothing stored, nothing repeated.
        _audit(connection, request_id, person.id, "stopped", action_checks.SECRET_IN_ACTION)
        view = ActionView(
            id=None, kind="github_pr", origin="command", status="pending", created_at=created.isoformat(),
            expires_at=(created + timedelta(minutes=settings.ACTION_TTL_MINUTES)).isoformat(),
            title=action_checks.CARD_TITLES["github_pr"], fields=_fields(full_name, file.path), diff=None,
            warnings=[action_checks.SECRET_IN_ACTION], can_approve=False,
        )
        return AskResponse(
            request_id=request_id, status="action_proposed", answer=PROPOSED_ANSWER, action=view,
            security=SecuritySummary(masked=sum(found.values()), alarm=True),
        )
    wait = take_slot()
    if wait is not None:
        _audit(connection, request_id, person.id, "stopped", "TOO_MANY_REQUESTS")
        return wait
    payload = {
        "repo_id": repo_id, "repo_name": repo_name, "base_branch": base_branch, "path": file.path,
        "blob_sha": file.blob_sha, "old": old, "new": new, "title": pr_title(file.path),
        "fields": [{"label": f.label, "value": f.value} for f in _fields(full_name, file.path)],
        "diff": {"path": file.path, "old": shown_old, "new": shown_new},
    }
    row = action_store.create_action(
        connection, "github_pr", "command", person.id, payload, settings.ACTION_TTL_MINUTES,
        requested_by=person.id, request_id=request_id,
    )
    _audit(connection, request_id, person.id, "ok", None)
    # The same card as the assistant's pull request, but asked for by the person: the diff is what they typed.
    return AskResponse(
        request_id=request_id, status="action_proposed", answer=PROPOSED_ANSWER, action=action_api.action_view(row),
    )
