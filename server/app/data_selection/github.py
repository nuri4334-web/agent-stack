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
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .. import settings
from ..schemas import SourceMessage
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


# --- S6-04: the files of a repository question ---------------------------------------------------------------------

STOPWORDS = frozenset(
    "the a an and or of to in on at is are was were be does do did what where when which who how why this that these "
    "those it its for with from by about repo nedir nasıl nerede neden ne hangi bu şu bir ve veya ile için mi mı mu mü "
    "da de".split()
)

_QUESTION_TARGET_TOKENS = re.compile(
    r"(?<![A-Za-z0-9])repo:[A-Za-z0-9_.-]+(?:[ \t]+/[A-Za-z0-9_./-]*)?|(?<!\S)[#@+]\S*", re.IGNORECASE,
)
_WORD = re.compile(r"\w+")
_CAMEL_PART = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")
MAP_SKIP_LINES = ("(withheld by the security check)", "(no summary)")


@dataclass(frozen=True)
class RepoFileSelection:
    files: list[SourceMessage] = field(default_factory=list)  # github items, selection order
    map_context: list[str] = field(default_factory=list)  # "<path or '/'>: <line>"
    repo_names: list[str] = field(default_factory=list)
    flagged_ids: frozenset[str] = frozenset()  # ids of files whose stored verdict is suspicious (or missing)


def question_words(question: str) -> list[str]:
    """The words of a repository question: target tokens removed, lower case, 3+ characters, no stop words, no repeats."""
    rest = _QUESTION_TARGET_TOKENS.sub(" ", question).lower()
    words: list[str] = []
    for word in _WORD.findall(rest):
        if len(word) >= 3 and word not in STOPWORDS and word not in words:
            words.append(word)
    return words


def _path_words(path: str) -> set[str]:
    """The words of a path: runs of word characters ("_" kept) and their camelCase parts, lower case."""
    words: set[str] = set()
    for run in _WORD.findall(path):
        words.add(run.lower())
        for part in _CAMEL_PART.findall(run):
            words.add(part.lower())
    return words


def _file_lines(text: str) -> list[str]:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()  # a trailing empty last line is not counted
    return lines


def _best_window(lines: list[str], words: list[str], size: int) -> int:
    """0-based start of the window of `size` lines with the most lines that contain a question word (earliest wins)."""
    hit = [1 if any(w in line.lower() for w in words) else 0 for line in lines]
    best_start, best = 0, sum(hit[:size])
    current = best
    for start in range(1, len(lines) - size + 1):
        current += hit[start + size - 1] - hit[start - 1]
        if current > best:
            best_start, best = start, current
    return best_start


def _sync_time(connection: sqlite3.Connection, map_updated_at: str | None) -> str:
    if map_updated_at:
        return map_updated_at
    row = connection.execute(
        "SELECT finished_at FROM sync_runs WHERE source = 'github' AND result = 'ok' AND finished_at IS NOT NULL "
        "ORDER BY finished_at DESC, id DESC LIMIT 1"
    ).fetchone()
    return row[0] if row else datetime.now(timezone.utc).isoformat()


def file_source_id(repo_id: str, path: str, start: int, end: int) -> str:
    return f"github:{repo_id}:{path}:{start}-{end}"


def select_repo_files(
    connection: sqlite3.Connection, question: str, readable_repo_ids: Collection[str], *, max_files: int, max_lines: int,
) -> RepoFileSelection:
    """The files (excerpts) a repository question is answered from. Deterministic: the same question gives the same files.

    Defense in depth: a repository counts only if the question names it AND the access decision lists its id. Flagged
    files are candidates (so the sanitization step can list them as removed); the gateway never sends them.
    """
    readable = set(readable_repo_ids)
    words = question_words(question)
    repos = {name: (repo_id, map_at) for repo_id, name, map_at in connection.execute(
        "SELECT repo_id, name, map_updated_at FROM github_repos ORDER BY repo_id"
    ) if repo_id in readable}
    ranked: list[tuple] = []
    map_context: list[str] = []
    repo_names: list[str] = []
    for order, target in enumerate(repo_targets_in_question(question)):
        if target.name not in repos:
            continue
        repo_id, map_at = repos[target.name]
        repo_names.append(target.name)
        map_lines = dict(connection.execute("SELECT path, line FROM repo_map WHERE repo_id = ?", (repo_id,)))
        for map_path in ("", target.folder) if target.folder else ("",):
            line = map_lines.get(map_path)
            if line and line not in MAP_SKIP_LINES:
                map_context.append(f"{map_path or '/'}: {line}")
        time = _sync_time(connection, map_at)
        for path, clean_text, is_suspicious in connection.execute(
            "SELECT path, clean_text, is_suspicious FROM github_files "
            "WHERE repo_id = ? AND skipped IS NULL AND clean_text IS NOT NULL ORDER BY path", (repo_id,),
        ):
            if target.folder and not path.startswith(target.folder):
                continue
            lines = _file_lines(clean_text)
            if not lines:
                continue
            file_words = _path_words(path)
            if map_lines.get(path):
                file_words |= {w.lower() for w in _WORD.findall(map_lines[path])}
            if words:
                lower_text = clean_text.lower()
                in_words = sum(1 for w in words if w in file_words)
                in_text = sum(1 for w in words if w in lower_text)
                if in_words == 0 and in_text == 0:
                    continue
                key: tuple = (-in_words, -in_text, path)
            else:
                name = path.rsplit("/", 1)[-1].lower()
                is_readme = name.startswith("readme")
                key = (0 if is_readme else 1, len(path) if is_readme else 0, path)
            item = SourceMessage(id="", source="github", channel=target.name, author="", time=time, text="", path=path)
            ranked.append((key, order, item, lines, is_suspicious != 0, repo_id))
    ranked.sort(key=lambda entry: (entry[0], entry[1]))
    files: list[SourceMessage] = []
    flagged: set[str] = set()
    used = 0
    for _key, _order, item, lines, is_flagged, repo_id in ranked:
        if len(files) >= max_files or used >= max_lines:
            break
        budget = max_lines - used
        start = 0 if len(lines) <= budget else (_best_window(lines, words, budget) if words else 0)
        excerpt = lines[start:start + budget]
        first, last = start + 1, start + len(excerpt)
        used += len(excerpt)
        selected = item.model_copy(update={
            "id": file_source_id(repo_id, item.path or "", first, last), "text": "\n".join(excerpt),
            "start_line": first, "end_line": last,
        })
        files.append(selected)
        if is_flagged:
            flagged.add(selected.id)
    return RepoFileSelection(files=files, map_context=map_context, repo_names=repo_names, flagged_ids=frozenset(flagged))
