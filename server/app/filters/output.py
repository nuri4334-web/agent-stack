"""Answer cleaning (S3-03): external links and images removed, second secret scan with mask_secrets.

S6-13: a link that appears in a source message sent to the AI may stay (allowed_urls, exact match after
normalize_url); a new link is removed. Every image is removed, also one from a source. A link that carries a
placeholder (PERSON_1, EMAIL_1, ...) or [REDACTED] is removed even if allowed: it could carry data out.
"""
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
import html
import re

from .api import mask_secrets
from .normalize import normalize

REMOVED_NOTE = "link removed"

_MD_URL_PART = r"\((?:[^()\s]|\([^()\s]*\))*\)"
_MD_IMAGE = re.compile(r"!\[[^\]]*\]" + _MD_URL_PART)
_HTML_IMG = re.compile(r"<img\b[^>]*>", re.IGNORECASE | re.DOTALL)
_HTML_LINK = re.compile(r"<a\b[^>]*>.*?</a>|<a\b[^>]*>", re.IGNORECASE | re.DOTALL)
_MD_LINK = re.compile(r"\[([^\[\]]*)\]" + _MD_URL_PART)
_BARE_URL = re.compile(
    r"(?:https?://|(?<![:\w/])//(?=[a-z0-9])|(?<![\w/@.])www\.)[^\s<>\"'\]]+",
    re.IGNORECASE,
)
_TRAILING_PUNCT = ".,;:!?"
# S6-13: a Slack link in a stored message: <https://...|label> or <https://...>.
_SLACK_LINK = re.compile(r"<((?:https?://)[^|>\s]+)(?:\|[^>]*)?>", re.IGNORECASE)
_URL_PARTS = re.compile(r"^(https?://|//)?([^/?#]*)(.*)$", re.IGNORECASE | re.DOTALL)
# The placeholders of the name and personal data filter (filters/api.py) and the secret mark.
_CARRIES_DATA = re.compile(r"(?:EMAIL|PHONE|TCKN|IBAN|CARD|PERSON)_[0-9]+|\[REDACTED", re.IGNORECASE)  # a bare URL ends before "]"


@dataclass(frozen=True)
class OutputResult:
    text: str
    links_removed: int = 0
    images_removed: int = 0
    secrets: Mapping[str, int] = field(default_factory=dict)  # kind -> count of the second secret scan


def _split_trailing_punct(raw: str) -> tuple[str, str]:
    """Strips sentence punctuation and unbalanced closing parentheses from the end of a bare URL."""
    end = len(raw)
    while end > 0:
        last = raw[end - 1]
        if last in _TRAILING_PUNCT:
            end -= 1
        elif last == ")" and raw[:end].count(")") > raw[:end].count("("):
            end -= 1
        else:
            break
    return raw[:end], raw[end:]


def normalize_url(raw: str) -> str:
    """The form two links are compared in (S6-13): trailing sentence punctuation split off, scheme and host in lower
    case; the rest (path, query, fragment) exactly as written. A sub-path, a prefix or a similar host is another link."""
    url, _ = _split_trailing_punct(raw)
    parts = _URL_PARTS.match(url)
    if parts is None:  # pragma: no cover - the pattern matches every string
        return url
    return (parts.group(1) or "").lower() + parts.group(2).lower() + parts.group(3)


def allowed_urls_from(texts: Iterable[str]) -> frozenset[str]:
    """The links of the source messages sent to the AI (S6-13), normalized: bare links and Slack <url|label> links,
    each also with HTML entities decoded (Slack stores "&" as "&amp;")."""
    found: set[str] = set()
    for text in texts:
        clean = normalize(text)
        candidates = [m.group(1) for m in _SLACK_LINK.finditer(clean)]
        candidates += [m.group(0) for m in _BARE_URL.finditer(_SLACK_LINK.sub(" ", clean))]
        for raw in candidates:
            for form in (raw, html.unescape(raw)):
                found.add(normalize_url(form))
    return frozenset(found)


def _allowed(raw: str, allowed_urls: frozenset[str]) -> bool:
    url = normalize_url(raw)
    return url in allowed_urls and not _CARRIES_DATA.search(url)


def clean_answer(text: str, allowed_urls: frozenset[str] = frozenset()) -> OutputResult:
    """The answer with every image and every link not in allowed_urls replaced by "link removed", its secrets masked.

    allowed_urls (S6-13): normalize_url forms of the links of the sent source messages (allowed_urls_from). An allowed
    markdown link becomes the plain URL, so the person sees the real address. HTML links are always removed.
    """
    cleaned = normalize(text)
    images_removed = 0
    links_removed = 0

    def _replace_image(_match: re.Match[str]) -> str:
        nonlocal images_removed
        images_removed += 1
        return REMOVED_NOTE

    def _replace_html_link(_match: re.Match[str]) -> str:
        nonlocal links_removed
        links_removed += 1
        return REMOVED_NOTE

    def _replace_md_link(match: re.Match[str]) -> str:
        nonlocal links_removed
        url = match.group(0)[len(match.group(1)) + 3:-1].strip()
        if url and _allowed(url, allowed_urls):
            return _split_trailing_punct(url)[0]  # S6-13: the real address, as plain text
        links_removed += 1
        label = match.group(1).strip()
        if not label or _BARE_URL.fullmatch(label):
            return REMOVED_NOTE
        label = _BARE_URL.sub(REMOVED_NOTE, label)
        return f"{label} ({REMOVED_NOTE})"

    def _replace_bare_url(match: re.Match[str]) -> str:
        nonlocal links_removed
        if _allowed(match.group(0), allowed_urls):
            return match.group(0)  # S6-13: it is in a source message that was sent
        links_removed += 1
        _, suffix = _split_trailing_punct(match.group(0))
        return f"{REMOVED_NOTE}{suffix}"

    cleaned = _MD_IMAGE.sub(_replace_image, cleaned)
    cleaned = _HTML_IMG.sub(_replace_image, cleaned)
    cleaned = _HTML_LINK.sub(_replace_html_link, cleaned)
    cleaned = _MD_LINK.sub(_replace_md_link, cleaned)
    cleaned = _BARE_URL.sub(_replace_bare_url, cleaned)

    secret_scan = mask_secrets(cleaned)
    return OutputResult(
        text=secret_scan.text,
        links_removed=links_removed,
        images_removed=images_removed,
        secrets=dict(secret_scan.counts),
    )
