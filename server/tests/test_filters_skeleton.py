"""S3-01: the filter skeleton has the shared signatures and its empty bodies change nothing."""
import ast
import dataclasses
import re
from pathlib import Path

import pytest

from app.filters import api, injection, names, output, personal, secrets
from app.filters.types import KINDS, NAME_KIND, PERSONAL_KINDS, SECRET_KINDS as SENSITIVE_KINDS, FilterResult, Span

FILTERS_DIR = Path(api.__file__).parent
TEXT = "Deniz Aydın: deploy failed, ali@example.com"


def test_kinds_are_the_shared_list():
    assert SENSITIVE_KINDS == (
        "slack_token", "github_token", "aws_key", "google_key", "openai_key", "anthropic_key",
        "private_key", "env_secret", "db_password", "bearer_token", "stripe_key",  # S7-04
    )
    assert PERSONAL_KINDS == ("email", "phone", "tckn", "iban", "card")
    assert NAME_KIND == "person"
    assert len(KINDS) == len(set(KINDS)) == 17


def test_span_has_no_value_field():
    assert [f.name for f in dataclasses.fields(Span)] == ["start", "end", "kind", "confidence"]


@pytest.mark.parametrize("start, end, kind, confidence", [
    (3, 3, "email", "certain"),
    (-1, 2, "email", "certain"),
    (0, 2, "password", "certain"),
    (0, 2, "email", "weak"),
])
def test_span_rejects_invalid_values(start, end, kind, confidence):
    with pytest.raises(ValueError):
        Span(start, end, kind, confidence)


def test_filter_result_masked_is_the_sum_of_counts():
    assert FilterResult("x", {"slack_token": 2, "email": 1}).masked == 3
    empty = FilterResult("x")
    assert (empty.counts, empty.alarm, empty.masked) == ({}, False, 0)


def test_rule_skeletons_find_nothing():
    assert secrets.find_secrets(TEXT) == []


def test_personal_and_name_rules_return_shared_spans():
    # S3-07 filled these two rules; their own tests are test_filters_personal.py and test_filters_names.py.
    assert [(s.kind, s.confidence) for s in personal.find_personal(TEXT)] == [("email", "certain")]
    assert [(s.kind, s.start, s.end) for s in names.find_names(TEXT, ["Deniz Aydın"])] == [("person", 0, 11)]


def test_mask_secrets_skeleton_returns_the_text_unchanged():
    assert api.mask_secrets(TEXT) == FilterResult(TEXT, {}, False)


def test_vault_masks_and_restores_the_sample_text():
    # S3-12 filled the Vault body; its own tests are test_vault.py.
    vault = api.Vault()
    masked = vault.mask(TEXT, ["Deniz Aydın"])
    assert masked == FilterResult("PERSON_1: deploy failed, EMAIL_1", {"email": 1, "person": 1}, False)
    assert vault.restore(masked.text) == TEXT
    assert vault.restore(TEXT) == TEXT


def test_detect_keeps_the_shared_result_and_fails_closed_without_a_model(monkeypatch):
    # S3-10 filled the detector; its own tests are test_filters_injection.py.
    def missing():
        raise OSError("model not in the local cache")

    injection._reset_for_tests()
    monkeypatch.setattr(injection, "_loader", missing)
    try:
        assert injection.detect(TEXT) == injection.InjectionResult(suspicious=True, score=injection.NO_SCORE)
    finally:
        injection._reset_for_tests()


def test_clean_answer_skeleton_returns_the_text_unchanged():
    assert output.clean_answer(TEXT) == output.OutputResult(TEXT, 0, 0, {})


# Rule files must be pure: no database, network, clock or settings.
_FORBIDDEN = ("sqlite3", "socket", "http", "urllib", "requests", "httpx", "app.settings", "app.database", "time")


def _imported_modules(path: Path) -> set[str]:
    modules = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            prefix = "." * node.level + (node.module or "")
            modules.add(prefix)
            modules.update(f"{prefix}{'.' if node.module else ''}{alias.name}"
                           for alias in node.names if node.level)
    return modules


def test_relative_import_helper_distinguishes_siblings_from_parents(tmp_path):
    source = tmp_path / "imports.py"
    source.write_text("from . import injection\nfrom .. import settings\n", encoding="utf-8")
    modules = _imported_modules(source)
    assert ".injection" in modules
    assert "..injection" not in modules
    assert "..settings" in modules


# S5-13: detector_measure.py is a command, not a rule file: it writes its result row to detector_measurements
# (counts only), so it reads the database setting. Its text-free output is tested in test_s5_13_acceptance.py.
_COMMAND_FILES = {"detector_measure.py"}


@pytest.mark.parametrize(
    "path", sorted(p for p in FILTERS_DIR.glob("*.py") if p.name not in _COMMAND_FILES), ids=lambda p: p.name,
)
def test_filter_files_use_no_database_network_or_settings(path):
    for module in _imported_modules(path):
        name = module.lstrip(".")
        for forbidden in _FORBIDDEN:
            assert not (name == forbidden or name.startswith(forbidden + ".")), f"{path.name} imports {module}"
        assert not module.startswith(".."), f"{path.name} imports outside the filters package: {module}"


def test_filter_package_does_not_shadow_the_standard_library():
    import secrets as std_secrets
    import types as std_types

    assert hasattr(std_secrets, "token_bytes")
    assert hasattr(std_types, "SimpleNamespace")


# Invisible characters are written as escapes (\\u200b), never raw: a raw direction mark is flagged by GitHub as
# hidden bidirectional Unicode, and an editor that silently removes it would break normalize.
_RAW_INVISIBLE = re.compile("[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\ufeff]")
_SOURCES = sorted(FILTERS_DIR.glob("*.py")) + sorted((FILTERS_DIR.parents[1] / "tests").glob("test_filters_*.py"))


@pytest.mark.parametrize("path", _SOURCES, ids=lambda p: p.name)
def test_no_raw_invisible_characters_in_filter_sources(path):
    lines = [i for i, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
             if _RAW_INVISIBLE.search(line)]
    assert lines == [], f"{path.name}: raw invisible characters on lines {lines}; write them as \\uXXXX escapes"
