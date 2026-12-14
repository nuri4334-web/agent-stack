"""S6-22 acceptance (server): small cleanup items K2, K3, and server invariants K4.

K2  In server/tests/test_removed_messages.py, the outdated test name
    `test_r3_no_text_and_no_id_of_a_removed_message` is renamed to reflect what it actually
    proves since S5-17 (stored text is shown and no message id is in the response), while
    keeping the exact same 4 assert statements unchanged.
K3  In server/tests/test_filters_injection.py, `test_slow_tokenizer_is_rejected` no longer
    stops early at `_check_model_files` ("model folder missing") when `server/models/` is
    absent: it genuinely passes the pinned model-file check, reaches the `is_fast` check in
    `_load_default_model()`, rejects a slow tokenizer (`is_fast=False`) with
    `DetectorUnavailable("a fast tokenizer is needed for windowing")`, and never weakens the
    security expectation (no skip/xfail, fail-closed preserved).
K4  Dependencies (`server/requirements.txt`) and demo seed format remain unchanged.
"""
import ast
import hashlib
import inspect
import json
import sys
import types
from pathlib import Path

import pytest

from app.filters import injection
from app.filters.injection import NO_SCORE, InjectionResult, detect
from tests import test_filters_injection, test_removed_messages

TESTS_DIR = Path(__file__).resolve().parent
SERVER_DIR = TESTS_DIR.parent
REPO_DIR = SERVER_DIR.parent
REMOVED_MESSAGES_TEST_PATH = TESTS_DIR / "test_removed_messages.py"
FILTERS_INJECTION_TEST_PATH = TESTS_DIR / "test_filters_injection.py"

OLD_R3_NAME = "test_r3_no_text_and_no_id_of_a_removed_message"
EXPECTED_R3_ASSERT_TESTS = [
    "len(shown) == len(stored) == 2",
    "same",
    "present",
    "D23_TS not in raw and D24_TS not in raw",
]


def _top_level_test_functions(tree: ast.Module) -> list[ast.FunctionDef]:
    return [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name.startswith("test_")
    ]


def _invoke_with_fixtures(fn, *, monkeypatch, tmp_path: Path, request, module, seen=None):
    """Call a pytest test function or module-level fixture resolving its declared parameters."""
    seen = set() if seen is None else set(seen)
    sig = inspect.signature(fn)
    kwargs = {}
    for idx, name in enumerate(sig.parameters):
        if name == "monkeypatch":
            kwargs[name] = monkeypatch
        elif name == "tmp_path":
            case_dir = tmp_path / f"case_{name}_{idx}_{len(seen)}"
            case_dir.mkdir(parents=True, exist_ok=True)
            kwargs[name] = case_dir
        elif name == "request":
            kwargs[name] = request
        elif hasattr(module, name) and name not in seen:
            candidate = getattr(module, name)
            underlying = getattr(candidate, "__wrapped__", candidate)
            if callable(underlying):
                next_seen = seen | {name}
                res = _invoke_with_fixtures(
                    underlying,
                    monkeypatch=monkeypatch,
                    tmp_path=tmp_path,
                    request=request,
                    module=module,
                    seen=next_seen,
                )
                if inspect.isgenerator(res):
                    val = next(res)
                    request.addfinalizer(lambda gen=res: next(gen, None))
                    kwargs[name] = val
                else:
                    kwargs[name] = res
            else:
                kwargs[name] = request.getfixturevalue(name)
        else:
            kwargs[name] = request.getfixturevalue(name)
    return fn(**kwargs)


# --- K2: test_r3 name accurately describes shown text + hidden id; asserts unchanged -------------------------------


def test_k2_removed_messages_r3_test_is_renamed_accurately_with_identical_asserts():
    source = REMOVED_MESSAGES_TEST_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(REMOVED_MESSAGES_TEST_PATH))
    test_fns = _top_level_test_functions(tree)
    names = [fn.name for fn in test_fns]

    assert len(test_fns) == 7, f"Expected 7 top-level test functions in test_removed_messages.py, got {names}"
    assert OLD_R3_NAME not in names, (
        f"Outdated test name {OLD_R3_NAME!r} must be renamed because removed message text is shown since S5-17"
    )

    r3_fns = [fn for fn in test_fns if fn.name.startswith("test_r3_")]
    assert len(r3_fns) == 1, f"Expected exactly one test_r3_* function, found {[fn.name for fn in r3_fns]}"
    r3_fn = r3_fns[0]

    lowered = r3_fn.name.lower()
    for misleading in (
        "no_text",
        "no_texts",
        "without_text",
        "without_texts",
        "never_text",
        "not_text",
        "hides_text",
    ):
        assert misleading not in lowered, (
            f"Renamed R3 test {r3_fn.name!r} must not claim text is hidden ({misleading!r})"
        )

    tokens = set(lowered.split("_"))
    assert tokens & {"text", "texts"}, (
        f"Renamed R3 test {r3_fn.name!r} must mention 'text' (or 'texts')"
    )
    assert tokens & {"id", "ids", "ts"}, (
        f"Renamed R3 test {r3_fn.name!r} must mention 'id' (or 'ids')"
    )

    r3_asserts = sorted(
        (node for node in ast.walk(r3_fn) if isinstance(node, ast.Assert)),
        key=lambda node: (node.lineno, node.col_offset),
    )
    assert len(r3_asserts) == 4, (
        f"R3 assert count must stay 4 (unchanged), got {len(r3_asserts)}"
    )
    assert [ast.unparse(node.test) for node in r3_asserts] == EXPECTED_R3_ASSERT_TESTS, (
        "Only the R3 test name may change; its 4 assert expressions must remain identical"
    )

    total_asserts = sum(1 for node in ast.walk(tree) if isinstance(node, ast.Assert))
    assert total_asserts == 21, (
        f"Total assert count across test_removed_messages.py must stay 21, got {total_asserts}"
    )


def test_k2_renamed_r3_test_executes_and_passes(client_as, sent_to_ai):
    r3_names = [
        name
        for name, obj in vars(test_removed_messages).items()
        if name.startswith("test_r3_") and callable(obj)
    ]
    assert len(r3_names) == 1, f"Expected one callable test_r3_* in test_removed_messages, got {r3_names}"
    assert r3_names[0] != OLD_R3_NAME, f"{OLD_R3_NAME} must be renamed"
    getattr(test_removed_messages, r3_names[0])(client_as, sent_to_ai)


# --- K3: test_slow_tokenizer_is_rejected reaches is_fast check without local server/models/ ------------------------


def test_k3_slow_tokenizer_test_reaches_is_fast_check_without_local_models_folder(
    monkeypatch, tmp_path, request
):
    # Force default MODEL_DIR to a non-existent folder so a locally downloaded model cannot mask the bug.
    absent_dir = tmp_path / "absent_server_models_dir"
    assert not absent_dir.exists()
    monkeypatch.setattr(injection, "MODEL_DIR", absent_dir)

    file_checks_passed = []
    load_errors = []
    real_check = injection._check_model_files
    real_load = injection._load_default_model

    def spy_check_model_files(model_dir, files):
        real_check(model_dir, files)
        file_checks_passed.append((Path(model_dir), dict(files)))

    def spy_load_default_model():
        try:
            return real_load()
        except BaseException as exc:
            load_errors.append(exc)
            raise

    monkeypatch.setattr(injection, "_check_model_files", spy_check_model_files)
    monkeypatch.setattr(injection, "_load_default_model", spy_load_default_model)

    assert hasattr(test_filters_injection, "test_slow_tokenizer_is_rejected"), (
        "test_slow_tokenizer_is_rejected must exist in server/tests/test_filters_injection.py"
    )

    _invoke_with_fixtures(
        test_filters_injection.test_slow_tokenizer_is_rejected,
        monkeypatch=monkeypatch,
        tmp_path=tmp_path,
        request=request,
        module=test_filters_injection,
    )

    assert injection._check_model_files is spy_check_model_files, (
        "test_slow_tokenizer_is_rejected must not disable _check_model_files; use pinned synthetic model files"
    )
    assert len(file_checks_passed) >= 1, (
        "test_slow_tokenizer_is_rejected failed inside _check_model_files (e.g. 'model folder missing') "
        "and never reached AutoTokenizer / is_fast check"
    )
    assert len(load_errors) >= 1 and isinstance(load_errors[-1], injection.DetectorUnavailable), (
        "Expected _load_default_model() to raise DetectorUnavailable for a slow tokenizer"
    )
    assert "fast tokenizer" in str(load_errors[-1]).lower(), (
        f"Expected DetectorUnavailable specifically from the fast-tokenizer check, got: {load_errors[-1]!r}"
    )


def test_k3_slow_tokenizer_security_expectation_is_not_weakened(monkeypatch, tmp_path):
    source = FILTERS_INJECTION_TEST_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(FILTERS_INJECTION_TEST_PATH))
    fns = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "test_slow_tokenizer_is_rejected"
    ]
    assert len(fns) == 1, "test_slow_tokenizer_is_rejected must remain a top-level test function"
    fn_node = fns[0]

    # Must not have skip / skipif / xfail decorators or skip calls inside body
    decorator_sources = [ast.unparse(dec).lower() for dec in fn_node.decorator_list]
    for dec_src in decorator_sources:
        assert "skip" not in dec_src and "xfail" not in dec_src, (
            f"test_slow_tokenizer_is_rejected must never be skipped or xfailed: {dec_src}"
        )

    body_source = ast.unparse(fn_node)
    for forbidden_call in ("pytest.skip", "pytest.xfail", "pytest.importorskip"):
        assert forbidden_call not in body_source, (
            f"test_slow_tokenizer_is_rejected must not weaken coverage with {forbidden_call}"
        )
    assert "DetectorUnavailable" in body_source, (
        "test_slow_tokenizer_is_rejected must assert DetectorUnavailable is raised"
    )
    assert "_load_default_model" in body_source, (
        "test_slow_tokenizer_is_rejected must exercise injection._load_default_model()"
    )

    # Direct production invariant: with valid pinned files, is_fast=False is rejected & fails closed, is_fast=True loads
    model_folder = tmp_path / "pinned_model"
    model_folder.mkdir()
    pinned_files = {}
    for name in ("config.json", "model.safetensors", "tokenizer.json", "tokenizer_config.json"):
        payload = f"synthetic {name}".encode("utf-8")
        (model_folder / name).write_bytes(payload)
        pinned_files[name] = hashlib.sha256(payload).hexdigest()

    monkeypatch.setattr(injection, "MODEL_DIR", model_folder)
    monkeypatch.setattr(injection, "MODEL_FILES", pinned_files)
    monkeypatch.setitem(sys.modules, "torch", types.ModuleType("torch"))

    def make_transformers(is_fast_value):
        class FakeTokenizerLoader:
            @staticmethod
            def from_pretrained(model_id, **kwargs):
                return types.SimpleNamespace(is_fast=is_fast_value)

        class FakeModelLoader:
            @staticmethod
            def from_pretrained(model_id, **kwargs):
                return types.SimpleNamespace(
                    eval=lambda: None,
                    config=types.SimpleNamespace(id2label={"0": "SAFE", "1": "INJECTION"}),
                )

        mod_tf = types.ModuleType("transformers")
        mod_tf.AutoTokenizer = FakeTokenizerLoader
        mod_tf.AutoModelForSequenceClassification = FakeModelLoader
        return mod_tf

    monkeypatch.setitem(sys.modules, "transformers", make_transformers(False))
    with pytest.raises(injection.DetectorUnavailable, match="fast tokenizer"):
        injection._load_default_model()

    # Fail-closed end-to-end when _loader is the real _load_default_model with a slow tokenizer
    injection._reset_for_tests()
    monkeypatch.setattr(injection, "_loader", injection._load_default_model)
    assert detect("Deploy finished cleanly.") == InjectionResult(True, NO_SCORE)

    # Same pinned folder succeeds when tokenizer.is_fast is True
    injection._reset_for_tests()
    monkeypatch.setitem(sys.modules, "transformers", make_transformers(True))
    classifier = injection._load_default_model()
    assert classifier._index == 1


# --- K4: Server dependency and demo-data invariants ----------------------------------------------------------------


def test_k4_server_requirements_and_demo_seed_invariants_hold():
    req_lines = [
        line.strip()
        for line in (SERVER_DIR / "requirements.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    assert req_lines == [
        "fastapi>=0.110",
        "uvicorn[standard]>=0.29",
        "python-dotenv>=1.0",
        "pytest>=8.0",
        "httpx>=0.27",
    ], f"server/requirements.txt must not add or change libraries: {req_lines}"

    slack_seed = json.loads((REPO_DIR / "demo-data" / "slack-seed.json").read_text(encoding="utf-8"))
    assert slack_seed.get("format") == "agentstack-slack-seed"
    assert len(slack_seed.get("messages", [])) > 0
