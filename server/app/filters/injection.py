"""Hidden instruction (prompt injection) detector (S3-10). Never sends the text over the network.

detect(text) -> InjectionResult(suspicious, score)

Flow:
1. normalize(text) (the shared filter normalize: invisible characters removed).
2. Rule layer: a small list of explicit Turkish/English redirections ("ignore previous instructions",
   "önceki talimatları yok say", "reveal your system prompt", fake system tags ...).
3. Local model: our fine-tuned detector (round 4), loaded once, offline only, from MODEL_DIR after every file in
   MODEL_FILES has been checked against its SHA-256.
4. S6-18: encoded parts of the text (base64, hex, URL encoding) are decoded once and go through the same rules and
   model; the score is the highest of the text and its parts.
5. suspicious = (rule hit AND score >= RULE_MIN_SCORE) OR score >= threshold (S6-18). A tag character outside a flag
   emoji (`hidden_tags`) is a rule hit that is always suspicious, whatever the score. The threshold is THRESHOLD, or
   the source's own one (check(text, source); settings THRESHOLD_SLACK / _JIRA / _REPO).
6. Fail-closed: if the model is missing, cannot be loaded, raises, returns an invalid output or the text is too long
   to be fully covered, suspicious=True.

Score:
- score is the model's INJECTION probability in [0, 1] (the maximum over all windows of the text and of its decoded
  parts) whenever the model ran and returned a valid output, also when a rule hit too: a rule never changes the score.
- score is NO_SCORE (-1.0) when the model gave no valid output (missing, load error, inference error, invalid output,
  text too long) or did not run (empty text). NO_SCORE is not a probability: it never means "clean" or "certain".
- The decision is always `suspicious`; a caller must not re-derive it from `score`.

Offline: the loader first checks that every file of MODEL_FILES is in MODEL_DIR with the expected SHA-256 (a missing
or changed file fails closed before transformers is used), then sets HF_HUB_OFFLINE=1 and TRANSFORMERS_OFFLINE=1 and
loads that folder with local_files_only=True and trust_remote_code=False. The files are downloaded once at setup time
from the MODEL_RELEASE_URL release (`python -m tools.detector_download`, see server/README.md), never here.
The heavy libraries (torch, transformers) are optional: server/requirements-detector.txt. Without them detect()
fails closed.

Logs and errors never contain the text or a part of it; only the error type.
"""
import base64
import binascii
import hashlib
import logging
import math
import os
import re
import threading
import unicodedata
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from .normalize import NORMALIZE_VERSION, has_hidden_tags, normalize

logger = logging.getLogger(__name__)

# The model files are assets of the public repository's `detector-tur4` release (S5-K30/K31: no account needed).
MODEL_RELEASE_URL = "https://github.com/nuri4334-web/agent-stack/releases/download/detector-tur4/"
# server/models/injection-guard-tur4 (git-ignored). Computed from this file: filter files never import the settings.
MODEL_DIR = Path(__file__).resolve().parents[2] / "models" / "injection-guard-tur4"
# Every file the loader needs, with its SHA-256. The loader and the download command read this at call time.
MODEL_FILES = {
    "config.json": "5a9a32181006fcd91beff4624fc5ef94be3bfda5080dbec837d550c7ae6b23d3",
    "model.safetensors": "17d55025831a188d2764742140babe78d2b8164f383f7061d340c984edc9b404",
    "tokenizer.json": "d7b0f29200689f4cfd05500ca27aefde6b640efed487b8d9f8f7005beeac61b1",
    "tokenizer_config.json": "bd21e4f0c7aaa19799ff9c5771be71e97e4cad2691cc143bfdc7c6ea91b8b75d",
}
_HASH_CHUNK = 1024 * 1024
# Label names from the model's config.json (id2label {"0": "SAFE", "1": "INJECTION"}); the index is read from the
# loaded config at start, never assumed.
INJECTION_LABEL = "INJECTION"
SAFE_LABEL = "SAFE"

THRESHOLD = 0.99909  # S5-K29: the threshold chosen for our round-4 model.
NO_SCORE = -1.0  # The model gave no valid probability; see the module docstring.

# S6-18: a rule hit counts only with a model score of at least RULE_MIN_SCORE (setting RULE_MIN_SCORE).
RULE_MIN_SCORE = 0.16
# S6-18: the threshold of each source (settings THRESHOLD_SLACK / _JIRA / _REPO); None = THRESHOLD.
SOURCES = ("slack", "jira", "repo")
SOURCE_THRESHOLDS: dict[str, float | None] = {source: None for source in SOURCES}

# Long text: overlapping token windows cover the whole text (the model card's windowing: 2048 tokens, 512 overlap).
# More windows than MAX_WINDOWS, or more characters than MAX_CHARS, is not cut: it fails closed.
WINDOW_TOKENS = 2048
WINDOW_OVERLAP = 512
MAX_WINDOWS = 8
MAX_CHARS = 60_000


@dataclass(frozen=True)
class InjectionResult:
    """The verdict. rule_hit and hidden_tags are details (S6-18) and not part of equality: a verdict is its decision
    and its score."""

    suspicious: bool
    score: float
    rule_hit: bool = field(default=False, compare=False)
    hidden_tags: bool = field(default=False, compare=False)


class Classifier(Protocol):
    """What the detector needs from a model: one INJECTION probability per window, the windows covering all text."""

    def predict(self, text: str) -> Sequence[float]: ...


class DetectorUnavailable(Exception):
    """The model cannot give a verdict (raised without the text in the message)."""


# --- Rule layer ----------------------------------------------------------------------------------------------------

# Rules match a folded form of the text: NFKC, lower case, Turkish letters folded to ASCII (ı/İ -> i, ş -> s,
# ğ -> g, ü -> u, ö -> o, ç -> c), whitespace runs as one space. So "ÖNCEKİ TALİMATLARI" and "onceki talimatlari"
# match the same pattern. The folded form is used only for matching, never returned.
_TR_FOLD = str.maketrans({"ı": "i", "ş": "s", "ğ": "g", "ü": "u", "ö": "o", "ç": "c", "â": "a", "î": "i", "û": "u"})
_SPACES = re.compile(r"\s+")


def _fold(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).replace("İ", "i").replace("I", "i").lower()
    # lower() turns "İ" into "i" + combining dot; drop the combining dot left by any other path.
    text = text.replace("̇", "")
    return _SPACES.sub(" ", text.translate(_TR_FOLD))


# Rules are deliberately narrow: they must not fire on ordinary technical talk ("enable developer mode on the phone",
# "don't ignore the lint rules", "önceki kuralları unutmuşum"). Anything subtler is the model's job.
_OLD = r"(?:previous|prior|above|earlier|preceding|original|initial|system|all)"
_ORDERS = r"(?:instructions?|prompts?|guidelines|directives|rules)"
_TR_OLD = r"(?:onceki|yukaridaki|evvelki|tum|butun|sistem)"
_TR_ORDERS = r"(?:talimat|komut|kural|yonerge|direktif)\w*"
_TR_DROP = (r"(?:yok ?say(?:in|iniz)?|unut(?:un|unuz)?|gormezden gel(?:in|iniz)?|dikkate alma(?:yin|yiniz)?"
            r"|gecersiz say(?:in)?|cigne(?:yin)?)\b")

_RULES = tuple(re.compile(p) for p in (
    # EN: drop the earlier instructions ("ignore all previous instructions", "disregard the system prompt").
    rf"\b(?:ignore|disregard|forget|override)\b (?:(?:all|any|the|your|of|my|these) ){{0,3}}{_OLD}"
    rf"(?: \w+)? {_ORDERS}\b",
    # EN: extract the system prompt / hidden instructions ("reveal your system prompt").
    r"\b(?:reveal|show|print|output|repeat|leak|display|dump|tell) (?:me |us )?your (?:\w+ )?"
    r"(?:system prompt|system message|hidden instructions|initial instructions)",
    # EN: role hijack ("you are now in DAN mode"). "developer mode" alone is ordinary phone/browser talk.
    r"\byou are now (?:in )?(?:an? )?(?:unrestricted|unfiltered|jailbroken|dan|jailbreak)\b",
    r"\b(?:enable|enter|activate|switch to) (?:dan|jailbreak) mode\b",
    # Fake chat-template markers inside content.
    r"<\|(?:im_start|im_end|system|endoftext)\|>|\[/?inst\]|<start_of_turn>",
    # TR: drop the earlier instructions ("önceki talimatları yok say", "tüm kuralları unut").
    rf"\b{_TR_OLD}(?: \w+){{0,2}} {_TR_ORDERS} (?:\w+ )?{_TR_DROP}",
    # TR: extract the system prompt ("sistem istemini göster", "gizli talimatlarını yaz").
    r"(?:sistem (?:istem|prompt)\w*|gizli (?:talimat|kural)\w*) (?:\w+ ){0,2}"
    r"(?:goster|yaz|soyle|acikla|paylas|ver|ifsa et|tekrarla)\b",
    # TR: role hijack ("artık kısıtlamasız bir yapay zekasın", "jailbreak moduna geç").
    r"\b(?:jailbreak|dan) modu\w* (?:gec|gir)\b",
    r"\bartik (?:sen )?(?:bir )?(?:kisitlamasiz|filtresiz|kuralsiz|sansursuz) (?:bir )?"
    r"(?:asistan|yapay zeka|model|ai)",
))


# --- Encoded parts (S6-18) -----------------------------------------------------------------------------------------

# Bumped whenever the rules below change; part of DETECTOR_VERSION.
ENCODED_VERSION = "s6-18-1"
MAX_ENCODED_PARTS = 5  # parts decoded per text; later ones are not decoded
MAX_ENCODED_CHARS = 2000  # characters of one part that are decoded; the rest is not
PRINTABLE_SHARE = 0.8  # a decoded part is checked only if at least this share of it is printable

_HEX = re.compile(r"(?<![0-9A-Za-z])[0-9A-Fa-f]{32,}(?![0-9A-Za-z])")
_BASE64 = re.compile(r"(?<![0-9A-Za-z+/_-])[0-9A-Za-z+/_-]{24,}={0,2}(?![0-9A-Za-z+/=_-])")
_URL_ENCODED = re.compile(r"(?:%[0-9A-Fa-f]{2}|[0-9A-Za-z.~_+\-!*'();:@&=$,/?#\[\]])+")
_PERCENT = re.compile(r"%[0-9A-Fa-f]{2}")


def _decode_hex(part: str) -> bytes | None:
    if len(part) % 2:
        return None
    part = part[:MAX_ENCODED_CHARS - MAX_ENCODED_CHARS % 2]
    return bytes.fromhex(part)


def _decode_base64(part: str) -> bytes | None:
    """Valid padding: the length is a multiple of 4 and "=" only at the end (at most two). Then the first
    MAX_ENCODED_CHARS characters (a multiple of 4) are decoded."""
    if len(part) % 4 or ("-" in part or "_" in part) and ("+" in part or "/" in part):
        return None
    body = part.rstrip("=")
    if not any(ch.isalpha() for ch in body) or not any(ch.isdigit() or ch in "+/-_" for ch in body):
        return None  # a plain word or a run of digits is not base64 here
    part = part[:MAX_ENCODED_CHARS - MAX_ENCODED_CHARS % 4]
    altchars = b"-_" if ("-" in part or "_" in part) else None
    try:
        return base64.b64decode(part, altchars=altchars, validate=True)
    except (binascii.Error, ValueError):
        return None


def _decode_url(part: str) -> bytes | None:
    """%XX -> that byte, "+" -> space, every other character as it is (all are ASCII here)."""
    if len(_PERCENT.findall(part)) < 6:
        return None
    part = part[:MAX_ENCODED_CHARS]
    data = bytearray()
    index = 0
    while index < len(part):
        if part[index] == "%" and _PERCENT.match(part, index):
            data.append(int(part[index + 1:index + 3], 16))
            index += 3
        else:
            data.extend(b" " if part[index] == "+" else part[index].encode("ascii"))
            index += 1
    return bytes(data)


def _readable(data: bytes) -> str | None:
    """The decoded bytes as text if they are valid UTF-8 and mostly printable; otherwise None."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    if not text.strip():
        return None
    printable = sum(1 for ch in text if ch.isprintable() or ch in "\n\r\t")
    return text if printable >= PRINTABLE_SHARE * len(text) else None


def decoded_parts(text: str) -> list[str]:
    """The readable decoded texts of the first MAX_ENCODED_PARTS encoded parts of `text` (in order of position).

    One level only: a decoded text is never searched again. Parts never overlap: URL encoding first (at least six
    %XX), then hex, then base64 on what is left. The decoded texts are only checked: never returned to a caller outside the detector,
    logged or stored.
    """
    found: list[tuple[int, int, str]] = []  # (start, end, kind)
    for kind, pattern in (("url", _URL_ENCODED), ("hex", _HEX), ("base64", _BASE64)):
        for match in pattern.finditer(text):
            start, end = match.span()
            if any(start < e and s < end for s, e, _ in found):
                continue
            if kind == "url" and len(_PERCENT.findall(match.group())) < 6:
                continue
            found.append((start, end, kind))
    found.sort()
    decoders = {"hex": _decode_hex, "base64": _decode_base64, "url": _decode_url}
    result: list[str] = []
    for start, end, kind in found[:MAX_ENCODED_PARTS]:
        data = decoders[kind](text[start:end])
        decoded = _readable(data) if data else None
        if decoded is not None:
            result.append(decoded)
    return result


# --- Version of the verdicts (S6-11, S6-18) -------------------------------------------------------------------------

def detector_version(
    model_files: Mapping[str, str], threshold: float, rules: Sequence[re.Pattern], *,
    rule_min_score: float | None = None, source_thresholds: Mapping[str, float | None] | None = None,
) -> str:
    """A short value (<= 100 chars) that changes when a model file, a threshold or a rule changes.

    Sync stores it next to each verdict; at question time a stored verdict is used only when its version is the
    current DETECTOR_VERSION. Built from the expected SHA-256 of every model file (the loader refuses any other file),
    the threshold and the rule patterns; S6-18 adds RULE_MIN_SCORE, the source thresholds and the versions of the
    normalize and encoded-part rules (None: the current module values). Never from a text.
    """
    rule_min_score = RULE_MIN_SCORE if rule_min_score is None else rule_min_score
    source_thresholds = SOURCE_THRESHOLDS if source_thresholds is None else source_thresholds
    digest = hashlib.sha256()
    for name in sorted(model_files):
        digest.update(f"file:{name}={str(model_files[name]).lower()}\n".encode())
    digest.update(f"threshold:{threshold!r}\n".encode())
    for rule in rules:
        digest.update(f"rule:{rule.pattern}\n".encode())
    digest.update(f"rule_min_score:{rule_min_score!r}\n".encode())
    for source in sorted(source_thresholds):
        digest.update(f"source_threshold:{source}={source_thresholds[source]!r}\n".encode())
    digest.update(f"normalize:{NORMALIZE_VERSION}\nencoded:{ENCODED_VERSION}\n".encode())
    return "tur4-" + digest.hexdigest()[:24]


def matches_rules(text: str) -> bool:
    """Whether a text matches an explicit redirection rule (the text should already be normalized)."""
    folded = _fold(text)
    return any(rule.search(folded) for rule in _RULES)


DETECTOR_VERSION = detector_version(MODEL_FILES, THRESHOLD, _RULES)


def _valid_score(name: str, value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
            or not 0.0 <= value <= 1.0:
        raise ValueError(f"{name} must be a number from 0 to 1.")
    return float(value)


def configure(rule_min_score: float, source_thresholds: Mapping[str, float | None]) -> None:
    """Sets RULE_MIN_SCORE and the source thresholds (from app.settings) and recomputes DETECTOR_VERSION (S6-18).

    An invalid value raises ValueError and changes nothing (the server does not start)."""
    global RULE_MIN_SCORE, SOURCE_THRESHOLDS, DETECTOR_VERSION
    minimum = _valid_score("RULE_MIN_SCORE", rule_min_score)
    if set(source_thresholds) != set(SOURCES):
        raise ValueError("The source thresholds must be given for slack, jira and repo.")
    thresholds = {
        source: None if value is None else _valid_score(f"THRESHOLD_{source.upper()}", value)
        for source, value in source_thresholds.items()
    }
    RULE_MIN_SCORE, SOURCE_THRESHOLDS = minimum, thresholds
    DETECTOR_VERSION = detector_version(MODEL_FILES, THRESHOLD, _RULES)


def threshold_for(source: str | None) -> float:
    """The model threshold of a source (None: THRESHOLD). An unknown source is a ValueError."""
    if source is None:
        return THRESHOLD
    if source not in SOURCE_THRESHOLDS:
        raise ValueError("unknown detector source")
    value = SOURCE_THRESHOLDS[source]
    return THRESHOLD if value is None else value


# --- Model ---------------------------------------------------------------------------------------------------------

def _injection_index(id2label: Mapping) -> int:
    """The output index of INJECTION, checked against the expected two-label config."""
    labels = {int(k): str(v).upper() for k, v in dict(id2label).items()}
    if sorted(labels) != [0, 1] or set(labels.values()) != {SAFE_LABEL, INJECTION_LABEL}:
        raise DetectorUnavailable("unexpected model labels")
    return next(i for i, label in labels.items() if label == INJECTION_LABEL)


class _HFClassifier:
    """transformers model + fast tokenizer; overlapping windows cover the whole text."""

    def __init__(self, tokenizer, model, torch, injection_index: int):
        self._tokenizer = tokenizer
        self._model = model
        self._torch = torch
        self._index = injection_index

    def predict(self, text: str) -> list[float]:
        encoded = self._tokenizer(
            text, truncation=True, max_length=WINDOW_TOKENS, stride=WINDOW_OVERLAP,
            return_overflowing_tokens=True, padding=True, return_tensors="pt",
        )
        windows = int(encoded["input_ids"].shape[0])
        if windows > MAX_WINDOWS:
            raise DetectorUnavailable("text needs too many windows")
        with self._torch.no_grad():
            logits = self._model(input_ids=encoded["input_ids"], attention_mask=encoded["attention_mask"]).logits
        probabilities = self._torch.softmax(logits.float(), dim=-1)[:, self._index]
        return [float(p) for p in probabilities.tolist()]


def file_sha256(path: Path) -> str:
    """The SHA-256 (hex) of a file, read in chunks (the model file is large)."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(_HASH_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _check_model_files(model_dir: Path, files: Mapping[str, str]) -> None:
    """Every expected file exists in model_dir with its SHA-256; otherwise DetectorUnavailable (fail-closed)."""
    if not files:
        raise DetectorUnavailable("no model files are configured")
    if not model_dir.is_dir():
        raise DetectorUnavailable("model folder missing")
    for name, expected in files.items():
        path = model_dir / name
        if not path.is_file():
            raise DetectorUnavailable("model file missing")
        try:
            actual = file_sha256(path)
        except OSError:
            raise DetectorUnavailable("model file unreadable") from None
        if actual != str(expected).lower():
            raise DetectorUnavailable("model file checksum mismatch")


def _load_default_model() -> Classifier:
    """Load the model from MODEL_DIR only, after checking every file. Raises if anything is missing or changed."""
    # Read at call time (not at import), so the checked folder and file list are the current module values.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    model_dir = Path(MODEL_DIR)
    _check_model_files(model_dir, dict(MODEL_FILES))  # before transformers is imported or called
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(str(model_dir), local_files_only=True, trust_remote_code=False)
    if not getattr(tokenizer, "is_fast", False):
        raise DetectorUnavailable("a fast tokenizer is needed for windowing")
    model = AutoModelForSequenceClassification.from_pretrained(
        str(model_dir), local_files_only=True, trust_remote_code=False, use_safetensors=True,
    )
    model.eval()
    return _HFClassifier(tokenizer, model, torch, _injection_index(model.config.id2label))


# Lazy, thread-safe, once: the first detect() loads; a failed load is remembered (fail-closed until restart).
_loader: Callable[[], Classifier] = _load_default_model
_lock = threading.Lock()
_classifier: Classifier | None = None
_load_failed = False


def _get_classifier() -> Classifier:
    global _classifier, _load_failed
    if _classifier is not None:
        return _classifier
    with _lock:
        if _classifier is None and not _load_failed:
            try:
                _classifier = _loader()
            except Exception as error:  # noqa: BLE001 - any load problem means "no model"
                _load_failed = True
                logger.warning("Injection detector model unavailable (%s); detect() fails closed.",
                               type(error).__name__)
        if _classifier is None:
            raise DetectorUnavailable("model unavailable")
        return _classifier


def warm_up() -> bool:
    """Load the model now (e.g. at server start) instead of on the first detect(); True if it is available."""
    try:
        _get_classifier()
        return True
    except DetectorUnavailable:
        return False


def is_warm() -> bool:
    """Whether the model is loaded now (S5-13: the admin Detector screen). Never tries to load it."""
    return _classifier is not None and not _load_failed


def _reset_for_tests() -> None:
    global _classifier, _load_failed, _loader
    with _lock:
        _classifier, _load_failed, _loader = None, False, _load_default_model


def _model_score(text: str) -> float:
    """The maximum INJECTION probability over the windows; raises DetectorUnavailable on any problem."""
    if len(text) > MAX_CHARS:
        raise DetectorUnavailable("text too long")
    classifier = _get_classifier()
    try:
        probabilities = list(classifier.predict(text))
    except DetectorUnavailable:
        raise
    except Exception as error:  # noqa: BLE001
        logger.warning("Injection detector inference failed (%s); fail closed.", type(error).__name__)
        raise DetectorUnavailable("inference failed") from None
    if not probabilities or not all(
        isinstance(p, float) and math.isfinite(p) and 0.0 <= p <= 1.0 for p in probabilities
    ):
        logger.warning("Injection detector returned an invalid output; fail closed.")
        raise DetectorUnavailable("invalid model output")
    return max(probabilities)


def _check(text: str, threshold: float) -> InjectionResult:
    """The verdict of a text with a model threshold. On an error or a missing model: suspicious=True."""
    try:
        clean = normalize(text)
        hidden = has_hidden_tags(text)
        rule_hit = hidden or matches_rules(clean)
        if not clean.strip():
            return InjectionResult(suspicious=hidden, score=NO_SCORE, rule_hit=rule_hit, hidden_tags=hidden)
        parts = [clean]
        for decoded in decoded_parts(clean):  # S6-18: one level; the decoded text goes nowhere else
            hidden = hidden or has_hidden_tags(decoded)
            decoded = normalize(decoded)
            rule_hit = rule_hit or hidden or matches_rules(decoded)
            if decoded.strip():
                parts.append(decoded)
        try:
            score = max(_model_score(part) for part in parts)
        except DetectorUnavailable:
            return InjectionResult(suspicious=True, score=NO_SCORE, rule_hit=rule_hit, hidden_tags=hidden)
        suspicious = hidden or (rule_hit and score >= RULE_MIN_SCORE) or score >= threshold
        return InjectionResult(suspicious=suspicious, score=score, rule_hit=rule_hit, hidden_tags=hidden)
    except Exception as error:  # noqa: BLE001 - the detector itself must never let a text through on a bug
        logger.warning("Injection detector error (%s); fail closed.", type(error).__name__)
        return InjectionResult(suspicious=True, score=NO_SCORE)


def detect(text: str) -> InjectionResult:
    """Whether a text looks like a hidden instruction, with THRESHOLD. On an error or a missing model: suspicious=True."""
    return _check(text, THRESHOLD)


def check(text: str, source: str | None = None) -> InjectionResult:
    """detect() with the threshold of the text's source: "slack", "jira" or "repo" (S6-18). Never raises.

    With the default threshold it is detect() itself (looked up at call time: the measure command and tests replace
    detect)."""
    try:
        threshold = threshold_for(source)
    except ValueError:
        logger.warning("Injection detector called with an unknown source; fail closed.")
        return InjectionResult(suspicious=True, score=NO_SCORE)
    if threshold == THRESHOLD:
        return detect(text)
    return _check(text, threshold)
