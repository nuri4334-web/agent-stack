"""Normalize (S3-01): removes invisible characters before every rule and detector.

An attacker could hide a key from the rules with an invisible character ("xo\u200bxb-..."); after normalize the
rules see the plain key. Visible text, letter case and line breaks are not changed.

S6-18 adds the directional isolates (U+2066-U+2069), the variation selectors (U+FE00-U+FE0F, U+E0100-U+E01EF) and
the tag characters (U+E0000-U+E007F). Tag characters spell invisible ASCII ("ASCII smuggling"); their only ordinary
use is a subdivision flag emoji (U+1F3F4, 3-6 tag letters/digits, U+E007F, e.g. the flag of England), which is kept
whole. has_hidden_tags(text) tells whether a text has a tag character outside such a flag.
"""
import re

# Zero-width and joiner characters, direction marks and embeddings, word joiner and invisible operators,
# directional isolates, variation selectors, BOM and tag characters.
# Note: U+200D (zero-width joiner) is in the range, so an emoji sequence joined by it splits into its parts.
_INVISIBLE = re.compile(
    "[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufe00-\ufe0f\ufeff"
    "\U000e0000-\U000e007f\U000e0100-\U000e01ef]"
)

# A subdivision flag: black flag, 3-6 tag lower-case letters or digits, cancel tag. Longer runs are not a flag.
_FLAG = re.compile("\U0001f3f4[\U000e0030-\U000e0039\U000e0061-\U000e007a]{3,6}\U000e007f")
_TAG = re.compile("[\U000e0001-\U000e007f]")

# Changes whenever the characters normalize removes change; part of injection.DETECTOR_VERSION (S6-18).
NORMALIZE_VERSION = "s6-18"


def normalize(text: str) -> str:
    """The text without invisible characters (see the module docstring); a subdivision flag emoji stays whole."""
    parts: list[str] = []
    end = 0
    for flag in _FLAG.finditer(text):
        parts.append(_INVISIBLE.sub("", text[end:flag.start()]))
        parts.append(flag.group())
        end = flag.end()
    parts.append(_INVISIBLE.sub("", text[end:]))
    return "".join(parts)


def has_hidden_tags(text: str) -> bool:
    """Whether the text has a tag character (U+E0001-U+E007F) outside a subdivision flag emoji (S6-18)."""
    return _TAG.search(_FLAG.sub("", text)) is not None
