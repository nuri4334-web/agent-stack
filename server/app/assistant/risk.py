"""Risk rules of a code change (S6-06; GitHub contract C7). One set of rules for two moments: when a suggestion is made
and again when it is approved (the executor's recheck). A change that touches a sensitive file, adds a new dependency,
a link or a network / process call, is long, or edits a line that holds a secret is never suggested and never opened.

Nothing here logs or returns a text: only a reason code.
"""
import fnmatch
import re

RISKY_CHANGE = "RISKY_CHANGE"
MAX_CHANGE_LINES = 40

_PLACEHOLDER = re.compile(r"\[REDACTED\]|(?:EMAIL|PHONE|TCKN|IBAN|CARD|PERSON)_[0-9]+(?![0-9])")
_RISKY_NAMES = (
    "requirements*.txt", "pyproject.toml", "package.json", "package-lock.json", "dockerfile", "*.lock", ".env*",
    "*.pem", "*.key", "secrets*",
)
_ADDED_LINE_PATTERNS = (
    re.compile(r"^\s*(import\s|from\s+\S+\s+import\s)"),
    re.compile(r"require\("),
    re.compile(r"://"),
)
_ADDED_WORDS = (
    "requests", "httpx", "urllib", "socket", "subprocess", "os.system", "eval(", "exec(", "fetch(", "child_process",
)


def has_placeholder(text: str) -> bool:
    """True when the text holds the secret mark [REDACTED] or a placeholder of the name filter (PERSON_1, EMAIL_1 ...)."""
    return isinstance(text, str) and _PLACEHOLDER.search(text) is not None


def occurrences(text: str, part: str) -> int:
    """How often `part` occurs in `text`, overlapping places included (an unclear place is never a single place)."""
    if not part:
        return 0
    count, start = 0, text.find(part)
    while start >= 0:
        count += 1
        start = text.find(part, start + 1)
    return count


def path_is_risky(path: str) -> bool:
    """Workflow, config, dependency, build, env, key and secret files (the path is compared in lower case)."""
    lower = path.lower()
    if lower.startswith((".github/", "config/")) or "/config/" in lower or "/.github/" in lower:
        return True
    name = lower.rsplit("/", 1)[-1]
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in _RISKY_NAMES)


def _added_line_is_risky(line: str) -> bool:
    if any(pattern.search(line) for pattern in _ADDED_LINE_PATTERNS):
        return True
    lower = line.lower()
    return any(word in lower for word in _ADDED_WORDS)


def _touches_redacted_line(stored_text: str, old: str) -> bool:
    """A line of the stored text that the one occurrence of `old` covers holds [REDACTED]."""
    start = stored_text.find(old) if old else -1
    if start < 0:
        return False
    end = start + len(old)
    first = stored_text.count("\n", 0, start)
    last = stored_text.count("\n", 0, max(start, end - 1))
    return any("[REDACTED]" in line for line in stored_text.split("\n")[first:last + 1])


def risk_reason(path: str, old: str, new: str, stored_text: str) -> str | None:
    """RISKY_CHANGE when any risk rule holds, else None."""
    if path_is_risky(path):
        return RISKY_CHANGE
    old_lines = old.split("\n")
    new_lines = new.split("\n")
    existing = set(old_lines)
    if any(line not in existing and _added_line_is_risky(line) for line in new_lines):
        return RISKY_CHANGE
    if max(len(old_lines), len(new_lines)) > MAX_CHANGE_LINES:
        return RISKY_CHANGE
    if _touches_redacted_line(stored_text, old):
        return RISKY_CHANGE
    return None


def person_change_risk_reason(path: str, old: str, stored_text: str) -> str | None:
    """RISKY_CHANGE for a change a PERSON proposes (S6-K37): only the risky path and a touched [REDACTED] line.

    The code-content heuristics of `risk_reason` (block length, added import, link, network / process call) exist for
    AI suggestions and do not apply to what a person types themselves.
    """
    if path_is_risky(path) or _touches_redacted_line(stored_text, old):
        return RISKY_CHANGE
    return None
