"""S6-06 own tests: HttpxGitHubWriter (the three writes) against the fake GitHub, and its guards."""
import base64

import pytest

from app.github_connector.client import GitHubError
from app.github_connector.writer import HttpxGitHubWriter
from tests import fake_github
from tests.s6_06_impl_helpers import writer

REPO = f"{fake_github.ORG}/payments"
BRANCH = "agent-stack/fix-0123abcd"
BLOB = fake_github.blob_sha("payments", "README.md")
HEAD = fake_github.head_sha("payments")


def test_three_writes_in_order():
    fake = fake_github.FakeGitHub()
    w = writer(fake)
    w.create_branch(REPO, BRANCH, HEAD)
    commit = w.update_file(REPO, "README.md", content=b"# new\n", blob_sha=BLOB, branch=BRANCH, message="m")
    pull = w.open_pull_request(REPO, title="t", head=BRANCH, base="main", body="b")
    assert len(commit) == 40 and pull == {"number": 12, "html_url": f"https://github.com/{fake_github.ORG}/payments/pull/12"}
    assert [(x["method"], x["path"]) for x in fake.writes] == [
        ("POST", f"/repos/{fake_github.ORG}/payments/git/refs"),
        ("PUT", f"/repos/{fake_github.ORG}/payments/contents/README.md"),
        ("POST", f"/repos/{fake_github.ORG}/payments/pulls"),
    ]
    put = fake.writes[1]["json"]
    assert base64.b64decode(put["content"]) == b"# new\n" and put["sha"] == BLOB and put["branch"] == BRANCH
    assert "force" not in fake.writes[0]["json"] and fake.writes[0]["json"]["ref"] == f"refs/heads/{BRANCH}"
    assert fake.branch_files[("payments", BRANCH)]["README.md"] == b"# new\n"
    assert fake_github.FILES["payments"]["README.md"] == "# Payments\nSmall demo service for refunds.\n"


@pytest.mark.parametrize("branch", ["main", "feature/x", "agent-stack/", "agent-stack/a..b", "agent-stack/x.lock",
                                    "agent-stack/ x", "", "../agent-stack/x"])
def test_branch_guard_before_any_request(branch):
    fake = fake_github.FakeGitHub()
    w = writer(fake)
    with pytest.raises(GitHubError) as e:
        w.create_branch(REPO, branch, HEAD)
    assert e.value.code == "invalid_argument"
    with pytest.raises(GitHubError):
        w.update_file(REPO, "README.md", content=b"x", blob_sha=BLOB, branch=branch, message="m")
    with pytest.raises(GitHubError):
        w.open_pull_request(REPO, title="t", head=branch, base="main", body="")
    assert fake.requests == []


def test_other_guards():
    fake = fake_github.FakeGitHub()
    w = writer(fake)
    for bad in ({"path": "../x"}, {"path": "/x"}, {"path": "a//b"}, {"content": "str"}, {"message": " "},
                {"blob_sha": "xyz"}):
        args = {"path": "README.md", "content": b"x", "blob_sha": BLOB, "branch": BRANCH, "message": "m"} | bad
        path = args.pop("path")
        with pytest.raises(GitHubError):
            w.update_file(REPO, path, **args)
    with pytest.raises(GitHubError):
        w.open_pull_request(REPO, title="t", head=BRANCH, base=BRANCH, body="")
    with pytest.raises(GitHubError):
        w.create_branch(REPO, BRANCH, "short")
    with pytest.raises(GitHubError):
        w._write("DELETE", "/x", {})
    with pytest.raises(GitHubError):
        w._write("PATCH", "/x", {})
    assert fake.requests == []


def test_errors_carry_only_codes():
    fake = fake_github.FakeGitHub()
    w = writer(fake)
    w.create_branch(REPO, BRANCH, HEAD)
    with pytest.raises(GitHubError) as e:
        w.create_branch(REPO, BRANCH, HEAD)  # exists
    assert e.value.code == "http_422"
    with pytest.raises(GitHubError) as e:
        w.update_file(REPO, "README.md", content=b"x", blob_sha="0" * 40, branch=BRANCH, message="m")
    assert e.value.code == "http_409"
    fake.fail_writes["pulls"] = 500
    with pytest.raises(GitHubError) as e:
        w.open_pull_request(REPO, title="t", head=BRANCH, base="main", body="")
    assert e.value.code == "http_500"
    assert fake.pulls == []


def test_rate_limit_waits_and_repeats():
    import httpx
    calls = {"n": 0}
    waits = []

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        return httpx.Response(201, json={})

    w = HttpxGitHubWriter(fake_github.TOKEN, waits.append, transport=httpx.MockTransport(handler))
    w.create_branch(REPO, BRANCH, HEAD)
    assert calls["n"] == 2 and waits == [2.0]
    assert "token" not in repr(w).lower() or "<secret>" in repr(w)


def test_connection_error_is_not_repeated():
    import httpx
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        raise httpx.ConnectError("boom")

    w = HttpxGitHubWriter(fake_github.TOKEN, lambda _s: None, transport=httpx.MockTransport(handler))
    with pytest.raises(GitHubError) as e:
        w.create_branch(REPO, BRANCH, HEAD)
    assert e.value.code == "connection_error" and calls["n"] == 1


def test_fake_write_rules():
    fake = fake_github.FakeGitHub()
    import httpx
    c = httpx.Client(transport=fake.transport(), headers={"Authorization": f"Bearer {fake_github.TOKEN}"})
    base = f"https://api.github.com/repos/{fake_github.ORG}/payments"
    assert c.post(f"{base}/git/refs", json={"ref": "refs/heads/main", "sha": HEAD}).status_code == 422
    assert c.put(f"{base}/contents/README.md", json={"branch": "main", "sha": BLOB, "content": ""}).status_code == 422
    assert c.delete(f"{base}/git/refs/heads/x").status_code == 405
    assert c.patch(f"{base}/pulls/1", json={}).status_code == 405
    assert c.post(f"{base}/pulls", json={"head": "nope", "base": "main"}).status_code == 422
    bad = httpx.Client(transport=fake.transport())
    assert bad.post(f"{base}/git/refs", json={"ref": "refs/heads/x", "sha": HEAD}).status_code == 401
    assert fake.branches == {} and fake.pulls == []
