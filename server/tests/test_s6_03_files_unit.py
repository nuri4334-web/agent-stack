"""S6-03 own tests: reading repository files (names, size, content, masking, detector, diff)."""
import pytest

from app import settings
from app.filters import injection
from app.github_connector import files
from app.github_connector.client import HttpxGitHubClient
from tests import fake_github


def fake_client():
    return HttpxGitHubClient(fake_github.TOKEN, lambda _s: None, transport=fake_github.FakeGitHub().transport())


@pytest.mark.parametrize("path", [
    ".env", "config/.env.local", ".ENV.production", "keys/server.pem", "a/b/Server.KEY", "id_rsa", "home/id_rsa.pub",
    "secrets.yaml", "Secrets-prod.json", ".envrc",
])
def test_secret_names(path):
    assert files.skip_reason_by_name(path) == files.SECRET_FILE


@pytest.mark.parametrize("path", ["logo.PNG", "a/b.zip", "lib/x.so", "f.woff2", "db.sqlite", "m.pyc", "x/y.pdf"])
def test_binary_names(path):
    assert files.skip_reason_by_name(path) == files.BINARY


@pytest.mark.parametrize("path", ["README.md", "src/app.py", "environment.md", "my.env.md", "Makefile", "keyboard.py"])
def test_plain_names(path):
    assert files.skip_reason_by_name(path) is None


def test_secret_wins_over_binary():
    assert files.skip_reason_by_name("secrets.zip") == files.SECRET_FILE
    assert files.skip_reason_by_name("server.key.png") == files.BINARY


def test_content_rules():
    assert files.skip_reason_by_content(b"hello\n") is None
    assert files.skip_reason_by_content(b"ab\x00cd") == files.BINARY
    assert files.skip_reason_by_content(b"\xff\xfe\xfa") == files.BINARY
    assert files.skip_reason_by_content("çalış".encode()) is None


def test_read_tree_and_diff():
    client = fake_client()
    head = client.branch_head("acme-test/payments", "main")
    tree = files.read_tree(client, "acme-test/payments", head)
    assert "src/refunds/service.py" in tree and "src" not in tree
    assert all(isinstance(v[0], str) and isinstance(v[1], int) for v in tree.values())
    stored = {p: v[0] for p, v in tree.items()}
    assert files.diff_files(stored, tree) == files.FileDiff([], [], [])
    stored["gone.py"] = "x"
    stored["README.md"] = "old"
    del stored["tests/test_charge.py"]
    diff = files.diff_files(stored, tree)
    assert diff.new == ["tests/test_charge.py"] and diff.changed == ["README.md"] and diff.deleted == ["gone.py"]


def _read(monkeypatch, repo_files, path, **settings_values):
    monkeypatch.setitem(fake_github.FILES, "payments", repo_files)
    for name, value in settings_values.items():
        monkeypatch.setattr(settings, name, value)
    client = fake_client()
    head = client.branch_head("acme-test/payments", "main")
    sha, size = files.read_tree(client, "acme-test/payments", head)[path]
    return files.read_file(client, "acme-test/payments", path, sha, size)


def test_text_is_masked_and_checked(monkeypatch):
    secret = "AKIAEXAMPLE000000000"
    row = _read(monkeypatch, {"a.py": f"KEY = '{secret}'\nprint('hi')\n"}, "a.py")
    assert row.skipped is None and row.is_suspicious == 0
    assert secret not in row.clean_text and "[REDACTED]" in row.clean_text
    assert secret not in row.secret_counts and row.secret_counts != "{}"


def test_skipped_files_are_not_fetched(monkeypatch):
    class Spy:
        def blob(self, *a):
            raise AssertionError("blob fetched")
    row = files.read_file(Spy(), "acme-test/payments", ".env", "a" * 40, 10)
    assert (row.skipped, row.clean_text, row.secret_counts, row.is_suspicious) == ("secret_file", None, "{}", None)
    row = files.read_file(Spy(), "acme-test/payments", "big.txt", "a" * 40, settings.REPO_FILE_MAX_BYTES + 1)
    assert row.skipped == "too_large"


def test_binary_by_content_and_too_large_after_read(monkeypatch):
    row = _read(monkeypatch, {"data.txt": b"abc\x00def"}, "data.txt")
    assert row.skipped == "binary" and row.clean_text is None
    row = _read(monkeypatch, {"big.txt": "x" * 50}, "big.txt", REPO_FILE_MAX_BYTES=10)
    assert row.skipped == "too_large"


def test_detector_failure_is_suspicious(monkeypatch):
    def broken(text, source=None):
        return injection.InjectionResult(suspicious=True, score=-1.0)
    monkeypatch.setattr(injection, "check", broken)
    row = _read(monkeypatch, {"a.py": "print(1)\n"}, "a.py")
    assert row.skipped is None and row.is_suspicious == 1
