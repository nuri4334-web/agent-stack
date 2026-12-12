"""Repository files (S6-03): the tree, the difference to the stored files, and reading one file.

Repository files are untrusted data like Slack messages. A file is read only when its name, its size and its content
pass the rules below; the text is masked (secrets -> [REDACTED]) before anything else sees it, and the detector's
verdict is kept next to it. The raw text is never stored, logged or returned: only a FileRow leaves this module.
"""
import fnmatch
import posixpath
from dataclasses import dataclass

from .. import settings
from ..filters import injection
from ..slack_connector.sanitize import counts_json, sanitize
from .client import GitHubClient

SECRET_FILE, BINARY, TOO_LARGE = "secret_file", "binary", "too_large"

BINARY_EXTENSIONS: frozenset[str] = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp", ".pdf",
    ".zip", ".gz", ".tar", ".tgz", ".7z", ".rar", ".jar", ".war", ".class",
    ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".a",
    ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".mp3", ".mp4", ".mov", ".avi", ".wav", ".ogg",
    ".sqlite", ".db", ".pyc",
})

_SECRET_NAME_PATTERNS = (".env*", "*.pem", "*.key", "id_rsa*", "secrets*")
_NUL_WINDOW = 8000
_EXCLUDED_MODES = frozenset({"120000", "160000"})


@dataclass(frozen=True)
class FileDiff:
    new: list[str]
    changed: list[str]
    deleted: list[str]


@dataclass(frozen=True)
class FileRow:
    path: str
    blob_sha: str
    size: int
    skipped: str | None
    clean_text: str | None
    secret_counts: str
    is_suspicious: int | None


def skip_reason_by_name(path: str) -> str | None:
    """secret_file / binary / None from the file name only (the last part of the path), case-insensitive."""
    name = posixpath.basename(path).lower()
    if any(fnmatch.fnmatchcase(name, pattern) for pattern in _SECRET_NAME_PATTERNS):
        return SECRET_FILE
    if posixpath.splitext(name)[1] in BINARY_EXTENSIONS:
        return BINARY
    return None


def skip_reason_by_content(data: bytes) -> str | None:
    """binary when there is a NUL byte in the first 8000 bytes or the bytes are not valid UTF-8, else None."""
    if b"\x00" in data[:_NUL_WINDOW]:
        return BINARY
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return BINARY
    return None


def read_tree(client: GitHubClient, full_name: str, head: str) -> dict[str, tuple[str, int]]:
    """path -> (blob_sha, size) of the regular files of a commit. Symlinks and submodules are left out."""
    result: dict[str, tuple[str, int]] = {}
    for entry in client.tree(full_name, head, recursive=True):
        path, sha = entry.get("path"), entry.get("sha")
        if entry.get("type") != "blob" or str(entry.get("mode")) in _EXCLUDED_MODES:
            continue
        if not isinstance(path, str) or not path or not isinstance(sha, str) or not sha:
            continue
        size = entry.get("size")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            size = 0
        result[path] = (sha, size)
    return result


def diff_files(stored: dict[str, str], current: dict[str, tuple[str, int]]) -> FileDiff:
    """New, changed (another blob sha) and deleted paths, each list sorted."""
    new = sorted(p for p in current if p not in stored)
    changed = sorted(p for p, (sha, _size) in current.items() if p in stored and stored[p] != sha)
    deleted = sorted(p for p in stored if p not in current)
    return FileDiff(new=new, changed=changed, deleted=deleted)


def _skipped_row(path: str, blob_sha: str, size: int, reason: str) -> FileRow:
    return FileRow(path=path, blob_sha=blob_sha, size=size, skipped=reason, clean_text=None, secret_counts="{}",
                   is_suspicious=None)


def read_file(client: GitHubClient, full_name: str, path: str, blob_sha: str, size: int) -> FileRow:
    """One file as it is stored. GitHubError propagates. A skipped file is never fetched when the name or size says so."""
    reason = skip_reason_by_name(path)
    if reason is None and size > settings.REPO_FILE_MAX_BYTES:
        reason = TOO_LARGE
    if reason is not None:
        return _skipped_row(path, blob_sha, size, reason)
    data = client.blob(full_name, blob_sha)
    if len(data) > settings.REPO_FILE_MAX_BYTES:
        return _skipped_row(path, blob_sha, size, TOO_LARGE)
    reason = skip_reason_by_content(data)
    if reason is not None:
        return _skipped_row(path, blob_sha, size, reason)
    masked = sanitize(data.decode("utf-8"))
    clean_text = masked.text
    suspicious = 1 if injection.check(clean_text, "repo").suspicious else 0
    return FileRow(path=path, blob_sha=blob_sha, size=size, skipped=None, clean_text=clean_text,
                   secret_counts=counts_json(masked), is_suspicious=suspicious)
