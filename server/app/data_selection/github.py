"""GitHub side of data selection (S6-02): "repo:<name>" targets, the access rule and the repository list.

Access is decided only by the repository **id**: the name written in the question is looked up in `github_repos`, and the
row must be "allowed" in the table AND at question time (BLOCKED_GITHUB_REPOS always wins; GitHub off reads as
"excluded"). Then the person's linked GitHub account must be a collaborator of the repository (from the last sync).
Rule order (the same as Slack and Jira): no linked account -> repository rule -> collaborator.
The role plays no part. The repository list for the screen uses the very same decision (no second rule).
"""
import re
import sqlite3
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass

from .. import settings
from .rules import AccessDecision

ALLOWED = "allowed"
EXCLUDED = "excluded"
BLOCKED = "blocked"

# "repo:<name>": not right after a letter or digit; a name is letters, digits, "_", "." and "-".
_REPO_TARGET = re.compile(r"(?<![A-Za-z0-9])repo:([A-Za-z0-9_.-]+)", re.IGNORECASE)
# A folder: the token right after the target, separated by spaces or tabs only, starting with "/".
_FOLDER = re.compile(r"[ \t]+(/[A-Za-z0-9_./-]*)")

# (repo_id, name, question-time status)
RepoRow = tuple[str, str, str]


@dataclass(frozen=True)
class RepoTarget:
    name: str  # lower case
    folder: str | None  # "src/refunds/" (no leading "/", one trailing "/"), or None for the whole repo


def _normalize_folder(raw: str) -> str | None:
    inner = raw.strip("/")
    return f"{inner}/" if inner else None


def repo_targets_in_question(question: str) -> list[RepoTarget]:
    """The repositories written as "repo:<name>" (first-seen order, no repeats by name; the first folder wins)."""
    targets: list[RepoTarget] = []
    for match in _REPO_TARGET.finditer(question):
        name = match.group(1).lower().rstrip(".")
        if not name or any(t.name == name for t in targets):
            continue
        folder_match = _FOLDER.match(question, match.end())
        folder = _normalize_folder(folder_match.group(1)) if folder_match else None
        targets.append(RepoTarget(name=name, folder=folder))
    return targets


def repo_names_in_question(question: str) -> list[str]:
    return [target.name for target in repo_targets_in_question(question)]


def question_time_repos(
    connection: sqlite3.Connection, *, blocked_repos: Iterable[str] | None = None,
) -> list[RepoRow]:
    """(repo_id, name, status) rows. The status is "allowed" only if the table AND the current settings say so.

    The list is read at call time, so a repository blocked in .env is refused before any sync. A blocked list with a
    value that is not a repository id makes every row "blocked" (fail-closed). GitHub off: "allowed" reads "excluded".
    """
    blocked = [str(v).strip() for v in (settings.BLOCKED_GITHUB_REPOS if blocked_repos is None else blocked_repos)]
    broken = bool(settings.invalid_github_repo_ids(blocked))
    blocked_ids = {v for v in blocked if v}
    configured = settings.github_configured()
    rows: list[RepoRow] = []
    for repo_id, name, status in connection.execute(
        "SELECT repo_id, name, status FROM github_repos ORDER BY repo_id"
    ).fetchall():
        if broken or repo_id in blocked_ids:
            status = BLOCKED
        elif status == ALLOWED and not configured:
            status = EXCLUDED
        rows.append((repo_id, name, status))
    return rows


def collaborator_repo_ids(connection: sqlite3.Connection, github_id: str) -> frozenset[str]:
    """The repositories the GitHub account is a collaborator of (any permission), as of the last sync."""
    return frozenset(repo_id for (repo_id,) in connection.execute(
        "SELECT repo_id FROM github_collaborators WHERE github_id = ?", (github_id,),
    ))


def decide_repo_access(
    names: Sequence[str],
    repos: Sequence[RepoRow],
    collaborator_repos: Collection[str],
    github_id: str | None,
) -> AccessDecision:
    """The pure access rule (no database). `channel_ids` carries GitHub repository ids (like Jira project ids).

    No name: passes with no repository. No linked account: NO_GITHUB_ACCOUNT. Every name must be exactly one "allowed"
    row (else REPO_NOT_ALLOWED; an empty table refuses too), then the account must be a collaborator of every such
    repository (else NOT_REPO_COLLABORATOR). The first refused name refuses the whole question.
    """
    if not names:
        return AccessDecision()
    if not github_id:
        return AccessDecision("NO_GITHUB_ACCOUNT")
    by_name: dict[str, list[tuple[str, str]]] = {}
    for repo_id, name, status in repos:
        by_name.setdefault(name, []).append((repo_id, status))
    repo_ids = []
    for name in names:
        rows = by_name.get(name, [])
        if len(rows) != 1 or rows[0][1] != ALLOWED:
            return AccessDecision("REPO_NOT_ALLOWED")
        repo_ids.append(rows[0][0])
    for repo_id in repo_ids:
        if repo_id not in collaborator_repos:
            return AccessDecision("NOT_REPO_COLLABORATOR")
    return AccessDecision(channel_ids=tuple(repo_ids))


def decide_github_access(connection: sqlite3.Connection, question: str, github_id: str | None) -> AccessDecision:
    """Which repositories the person may read for this question; read from the database on every question."""
    names = repo_names_in_question(question)
    if not names:
        return AccessDecision()
    collaborators = collaborator_repo_ids(connection, github_id) if github_id else frozenset()
    return decide_repo_access(names, question_time_repos(connection), collaborators, github_id)


def listable_repo_names(connection: sqlite3.Connection, github_id: str | None) -> list[str]:
    """Names of the repositories the person may ask about, sorted. No linked GitHub account: none.

    A name is listed only if asking "repo:<name>" is read back as exactly that name and passes `decide_repo_access`.
    """
    if not github_id:
        return []
    repos = question_time_repos(connection)
    collaborators = collaborator_repo_ids(connection, github_id)
    listed = []
    for name in sorted({name for _, name, _ in repos}):
        if repo_names_in_question(f"repo:{name}") != [name]:
            continue
        decision = decide_repo_access([name], repos, collaborators, github_id)
        if not decision.reason_code and decision.channel_ids:
            listed.append(name)
    return listed


def repo_folders(connection: sqlite3.Connection, repo_id: str) -> list[str]:
    """Every folder (directory prefix, ending in "/") of the repository's readable files, sorted, no repeats."""
    folders: set[str] = set()
    for (path,) in connection.execute(
        "SELECT path FROM github_files WHERE repo_id = ? AND skipped IS NULL", (repo_id,),
    ):
        parts = path.split("/")
        for i in range(1, len(parts)):
            folders.add("/".join(parts[:i]) + "/")
    return sorted(folders)
