"""S6-01: the read-only GitHub client and the fake GitHub (implementer's own tests)."""
import base64
import re
from pathlib import Path

import httpx
import pytest

from app.github_connector import client as client_module
from app.github_connector.client import GitHubError, HttpxGitHubClient, permission_of
from tests import fake_github as fg

PAYMENTS = "acme-test/payments"
SHA = "a" * 40


def make(fake: fg.FakeGitHub | None = None, sleeps: list | None = None, **kwargs) -> tuple[HttpxGitHubClient, fg.FakeGitHub]:
    fake = fake or fg.FakeGitHub()
    sleeps = sleeps if sleeps is not None else []
    return HttpxGitHubClient(fg.TOKEN, sleeps.append, transport=fake.transport(), **kwargs), fake


def scripted(responses: list, sleeps: list | None = None, **kwargs):
    """A client whose transport answers with the given responses in order (or raises an exception)."""
    seen: list[httpx.Request] = []
    queue = list(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    sleeps = sleeps if sleeps is not None else []
    return HttpxGitHubClient("tok-EXAMPLE", sleeps.append, transport=httpx.MockTransport(handler), **kwargs), seen


# -- the fake and the happy paths ---------------------------------------------------------------------------------
def test_reads_against_the_fake():
    client, fake = make(fg.FakeGitHub(page_size=2))
    assert [r["full_name"] for r in client.org_repos(fg.ORG)] == [f"acme-test/{n}" for _, n in fg.REPOS]
    assert len(fake.requests) == 2  # 3 repositories, 2 per page
    assert client.repo("5002")["name"] == "infra"
    head = client.branch_head(PAYMENTS, "main")
    assert head == fg.head_sha("payments")
    tree = client.tree(PAYMENTS, head)
    readme = next(e for e in tree if e["path"] == "README.md")
    assert client.blob(PAYMENTS, readme["sha"]) == fg.FILES["payments"]["README.md"].encode()
    assert {e["type"] for e in client.tree(PAYMENTS, head, recursive=False)} == {"blob", "tree"}
    assert client.path_last_commit_author(PAYMENTS, "src/refunds/service.py") == "7002"
    assert client.path_last_commit_author(PAYMENTS, "README.md") is None
    assert client.path_last_commit_author(PAYMENTS, "no/such/file.py") is None


def test_collaborators_and_permission():
    client, _ = make(fg.FakeGitHub(page_size=1))
    people = client.collaborators(PAYMENTS)
    assert {(p["id"], p["login"], p["permission"]) for p in people} == {
        ("7001", "ali-dev", "admin"), ("7002", "ayse-dev", "write"), ("7003", "mert-ops", "read"),
        ("7005", "outside-guest", "triage"),
    }
    assert all(isinstance(p["id"], str) and p["id"].isdigit() for p in people)
    assert client.collaborator_permission("acme-test/infra", "ayse-dev") == "maintain"
    assert client.collaborator_permission("acme-test/infra", "deniz-hr") == "none"


def test_headers_and_token_only_in_the_header():
    client, fake = make()
    client.org_repos(fg.ORG)
    client.collaborator_permission(PAYMENTS, "ali-dev")
    for request in fake.requests:
        assert request.headers["Authorization"] == f"Bearer {fg.TOKEN}"
        assert request.headers["Accept"] == "application/vnd.github+json"
        assert request.headers["X-GitHub-Api-Version"] == "2022-11-28"
        assert request.method == "GET" and not request.content
        assert fg.TOKEN not in str(request.url)
    assert fg.TOKEN not in repr(client)


def test_wrong_token_is_an_error_without_the_token():
    fake = fg.FakeGitHub()
    client = HttpxGitHubClient("wrong-EXAMPLE", lambda s: None, transport=fake.transport())
    with pytest.raises(GitHubError) as info:
        client.org_repos(fg.ORG)
    assert str(info.value) == "http_401" and "wrong-EXAMPLE" not in repr(info.value)


# -- errors ---------------------------------------------------------------------------------------------------------
class _NoRead(httpx.SyncByteStream):
    def __iter__(self):
        raise AssertionError("the body of an error answer was read")
        yield b""


def test_error_body_is_never_read():
    client, _ = scripted([httpx.Response(500, stream=_NoRead())])
    with pytest.raises(GitHubError) as info:
        client.repo("5001")
    assert info.value.code == "http_500"


def test_connection_error_is_not_chained():
    client, _ = scripted([httpx.ConnectError("boom with https://x?token=SECRET-EXAMPLE")])
    with pytest.raises(GitHubError) as info:
        client.repo("5001")
    assert str(info.value) == "connection_error"
    assert info.value.__cause__ is None and info.value.__suppress_context__
    assert "SECRET" not in repr(info.value)


def test_invalid_response_shapes():
    for body in ([], "text", {"commit": {}}, {"commit": {"sha": "xyz"}}):
        client, _ = scripted([httpx.Response(200, json=body)])
        with pytest.raises(GitHubError) as info:
            client.branch_head(PAYMENTS, "main")
        assert info.value.code == "invalid_response"
    client, _ = scripted([httpx.Response(200, content=b"not json")])
    with pytest.raises(GitHubError) as info:
        client.repo("5001")
    assert info.value.code == "invalid_response"
    client, _ = scripted([httpx.Response(200, json={"a": 1})])
    with pytest.raises(GitHubError):
        client.org_repos(fg.ORG)  # a list was expected


def test_truncated_tree_is_an_error():
    client, _ = scripted([httpx.Response(200, json={"tree": [], "truncated": True})])
    with pytest.raises(GitHubError) as info:
        client.tree(PAYMENTS, SHA)
    assert info.value.code == "tree_truncated"


def test_blob_must_be_base64():
    client, _ = scripted([httpx.Response(200, json={"content": "hello", "encoding": "utf-8"})])
    with pytest.raises(GitHubError):
        client.blob(PAYMENTS, SHA)
    raw = b"\x00\x01binary"
    client, _ = scripted([httpx.Response(200, json={"content": base64.b64encode(raw).decode(), "encoding": "base64"})])
    assert client.blob(PAYMENTS, SHA) == raw


def test_arguments_are_checked_before_any_request():
    client, seen = scripted([])
    calls = [
        lambda: client.org_repos("bad org/x"), lambda: client.repo("12a"), lambda: client.repo("../5001"),
        lambda: client.branch_head("no-slash", "main"), lambda: client.branch_head(PAYMENTS, "a..b"),
        lambda: client.branch_head(PAYMENTS, "a?b"), lambda: client.tree(PAYMENTS, "abc"),
        lambda: client.tree("a/b/c", SHA), lambda: client.blob(PAYMENTS, "Z" * 40),
        lambda: client.collaborators("../x"), lambda: client.collaborator_permission(PAYMENTS, "a/b"),
        lambda: client.path_last_commit_author(PAYMENTS, ""), lambda: client.path_last_commit_author(PAYMENTS, "a\nb"),
        lambda: client.repo(5001),
    ]
    for call in calls:
        with pytest.raises(GitHubError) as info:
            call()
        assert info.value.code == "invalid_argument"
    assert seen == []


# -- paging ---------------------------------------------------------------------------------------------------------
def test_page_limit():
    def page(n):
        return httpx.Response(200, json=[{"id": n}], headers={"Link": f'<https://api.github.com/orgs/o/repos?page={n + 1}>; rel="next"'})

    client, seen = scripted([page(1), page(2), page(3)], max_pages=3)
    with pytest.raises(GitHubError) as info:
        client.org_repos("o")
    assert info.value.code == "page_limit" and len(seen) == 3


def test_last_allowed_page_is_not_a_limit_error():
    client, seen = scripted([
        httpx.Response(200, json=[{"id": 1}], headers={"Link": '<https://api.github.com/orgs/o/repos?page=2>; rel="next"'}),
        httpx.Response(200, json=[{"id": 2}]),
    ], max_pages=2)
    assert [r["id"] for r in client.org_repos("o")] == [1, 2]
    assert seen[0].url.params["per_page"] == "100"


def test_next_link_to_another_host_is_refused():
    client, seen = scripted([
        httpx.Response(200, json=[{"id": 1}], headers={"Link": '<https://evil.example/x?page=2>; rel="next"'}),
    ])
    with pytest.raises(GitHubError) as info:
        client.org_repos("o")
    assert info.value.code == "invalid_response" and len(seen) == 1


# -- rate limit -----------------------------------------------------------------------------------------------------
def test_429_waits_with_retry_after_and_repeats():
    sleeps: list[float] = []
    client, seen = scripted([
        httpx.Response(429, headers={"Retry-After": "7"}), httpx.Response(200, json={"id": 1}),
    ], sleeps)
    assert client.repo("5001") == {"id": 1}
    assert sleeps == [7.0] and len(seen) == 2


def test_wait_is_clamped_and_rate_limited_after_max_attempts():
    sleeps: list[float] = []
    client, seen = scripted([httpx.Response(429, headers={"Retry-After": "100000"})] * 3, sleeps)
    with pytest.raises(GitHubError) as info:
        client.repo("5001")
    assert info.value.code == "rate_limited" and len(seen) == 3
    assert sleeps == [60.0, 60.0]  # no wait after the last attempt


def test_403_with_no_calls_left_uses_reset_then_default():
    sleeps: list[float] = []
    reset = str(int(client_module.time.time()) + 20)
    client, _ = scripted([
        httpx.Response(403, headers={"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": reset}),
        httpx.Response(403, headers={"X-RateLimit-Remaining": "0", "Retry-After": "-3"}),
        httpx.Response(200, json={}),
    ], sleeps)
    client.repo("5001")
    assert 15 <= sleeps[0] <= 20 and sleeps[1] == 5.0


def test_other_403_is_not_waited_for():
    sleeps: list[float] = []
    client, seen = scripted([httpx.Response(403, headers={"X-RateLimit-Remaining": "12"})], sleeps)
    with pytest.raises(GitHubError) as info:
        client.repo("5001")
    assert info.value.code == "http_403" and sleeps == [] and len(seen) == 1


@pytest.mark.parametrize("value", ["abc", "nan", "inf", "-1", ""])
def test_invalid_retry_after_gives_the_default(value):
    sleeps: list[float] = []
    client, _ = scripted([httpx.Response(429, headers={"Retry-After": value}), httpx.Response(200, json={})], sleeps)
    client.repo("5001")
    assert sleeps == [5.0]


# -- permission mapping ---------------------------------------------------------------------------------------------
@pytest.mark.parametrize("item,expected", [
    ({"role_name": "maintain", "permission": "admin"}, "maintain"),
    ({"role_name": "custom-role", "permission": "admin"}, "none"),
    ({"permission": "read"}, "read"), ({"permission": "write"}, "write"),
    ({"permission": "pull"}, "read"), ({"permission": "push"}, "write"), ({"permission": "admin"}, "admin"),
    ({"permission": "triage"}, "triage"), ({"permission": "maintain"}, "maintain"), ({"permission": "none"}, "none"),
    ({"permissions": {"pull": True, "push": True}}, "write"), ({}, "none"),
])
def test_permission_of(item, expected):
    assert permission_of(item) == expected


def test_collaborators_leave_out_unknown_permissions_and_bad_entries():
    body = [
        {"id": 1, "login": "a", "role_name": "read"}, {"id": 2, "login": "b", "role_name": "custom"},
        {"id": "3", "login": "c", "role_name": "read"}, {"id": True, "login": "d", "role_name": "read"},
        {"id": 5, "role_name": "read"},
    ]
    client, _ = scripted([httpx.Response(200, json=body)])
    assert client.collaborators(PAYMENTS) == [{"id": "1", "login": "a", "permission": "read"}]


# -- K5: no write method --------------------------------------------------------------------------------------------
def test_client_source_has_no_write_method():
    source = Path(client_module.__file__).read_text(encoding="utf-8")
    assert re.search(r"\b(POST|PUT|PATCH|DELETE)\b", source, re.IGNORECASE) is None
    assert 'build_request("GET"' in source
