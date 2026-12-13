"""S6-06 own tests: the risk rules, has_placeholder, bug words, the answer parser."""
import pytest

from app.assistant import code_fix, risk


@pytest.mark.parametrize("text", ["[REDACTED]", "x PERSON_1 y", "EMAIL_12", "a IBAN_3", "CARD_7", "TCKN_1", "PHONE_2"])
def test_placeholders_found(text):
    assert risk.has_placeholder(text)


@pytest.mark.parametrize("text", ["", "person_1", "PERSON_", "REDACTED", "plain code"])
def test_no_placeholder(text):
    assert not risk.has_placeholder(text)


@pytest.mark.parametrize("path", [
    ".github/workflows/ci.yml", "config/app.py", "src/config/db.py", "a/.github/x.yml", "requirements.txt",
    "requirements-dev.txt", "pyproject.toml", "web/package.json", "package-lock.json", "Dockerfile", "x/Dockerfile",
    "poetry.lock", ".env", ".env.local", "k.pem", "id.key", "secrets.py", "SECRETS.json", "Config/App.py",
])
def test_risky_paths(path):
    assert risk.path_is_risky(path)


@pytest.mark.parametrize("path", ["src/refunds/service.py", "README.md", "src/configuration.py", "docs/github.md"])
def test_plain_paths(path):
    assert not risk.path_is_risky(path)


@pytest.mark.parametrize("added", [
    "import os", "  from x import y", "x = require('a')", "u = 'http://x'", "requests.get(a)", "httpx.get(a)",
    "urllib.parse", "socket.socket()", "subprocess.run(a)", "os.system(a)", "eval(a)", "exec(a)", "fetch(a)",
    "child_process.exec",
])
def test_risky_added_lines(added):
    assert risk.risk_reason("a.py", "x = 1", f"x = 1\n{added}", "x = 1\n") == risk.RISKY_CHANGE


def test_existing_risky_line_is_not_added():
    old = "import os\nx = 1"
    assert risk.risk_reason("a.py", old, "import os\nx = 2", old) is None


def test_long_change_and_plain_change():
    old = "\n".join(f"l{i}" for i in range(41))
    assert risk.risk_reason("a.py", old, "x", old) == risk.RISKY_CHANGE
    old40 = "\n".join(f"l{i}" for i in range(40))
    assert risk.risk_reason("a.py", old40, "x", old40) is None
    assert risk.risk_reason("a.py", "a\n", "b\n", "a\n") is None


def test_redacted_line_touched():
    stored = "a = 1\nkey = '[REDACTED]'\nb = 2\n"
    assert risk.risk_reason("a.py", "key = 'x'", "key = 'y'", stored.replace("[REDACTED]", "x")) is None
    assert risk.risk_reason("a.py", "key = '[REDACTED]'", "key = 'y'", stored) == risk.RISKY_CHANGE
    assert risk.risk_reason("a.py", "= '[RED", "= 'y", stored) == risk.RISKY_CHANGE  # part of the line
    assert risk.risk_reason("a.py", "a = 1\n", "a = 2\n", stored) is None  # the next line is not covered
    assert risk.risk_reason("src/.github/x", "a", "b", "a") == risk.RISKY_CHANGE


def test_occurrences_counts_overlaps():
    assert risk.occurrences("aaa", "aa") == 2
    assert risk.occurrences("abc", "x") == 0
    assert risk.occurrences("abc", "") == 0


@pytest.mark.parametrize("text", [
    "It fails on refund", "ERROR in log", "a 500 page", "Crash!", "bug", "Traceback (most recent)", "HATA var",
    "patlıyor bu", "ÇÖKÜYOR", "it is FAILING", "exception thrown",
])
def test_bug_words(text):
    assert code_fix.is_bug_report(text)


@pytest.mark.parametrize("text", ["all fine", "debugging", "errors", "5000 items", "failed", "assistant, fix refunds"])
def test_not_bug_words(text):
    assert not code_fix.is_bug_report(text)


def test_parse_fix_answer():
    p = code_fix.parse_fix_answer
    ok = '{"explanation": " why ", "old": "a", "new": "b"}'
    assert p(ok, None) == code_fix.FixAnswer("why", "a", "b")
    assert p("```json\n" + ok + "\n```", None) == code_fix.FixAnswer("why", "a", "b")
    assert p("```\n" + ok + "\n```", None) == code_fix.FixAnswer("why", "a", "b")
    assert p('{"explanation": "w", "old": "a", "new": ""}', None).new == ""
    for bad in ["", "not json", "[]", '{"explanation": "w", "old": "a"}',
                '{"explanation": "w", "old": "a", "new": "b", "x": 1}',
                '{"explanation": "w", "old": "", "new": "b"}', '{"explanation": "w", "old": "a", "new": "a"}',
                '{"explanation": "  ", "old": "a", "new": "b"}', '{"explanation": 1, "old": "a", "new": "b"}',
                '{"explanation": "w", "old": "a", "new": null}']:
        assert p(bad, None) is None
    assert p(None, None) is None
    framed = '<<<msg-abcd>>>\n{"explanation": "w", "old": "a", "new": "b"}\n<<</msg-abcd>>>'
    assert p(framed, "abcd") == code_fix.FixAnswer("w", "a", "b")
