"""S6-01 acceptance tests (K1-K5): GitHub base = settings, schema 12, read-only GitHub client.

Written before the code, from the card (S6-01-github-temeli.md), 03-GITHUB-ARAYUZ.md A/B and S6-01-TEKNIK-ARAYUZ.md.
Nothing here touches the network, a real GitHub or a real .env: settings are tested in a new process that does not load
.env; the client is tested with an own httpx.MockTransport defined in this file (not with tests/fake_github.py).
All tokens and secrets below are fake (they contain EXAMPLE).
"""
import base64
import importlib
import inspect
import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from app import settings
from app.database.schema import SCHEMA_VERSION, connect, create_tables

SERVER = settings.ROOT / "server"
TOKEN = "tok-EXAMPLE-github-0000"
EXAMPLE_SECRET = "EXAMPLE-secret-value-0000"
SHA = "a" * 40
SHA2 = "0123456789abcdef0123456789abcdef01234567"


# =====================================================================================================================
# K1 · empty GITHUB_TOKEN: the app starts, GitHub is "off", nothing creates a client at import / startup
# =====================================================================================================================

def _import_main_in_new_process(env_values: dict[str, str]):
    """Imports app.main in a new process (no .env, no network). Prints (github_configured, clients built, net tries)."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GITHUB_")}
    env |= env_values
    code = (
        "import dotenv; dotenv.load_dotenv = lambda *a, **k: False\n"
        "import socket\n"
        "tries = []\n"
        "def _blocked(*a, **k):\n"
        "    tries.append(1)\n"
        "    raise OSError('network blocked in test')\n"
        "socket.socket.connect = _blocked\n"
        "socket.create_connection = _blocked\n"
        "socket.getaddrinfo = _blocked\n"
        "built = []\n"
        "import httpx\n"
        "_http_init = httpx.Client.__init__\n"
        "def _watch_http(self, *a, **k):\n"
        "    if 'Bearer' in str(k.get('headers')) or k.get('auth') is not None:\n"
        "        built.append(1)\n"
        "    _http_init(self, *a, **k)\n"
        "httpx.Client.__init__ = _watch_http\n"
        "from app.github_connector import client as gh\n"
        "_original = gh.HttpxGitHubClient.__init__\n"
        "def _counting(self, *a, **k):\n"
        "    built.append(1)\n"
        "    _original(self, *a, **k)\n"
        "gh.HttpxGitHubClient.__init__ = _counting\n"
        "import app.main\n"
        "from app import settings\n"
        "print(repr((settings.github_configured(), len(built), len(tries))))\n"
    )
    return subprocess.run(
        [sys.executable, "-B", "-c", code], cwd=SERVER, env=env, capture_output=True, text=True,
    )


def test_k1_app_imports_with_an_empty_token_and_github_is_off():
    done = _import_main_in_new_process({"GITHUB_TOKEN": ""})
    assert done.returncode == 0, done.stderr
    assert eval(done.stdout) == (False, 0, 0)


def test_k1_app_imports_without_any_github_setting_at_all():
    done = _import_main_in_new_process({})
    assert done.returncode == 0, done.stderr
    assert eval(done.stdout) == (False, 0, 0)


def test_k1_with_a_token_the_app_imports_but_creates_no_client_and_makes_no_network_call():
    done = _import_main_in_new_process({"GITHUB_TOKEN": TOKEN, "GITHUB_ORG": "acme-test"})
    assert done.returncode == 0, done.stderr
    assert eval(done.stdout) == (True, 0, 0)
    assert TOKEN not in done.stdout + done.stderr


def test_k1_github_configured_follows_the_token_at_call_time(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert settings.github_configured() is False
    monkeypatch.setattr(settings, "GITHUB_TOKEN", TOKEN)
    assert settings.github_configured() is True
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert settings.github_configured() is False


@pytest.mark.parametrize("token", ["", TOKEN])
def test_k1_startup_and_existing_endpoints_work_and_build_no_github_client(monkeypatch, token, client_as):
    from fastapi.testclient import TestClient
    from app.main import app

    gh = importlib.import_module("app.github_connector.client")

    def _must_not_be_built(self, *args, **kwargs):
        raise AssertionError("HttpxGitHubClient must not be created at startup or by an existing endpoint")

    monkeypatch.setattr(gh.HttpxGitHubClient, "__init__", _must_not_be_built)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", token)
    monkeypatch.setattr(settings, "SYNC_INTERVAL_MINUTES", 0)
    assert settings.github_configured() is bool(token)
    with TestClient(app) as plain:  # runs the lifespan (startup + shutdown)
        assert plain.get("/health").status_code == 200
    assert client_as("ali").get("/api/auth/me").status_code == 200


# =====================================================================================================================
# K2 · settings: defaults, values, invalid values stop the import with an exact message that holds no value
# =====================================================================================================================

NAMES = [
    "GITHUB_TOKEN", "GITHUB_ORG", "BLOCKED_GITHUB_REPOS", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
    "GITHUB_REDIRECT_URI", "REPO_FILE_MAX_BYTES", "REPO_QUESTION_MAX_FILES", "REPO_QUESTION_MAX_LINES",
    "REPO_MAP_DAILY_UPDATES", "ASSISTANT_DAILY_SUGGESTIONS", "ASSISTANT_SUGGESTION_TTL_HOURS",
    "ASSISTANT_GRAY_MIN", "ASSISTANT_JIRA_PROJECT",
]
DEFAULTS = {
    "GITHUB_TOKEN": "", "GITHUB_ORG": "", "BLOCKED_GITHUB_REPOS": [], "GITHUB_CLIENT_ID": "",
    "GITHUB_CLIENT_SECRET": "", "GITHUB_REDIRECT_URI": "http://localhost:8000/api/github/callback",
    "REPO_FILE_MAX_BYTES": 200000, "REPO_QUESTION_MAX_FILES": 5, "REPO_QUESTION_MAX_LINES": 400,
    "REPO_MAP_DAILY_UPDATES": 50, "ASSISTANT_DAILY_SUGGESTIONS": 5, "ASSISTANT_SUGGESTION_TTL_HOURS": 24,
    "ASSISTANT_GRAY_MIN": 0.95, "ASSISTANT_JIRA_PROJECT": "",
}
INT_SETTINGS = {  # name: (default, minimum, maximum)
    "REPO_FILE_MAX_BYTES": (200000, 1, 10000000),
    "REPO_QUESTION_MAX_FILES": (5, 1, 50),
    "REPO_QUESTION_MAX_LINES": (400, 1, 5000),
    "REPO_MAP_DAILY_UPDATES": (50, 0, 10000),
    "ASSISTANT_DAILY_SUGGESTIONS": (5, 0, 1000),
    "ASSISTANT_SUGGESTION_TTL_HOURS": (24, 1, 720),
}
BLOCKED_MESSAGE = "BLOCKED_GITHUB_REPOS must contain GitHub repository ids (digits only)."
GRAY_MESSAGE = "ASSISTANT_GRAY_MIN must be a number from 0 to 1."
PROJECT_MESSAGE = "ASSISTANT_JIRA_PROJECT must be a Jira project id (digits only)."


def _run(env_values: dict[str, str]):
    """Imports app.settings in a new process that does not load .env and sets the variables itself."""
    env = {k: v for k, v in os.environ.items() if k not in NAMES}
    env |= env_values
    code = (
        "import dotenv; dotenv.load_dotenv = lambda *a, **k: False; "
        "from app import settings; "
        f"print(repr([getattr(settings, n) for n in {NAMES!r}]))"
    )
    return subprocess.run(
        [sys.executable, "-B", "-c", code], cwd=SERVER, env=env, capture_output=True, text=True,
    )


def _values(env_values: dict[str, str]) -> dict:
    done = _run(env_values)
    assert done.returncode == 0, done.stderr
    return dict(zip(NAMES, eval(done.stdout)))


def _assert_stops_with(env_values: dict[str, str], message: str, *secrets: str):
    done = _run(env_values)
    assert done.returncode != 0
    last = done.stderr.strip().splitlines()[-1]
    assert last == f"ValueError: {message}"
    for secret in secrets:
        assert secret not in done.stdout + done.stderr


def test_k2_defaults_are_the_documented_ones():
    assert _values({}) == DEFAULTS


def test_k2_values_are_read():
    values = _values({
        "GITHUB_TOKEN": f"  {TOKEN}  ", "GITHUB_ORG": " acme-test ", "BLOCKED_GITHUB_REPOS": " 5003 , 5004,, ,5005 ",
        "GITHUB_CLIENT_ID": "client-id-EXAMPLE", "GITHUB_CLIENT_SECRET": EXAMPLE_SECRET,
        "GITHUB_REDIRECT_URI": "https://app.example.com/api/github/callback",
        "REPO_FILE_MAX_BYTES": "10000000", "REPO_QUESTION_MAX_FILES": "50", "REPO_QUESTION_MAX_LINES": "5000",
        "REPO_MAP_DAILY_UPDATES": "0", "ASSISTANT_DAILY_SUGGESTIONS": "1000", "ASSISTANT_SUGGESTION_TTL_HOURS": "720",
        "ASSISTANT_GRAY_MIN": "0.9", "ASSISTANT_JIRA_PROJECT": "10001",
    })
    assert values["GITHUB_TOKEN"] == TOKEN  # stripped
    assert values["GITHUB_ORG"] == "acme-test"
    assert values["BLOCKED_GITHUB_REPOS"] == ["5003", "5004", "5005"]
    assert values["GITHUB_CLIENT_ID"] == "client-id-EXAMPLE"
    assert values["GITHUB_CLIENT_SECRET"] == EXAMPLE_SECRET
    assert values["GITHUB_REDIRECT_URI"] == "https://app.example.com/api/github/callback"
    assert values["REPO_FILE_MAX_BYTES"] == 10000000
    assert values["REPO_QUESTION_MAX_FILES"] == 50
    assert values["REPO_QUESTION_MAX_LINES"] == 5000
    assert values["REPO_MAP_DAILY_UPDATES"] == 0
    assert values["ASSISTANT_DAILY_SUGGESTIONS"] == 1000
    assert values["ASSISTANT_SUGGESTION_TTL_HOURS"] == 720
    assert values["ASSISTANT_GRAY_MIN"] == 0.9
    assert values["ASSISTANT_JIRA_PROJECT"] == "10001"


def test_k2_empty_redirect_uri_gives_the_default_and_empty_list_gives_no_ids():
    values = _values({"GITHUB_REDIRECT_URI": "", "BLOCKED_GITHUB_REPOS": " , ,"})
    assert values["GITHUB_REDIRECT_URI"] == DEFAULTS["GITHUB_REDIRECT_URI"]
    assert values["BLOCKED_GITHUB_REPOS"] == []


@pytest.mark.parametrize("value", ["", "  "])
@pytest.mark.parametrize("name", sorted(INT_SETTINGS) + ["ASSISTANT_GRAY_MIN"])
def test_k2_an_empty_number_gives_the_default(name, value):
    assert _values({name: value})[name] == DEFAULTS[name]


@pytest.mark.parametrize("name", sorted(INT_SETTINGS))
def test_k2_integer_edges_are_valid(name):
    _, minimum, maximum = INT_SETTINGS[name]
    assert _values({name: str(minimum)})[name] == minimum
    assert _values({name: f" {maximum} "})[name] == maximum


@pytest.mark.parametrize("name", sorted(INT_SETTINGS))
def test_k2_an_invalid_integer_stops_the_server_with_an_exact_message_without_the_value(name):
    _, minimum, maximum = INT_SETTINGS[name]
    message = f"{name} must be a whole number from {minimum} to {maximum}."
    too_low = [str(minimum - 1)] if minimum > 0 else ["-1"]
    for bad in [*too_low, str(maximum + 1), "abc", "1.5", "+5", "٥", EXAMPLE_SECRET]:
        _assert_stops_with({name: bad, "GITHUB_TOKEN": TOKEN}, message, TOKEN, EXAMPLE_SECRET)


@pytest.mark.parametrize("value", ["0", "0.0", "0.9", "0.95", "1", "1.0", " 0.5 ", "0.001"])
def test_k2_assistant_gray_min_valid_values(value):
    result = _values({"ASSISTANT_GRAY_MIN": value})["ASSISTANT_GRAY_MIN"]
    assert isinstance(result, float)
    assert result == float(value.strip())


@pytest.mark.parametrize("bad", ["nan", "NaN", "inf", "-inf", "Infinity", "-0.1", "1.5", "1.0001", "2", "-1", "abc",
                                 "0.9.1", EXAMPLE_SECRET])
def test_k2_assistant_gray_min_invalid_values_stop_the_server(bad):
    _assert_stops_with({"ASSISTANT_GRAY_MIN": bad, "GITHUB_TOKEN": TOKEN}, GRAY_MESSAGE, TOKEN, EXAMPLE_SECRET)


@pytest.mark.parametrize("bad", ["abc", "5001,abc", "5001, 50x1", "-5", "1.5", "١٢٣", "5001;5002", "DEV",
                                 f"5001,{EXAMPLE_SECRET}"])
def test_k2_blocked_github_repos_must_be_digits_only(bad):
    _assert_stops_with({"BLOCKED_GITHUB_REPOS": bad, "GITHUB_TOKEN": TOKEN}, BLOCKED_MESSAGE, TOKEN, EXAMPLE_SECRET)
    # The wrong value itself (e.g. the secret-like item) is never in the output.
    done = _run({"BLOCKED_GITHUB_REPOS": bad})
    assert bad not in done.stdout + done.stderr


@pytest.mark.parametrize("bad", ["DEV", "10x", "1.5", "-1", "١٢٣", "abc def", EXAMPLE_SECRET])
def test_k2_assistant_jira_project_must_be_digits_only(bad):
    _assert_stops_with({"ASSISTANT_JIRA_PROJECT": bad, "GITHUB_TOKEN": TOKEN}, PROJECT_MESSAGE, TOKEN, EXAMPLE_SECRET)


def test_k2_assistant_jira_project_digits_are_valid():
    assert _values({"ASSISTANT_JIRA_PROJECT": "10001"})["ASSISTANT_JIRA_PROJECT"] == "10001"
    assert _values({"ASSISTANT_JIRA_PROJECT": ""})["ASSISTANT_JIRA_PROJECT"] == ""


def test_k2_env_example_lists_every_github_setting_without_a_real_value():
    lines = (settings.ROOT / ".env.example").read_text(encoding="utf-8").splitlines()
    assigned = {line.split("=", 1)[0]: line.split("=", 1)[1] for line in lines if "=" in line and not line.startswith("#")}
    for name in NAMES:
        assert name in assigned, name
    for secret in ("GITHUB_TOKEN", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"):
        assert assigned[secret] == ""
    for name in NAMES:
        assert not re.search(r"ghp_|github_pat_|gho_|ghs_", assigned[name]), name


# =====================================================================================================================
# K3 · the GitHub client, tested with a mock transport of this file
# =====================================================================================================================

def _gh():
    return importlib.import_module("app.github_connector.client")


class Recorder:
    """A mock transport handler that remembers every request."""

    def __init__(self, handler):
        self.handler = handler
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)


def make_client(handler, **kwargs):
    """-> (client, recorder, sleeps). `sleeps` holds every value passed to the injected sleep callable."""
    recorder = Recorder(handler)
    sleeps: list[float] = []
    client = _gh().HttpxGitHubClient(TOKEN, sleeps.append, transport=httpx.MockTransport(recorder), **kwargs)
    return client, recorder, sleeps


def _origin(request: httpx.Request) -> str:
    return f"{request.url.scheme}://{request.url.host}"


def _next_link(request: httpx.Request, page: int) -> str:
    url = f"{_origin(request)}{request.url.path}?per_page={request.url.params.get('per_page', '100')}&page={page}"
    return f'<{url}>; rel="next", <{url}>; rel="last"'


def paged(total_pages: int, make_item):
    """A handler for a list endpoint with `total_pages` pages of 2 items each, linked by Link rel="next"."""

    def handler(request: httpx.Request) -> httpx.Response:
        page = int(request.url.params.get("page", "1"))
        items = [make_item(page * 10 + i) for i in range(2)]
        headers = {"Link": _next_link(request, page + 1)} if page < total_pages else {}
        return httpx.Response(200, json=items, headers=headers)

    return handler


def repo_item(n: int) -> dict:
    return {"id": n, "name": f"repo{n}", "full_name": f"acme/repo{n}", "private": True, "default_branch": "main"}


def collaborator_item(n: int) -> dict:
    return {"id": n, "login": f"user{n}", "role_name": "read"}


def calling_everything(client) -> None:
    """Calls every read method once (the handler below answers them all)."""
    assert len(client.org_repos("acme")) == 4
    assert isinstance(client.repo("5001"), dict)
    assert client.branch_head("acme/payments", "main") == SHA
    assert client.tree("acme/payments", SHA) == [{"path": "README.md", "type": "blob", "sha": SHA2, "size": 5}]
    assert client.blob("acme/payments", SHA) == b"hello"
    assert [c["login"] for c in client.collaborators("acme/payments")] == ["user10", "user11", "user20", "user21"]
    assert client.collaborator_permission("acme/payments", "user10") == "write"
    assert client.path_last_commit_author("acme/payments", "README.md") == "777"


def everything_handler(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if path == "/orgs/acme/repos":
        return paged(2, repo_item)(request)
    if path == "/repositories/5001":
        return httpx.Response(200, json=repo_item(5001))
    if path == "/repos/acme/payments/branches/main":
        return httpx.Response(200, json={"name": "main", "commit": {"sha": SHA}})
    if path == f"/repos/acme/payments/git/trees/{SHA}":
        return httpx.Response(200, json={"sha": SHA, "truncated": False,
                                         "tree": [{"path": "README.md", "type": "blob", "sha": SHA2, "size": 5}]})
    if path == f"/repos/acme/payments/git/blobs/{SHA}":
        return httpx.Response(200, json={"encoding": "base64", "content": base64.b64encode(b"hello").decode()})
    if path == "/repos/acme/payments/collaborators":
        return paged(2, collaborator_item)(request)
    if path == "/repos/acme/payments/collaborators/user10/permission":
        return httpx.Response(200, json={"permission": "write", "role_name": "write"})
    if path == "/repos/acme/payments/commits":
        return httpx.Response(200, json=[{"sha": SHA, "author": {"id": 777, "login": "dev"}}])
    return httpx.Response(404, json={"message": "Not Found"})


def test_k3_every_request_has_the_bearer_header_and_the_required_headers_and_is_a_get():
    client, recorder, _ = make_client(everything_handler, page_size=2)
    calling_everything(client)
    assert len(recorder.requests) >= 8
    for request in recorder.requests:
        assert request.method == "GET"
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"
        assert request.headers["Accept"] == "application/vnd.github+json"
        assert request.headers["X-GitHub-Api-Version"] == "2022-11-28"


def test_k3_the_token_is_never_in_a_url_query_body_or_another_header():
    client, recorder, _ = make_client(everything_handler, page_size=2)
    calling_everything(client)
    for request in recorder.requests:
        assert TOKEN not in str(request.url)
        assert TOKEN not in request.url.query.decode()
        assert TOKEN not in request.content.decode("utf-8", "replace")
        for name, value in request.headers.items():
            if name.lower() != "authorization":
                assert TOKEN not in value, name
        assert request.url.userinfo == b""


def test_k3_the_token_is_not_in_repr_or_str_of_the_client_even_after_use():
    client, _, _ = make_client(everything_handler, page_size=2)
    assert TOKEN not in repr(client) and TOKEN not in str(client)
    calling_everything(client)
    assert TOKEN not in repr(client) and TOKEN not in str(client)


def test_k3_the_client_module_exposes_the_documented_constants_and_the_error_type():
    gh = _gh()
    assert gh.API_URL == "https://api.github.com"
    assert (gh.MAX_ATTEMPTS, gh.PAGE_SIZE, gh.MAX_PAGES) == (3, 100, 1000)
    assert (gh.DEFAULT_WAIT_SECONDS, gh.MAX_WAIT_SECONDS) == (5.0, 60.0)
    error = gh.GitHubError("http_404")
    assert isinstance(error, Exception) and error.code == "http_404" and str(error) == "http_404"


def test_k3_default_requests_go_to_the_github_api_host():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json=repo_item(5001))

    # No transport-level base_url override: the default base_url is API_URL.
    recorder = Recorder(handler)
    client = _gh().HttpxGitHubClient(TOKEN, lambda s: None, transport=httpx.MockTransport(recorder))
    client.repo("5001")
    assert str(recorder.requests[0].url).startswith("https://api.github.com/repositories/5001")


@pytest.mark.parametrize("status", [400, 401, 404, 500, 502, 503])
def test_k3_an_error_status_gives_a_coded_error_and_the_body_is_never_surfaced(status):
    body = {"message": f"boom {TOKEN} secret-body-EXAMPLE-1234", "documentation_url": "https://x.example/leak"}
    client, _, _ = make_client(lambda request: httpx.Response(status, json=body))
    calls = [
        lambda: client.org_repos("acme"), lambda: client.repo("5001"), lambda: client.branch_head("acme/payments", "main"),
        lambda: client.tree("acme/payments", SHA), lambda: client.blob("acme/payments", SHA),
        lambda: client.collaborators("acme/payments"), lambda: client.path_last_commit_author("acme/payments", "a.py"),
    ]
    gh = _gh()
    for call in calls:
        with pytest.raises(gh.GitHubError) as error:
            call()
        assert error.value.code == f"http_{status}"
        assert str(error.value) == f"http_{status}"
        shown = str(error.value) + repr(error.value) + repr(error.value.args)
        assert TOKEN not in shown and "secret-body-EXAMPLE" not in shown and "x.example" not in shown
        assert "api.github.com" not in shown


def test_k3_a_forbidden_answer_that_is_not_a_rate_limit_is_a_plain_http_403():
    gh = _gh()
    for headers in ({}, {"X-RateLimit-Remaining": "7"}):
        client, recorder, sleeps = make_client(lambda request: httpx.Response(403, json={"message": "no"}, headers=headers))
        with pytest.raises(gh.GitHubError) as error:
            client.repo("5001")
        assert error.value.code == "http_403"
        assert len(recorder.requests) == 1 and sleeps == []


def test_k3_a_transport_error_is_connection_error_without_chaining_or_details():
    def handler(request):
        raise httpx.ConnectError(f"cannot connect with {TOKEN} to {request.url}")

    client, recorder, sleeps = make_client(handler)
    gh = _gh()
    with pytest.raises(gh.GitHubError) as error:
        client.repo("5001")
    assert error.value.code == "connection_error"
    assert error.value.__cause__ is None
    # Not chained: the original exception (with the URL / token in its text) is not kept as context either.
    assert error.value.__context__ is None or error.value.__suppress_context__ is True
    shown = str(error.value) + repr(error.value)
    assert TOKEN not in shown and "cannot connect" not in shown
    assert sleeps == [] and len(recorder.requests) == 1


def test_k3_a_timeout_is_also_connection_error():
    def handler(request):
        raise httpx.ReadTimeout("slow")

    client, _, _ = make_client(handler)
    with pytest.raises(_gh().GitHubError) as error:
        client.branch_head("acme/payments", "main")
    assert error.value.code == "connection_error"


def test_k3_a_body_that_is_not_json_or_not_the_expected_shape_is_invalid_response():
    gh = _gh()
    not_json = lambda request: httpx.Response(200, content=b"<html>not json</html>")
    for call in (lambda c: c.repo("5001"), lambda c: c.branch_head("acme/payments", "main"),
                 lambda c: c.org_repos("acme"), lambda c: c.blob("acme/payments", SHA)):
        client, _, _ = make_client(not_json)
        with pytest.raises(gh.GitHubError) as error:
            call(client)
        assert error.value.code == "invalid_response"
    wrong_shape = {
        "org_repos": (lambda c: c.org_repos("acme"), {"not": "a list"}),
        "collaborators": (lambda c: c.collaborators("acme/payments"), {"not": "a list"}),
        "branch_head": (lambda c: c.branch_head("acme/payments", "main"), {"commit": "nope"}),
        "tree": (lambda c: c.tree("acme/payments", SHA), {"tree": "nope"}),
        "blob": (lambda c: c.blob("acme/payments", SHA), {"no": "content"}),
        "repo": (lambda c: c.repo("5001"), ["a", "list"]),
    }
    for name, (call, body) in wrong_shape.items():
        client, _, _ = make_client(lambda request, body=body: httpx.Response(200, json=body))
        with pytest.raises(gh.GitHubError) as error:
            call(client)
        assert error.value.code == "invalid_response", name


# -- paging -------------------------------------------------------------------------------------------------------

def test_k3_paging_follows_the_link_header_and_collects_every_page():
    client, recorder, _ = make_client(paged(3, repo_item), page_size=2)
    repos = client.org_repos("acme")
    assert len(repos) == 6
    assert len(recorder.requests) == 3
    first = recorder.requests[0]
    assert first.url.path == "/orgs/acme/repos" and first.url.params["per_page"] == "2"
    # The next request is exactly the URL of the Link header.
    assert str(recorder.requests[1].url) == f"{_origin(first)}/orgs/acme/repos?per_page=2&page=2"
    assert str(recorder.requests[2].url) == f"{_origin(first)}/orgs/acme/repos?per_page=2&page=3"


def test_k3_collaborators_paging_asks_for_all_affiliations_and_collects_every_page():
    client, recorder, _ = make_client(paged(2, collaborator_item), page_size=2)
    result = client.collaborators("acme/payments")
    assert [c["login"] for c in result] == ["user10", "user11", "user20", "user21"]
    assert recorder.requests[0].url.path == "/repos/acme/payments/collaborators"
    assert recorder.requests[0].url.params["affiliation"] == "all"
    assert recorder.requests[0].url.params["per_page"] == "2"


def test_k3_a_list_with_exactly_max_pages_pages_is_complete():
    client, recorder, _ = make_client(paged(3, repo_item), page_size=2, max_pages=3)
    assert len(client.org_repos("acme")) == 6
    assert len(recorder.requests) == 3


@pytest.mark.parametrize("which", ["org_repos", "collaborators"])
def test_k3_the_page_limit_raises_page_limit_after_exactly_max_pages_requests(which):
    gh = _gh()
    if which == "org_repos":
        client, recorder, _ = make_client(paged(10, repo_item), page_size=2, max_pages=3)
        call = lambda: client.org_repos("acme")
    else:
        client, recorder, _ = make_client(paged(10, collaborator_item), page_size=2, max_pages=3)
        call = lambda: client.collaborators("acme/payments")
    with pytest.raises(gh.GitHubError) as error:
        call()
    assert error.value.code == "page_limit"
    assert len(recorder.requests) == 3


def test_k3_an_endless_link_loop_is_stopped_by_the_default_limit_arguments():
    # A server that always says "there is a next page" must not loop forever; max_pages=5 here.
    client, recorder, _ = make_client(paged(10**6, repo_item), page_size=2, max_pages=5)
    with pytest.raises(_gh().GitHubError) as error:
        client.org_repos("acme")
    assert error.value.code == "page_limit" and len(recorder.requests) == 5


# -- waiting ------------------------------------------------------------------------------------------------------

def _limited_then_ok(status: int, headers: dict[str, str]):
    """First answer: a rate limit (status + headers); second: 200."""
    state = {"n": 0}

    def handler(request):
        state["n"] += 1
        if state["n"] == 1:
            return httpx.Response(status, json={"message": "limit"}, headers=headers)
        return httpx.Response(200, json=repo_item(5001))

    return handler


@pytest.fixture
def no_real_sleep(monkeypatch):
    def _boom(seconds):
        raise AssertionError("the client must wait only through the sleep callable it was given")

    monkeypatch.setattr(time, "sleep", _boom)


def test_k3_a_429_with_retry_after_waits_that_long_and_retries(no_real_sleep):
    client, recorder, sleeps = make_client(_limited_then_ok(429, {"Retry-After": "7"}))
    assert client.repo("5001")["id"] == 5001
    assert sleeps == [7]
    assert len(recorder.requests) == 2
    assert recorder.requests[0].url == recorder.requests[1].url
    assert recorder.requests[1].headers["Authorization"] == f"Bearer {TOKEN}"


def test_k3_a_403_with_remaining_zero_waits_like_a_429(no_real_sleep):
    client, recorder, sleeps = make_client(
        _limited_then_ok(403, {"X-RateLimit-Remaining": "0", "Retry-After": "3"}))
    assert client.repo("5001")["id"] == 5001
    assert sleeps == [3] and len(recorder.requests) == 2


def test_k3_without_retry_after_the_wait_comes_from_the_rate_limit_reset_time(no_real_sleep):
    reset = int(time.time()) + 30
    client, _, sleeps = make_client(_limited_then_ok(403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(reset)}))
    client.repo("5001")
    assert len(sleeps) == 1 and 25 <= sleeps[0] <= 31


def test_k3_without_any_header_the_wait_is_the_default(no_real_sleep):
    client, _, sleeps = make_client(_limited_then_ok(429, {}))
    client.repo("5001")
    assert sleeps == [5.0]


def test_k3_a_retry_after_that_is_not_a_number_falls_back_to_the_default(no_real_sleep):
    client, _, sleeps = make_client(_limited_then_ok(429, {"Retry-After": "soon"}))
    client.repo("5001")
    assert sleeps == [5.0]


def test_k3_waits_are_clamped_to_the_maximum(no_real_sleep):
    client, _, sleeps = make_client(_limited_then_ok(429, {"Retry-After": "100000"}))
    client.repo("5001")
    assert sleeps == [60.0]
    far = str(int(time.time()) + 100000)
    client, _, sleeps = make_client(_limited_then_ok(403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": far}))
    client.repo("5001")
    assert sleeps == [60.0]


def test_k3_a_reset_time_in_the_past_never_gives_a_negative_wait(no_real_sleep):
    past = str(int(time.time()) - 500)
    client, _, sleeps = make_client(_limited_then_ok(403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": past}))
    assert client.repo("5001")["id"] == 5001
    assert all(0 <= s <= 60 for s in sleeps)
    assert all(s == 0 for s in sleeps)


@pytest.mark.parametrize("status, headers", [(429, {"Retry-After": "1"}), (403, {"X-RateLimit-Remaining": "0"})])
@pytest.mark.parametrize("attempts", [1, 2, 3])
def test_k3_when_every_attempt_is_limited_the_error_is_rate_limited_after_max_attempts_requests(
        status, headers, attempts, no_real_sleep):
    client, recorder, sleeps = make_client(
        lambda request: httpx.Response(status, json={"message": "limit"}, headers=headers), max_attempts=attempts)
    with pytest.raises(_gh().GitHubError) as error:
        client.repo("5001")
    assert error.value.code == "rate_limited"
    assert len(recorder.requests) == attempts
    assert len(sleeps) <= attempts
    assert all(0 <= s <= 60 for s in sleeps)


def test_k3_the_default_number_of_attempts_is_three(no_real_sleep):
    client, recorder, _ = make_client(lambda request: httpx.Response(429, headers={"Retry-After": "1"}))
    with pytest.raises(_gh().GitHubError) as error:
        client.repo("5001")
    assert error.value.code == "rate_limited" and len(recorder.requests) == 3


# -- tree, blob, branch -------------------------------------------------------------------------------------------

def test_k3_branch_head_returns_the_commit_sha():
    client, recorder, _ = make_client(everything_handler)
    assert client.branch_head("acme/payments", "main") == SHA
    assert recorder.requests[0].url.path == "/repos/acme/payments/branches/main"


def test_k3_tree_recursive_asks_for_recursive_1_and_returns_the_tree_list():
    entries = [{"path": "a.py", "type": "blob", "sha": SHA, "size": 3}, {"path": "src", "type": "tree", "sha": SHA2}]
    client, recorder, _ = make_client(lambda request: httpx.Response(200, json={"sha": SHA, "tree": entries,
                                                                                 "truncated": False}))
    assert client.tree("acme/payments", SHA) == entries
    assert recorder.requests[0].url.path == f"/repos/acme/payments/git/trees/{SHA}"
    assert recorder.requests[0].url.params["recursive"] == "1"
    assert client.tree("acme/payments", SHA, recursive=False) == entries
    assert "recursive" not in recorder.requests[1].url.params


def test_k3_a_truncated_tree_is_an_error_not_a_partial_list():
    client, _, _ = make_client(lambda request: httpx.Response(
        200, json={"sha": SHA, "truncated": True, "tree": [{"path": "a.py", "type": "blob", "sha": SHA}]}))
    with pytest.raises(_gh().GitHubError) as error:
        client.tree("acme/payments", SHA)
    assert error.value.code == "tree_truncated"


def test_k3_a_blob_is_base64_decoded_to_bytes_including_line_breaks_and_binary_data():
    raw = bytes(range(256)) * 2
    wrapped = base64.encodebytes(raw).decode()  # GitHub wraps the content with "\n"
    assert "\n" in wrapped
    client, recorder, _ = make_client(lambda request: httpx.Response(200, json={"encoding": "base64", "content": wrapped,
                                                                                 "size": len(raw), "sha": SHA}))
    result = client.blob("acme/payments", SHA2)
    assert isinstance(result, bytes) and result == raw
    assert recorder.requests[0].url.path == f"/repos/acme/payments/git/blobs/{SHA2}"


# -- collaborators and permissions --------------------------------------------------------------------------------

def test_k3_collaborators_are_mapped_to_id_login_permission():
    body = [
        {"id": 1, "login": "r", "role_name": "read"},
        {"id": 2, "login": "t", "role_name": "triage"},
        {"id": 3, "login": "w", "role_name": "write"},
        {"id": 4, "login": "m", "role_name": "maintain"},
        {"id": 5, "login": "a", "role_name": "admin"},
    ]
    client, _, _ = make_client(lambda request: httpx.Response(200, json=body))
    result = client.collaborators("acme/payments")
    assert [(c["id"], c["login"], c["permission"]) for c in result] == [
        ("1", "r", "read"), ("2", "t", "triage"), ("3", "w", "write"), ("4", "m", "maintain"), ("5", "a", "admin"),
    ]
    assert all(isinstance(c["id"], str) and c["id"].isdigit() for c in result)


def test_k3_collaborators_legacy_permission_field_is_mapped_when_there_is_no_role_name():
    body = [
        {"id": 11, "login": "pull", "permission": "pull"},
        {"id": 12, "login": "push", "permission": "push"},
        {"id": 13, "login": "adm", "permission": "admin"},
        {"id": 14, "login": "tri", "permission": "triage"},
        {"id": 15, "login": "mai", "permission": "maintain"},
    ]
    client, _, _ = make_client(lambda request: httpx.Response(200, json=body))
    assert {c["login"]: c["permission"] for c in client.collaborators("acme/payments")} == {
        "pull": "read", "push": "write", "adm": "admin", "tri": "triage", "mai": "maintain",
    }


def test_k3_role_name_wins_over_the_legacy_field_when_both_are_present():
    body = [{"id": 21, "login": "m", "role_name": "maintain", "permission": "push"}]
    client, _, _ = make_client(lambda request: httpx.Response(200, json=body))
    assert [c["permission"] for c in client.collaborators("acme/payments")] == ["maintain"]


def test_k3_a_collaborator_with_an_unknown_permission_is_left_out():
    body = [
        {"id": 31, "login": "keep", "role_name": "write"},
        {"id": 32, "login": "custom", "role_name": "my-custom-role"},
        {"id": 33, "login": "none", "permission": "none"},
        {"id": 34, "login": "weird", "permission": "owner-of-everything"},
        {"id": 35, "login": "bare"},
    ]
    client, _, _ = make_client(lambda request: httpx.Response(200, json=body))
    assert [c["login"] for c in client.collaborators("acme/payments")] == ["keep"]


@pytest.mark.parametrize("answer, expected", [
    ({"permission": "admin", "role_name": "admin"}, "admin"),
    ({"permission": "write", "role_name": "maintain"}, "maintain"),
    ({"permission": "write", "role_name": "triage"}, "triage"),
    ({"permission": "write", "role_name": "write"}, "write"),
    ({"permission": "read", "role_name": "read"}, "read"),
    ({"permission": "pull"}, "read"),
    ({"permission": "push"}, "write"),
    ({"permission": "admin"}, "admin"),
    ({"permission": "triage"}, "triage"),
    ({"permission": "maintain"}, "maintain"),
    ({"permission": "none"}, "none"),
    ({"permission": "something-else"}, "none"),
    ({}, "none"),
])
def test_k3_collaborator_permission_mapping(answer, expected):
    client, recorder, _ = make_client(lambda request: httpx.Response(200, json=answer))
    assert client.collaborator_permission("acme/payments", "some-user") == expected
    assert recorder.requests[0].url.path == "/repos/acme/payments/collaborators/some-user/permission"


def test_k3_collaborator_permission_404_means_none_other_errors_still_raise():
    client, _, _ = make_client(lambda request: httpx.Response(404, json={"message": "Not Found"}))
    assert client.collaborator_permission("acme/payments", "stranger") == "none"
    client, _, _ = make_client(lambda request: httpx.Response(500, json={"message": "oops"}))
    with pytest.raises(_gh().GitHubError) as error:
        client.collaborator_permission("acme/payments", "stranger")
    assert error.value.code == "http_500"


def test_k3_a_404_on_other_calls_is_still_an_error():
    client, _, _ = make_client(lambda request: httpx.Response(404, json={"message": "Not Found"}))
    with pytest.raises(_gh().GitHubError) as error:
        client.collaborators("acme/payments")
    assert error.value.code == "http_404"


# -- last commit author -------------------------------------------------------------------------------------------

def test_k3_path_last_commit_author_returns_the_author_id_as_a_string():
    client, recorder, _ = make_client(lambda request: httpx.Response(200, json=[
        {"sha": SHA, "author": {"id": 424242, "login": "dev"}}]))
    result = client.path_last_commit_author("acme/payments", "src/my file.py")
    assert result == "424242" and isinstance(result, str)
    request = recorder.requests[0]
    assert request.url.path == "/repos/acme/payments/commits"
    assert request.url.params["path"] == "src/my file.py"
    assert request.url.params["per_page"] == "1"


def test_k3_path_last_commit_author_is_none_without_a_commit_or_without_a_linked_author():
    for body in ([], [{"sha": SHA, "author": None}], [{"sha": SHA}]):
        client, _, _ = make_client(lambda request, body=body: httpx.Response(200, json=body))
        assert client.path_last_commit_author("acme/payments", "a.py") is None


# -- invalid arguments: no request is made ------------------------------------------------------------------------

BAD_FULL_NAMES = ["", "nosep", "a/b/c", "a b/c", "../x/y", "a/b?x=1", "a/", "/b", "a/b#c", "a/b c", "ä/b", "a\\b/c"]
BAD_REPO_IDS = ["", "12a", "-1", "1.5", "١٢٣", " 5001", "5001/x", "../1"]
BAD_SHAS = ["", "abc", "g" * 40, "a" * 39, "a" * 41, SHA + "\n", "../" + "a" * 37]


@pytest.mark.parametrize("bad", BAD_FULL_NAMES)
def test_k3_an_invalid_full_name_is_invalid_argument_and_sends_nothing(bad):
    client, recorder, _ = make_client(everything_handler)
    gh = _gh()
    calls = [
        lambda: client.branch_head(bad, "main"), lambda: client.tree(bad, SHA), lambda: client.blob(bad, SHA),
        lambda: client.collaborators(bad), lambda: client.collaborator_permission(bad, "someone"),
        lambda: client.path_last_commit_author(bad, "a.py"),
    ]
    for call in calls:
        with pytest.raises(gh.GitHubError) as error:
            call()
        assert error.value.code == "invalid_argument"
    assert recorder.requests == []


@pytest.mark.parametrize("bad", BAD_REPO_IDS)
def test_k3_an_invalid_repo_id_is_invalid_argument_and_sends_nothing(bad):
    client, recorder, _ = make_client(everything_handler)
    with pytest.raises(_gh().GitHubError) as error:
        client.repo(bad)
    assert error.value.code == "invalid_argument"
    assert recorder.requests == []


@pytest.mark.parametrize("bad", BAD_SHAS)
def test_k3_an_invalid_sha_is_invalid_argument_and_sends_nothing(bad):
    client, recorder, _ = make_client(everything_handler)
    gh = _gh()
    for call in (lambda: client.tree("acme/payments", bad), lambda: client.blob("acme/payments", bad)):
        with pytest.raises(gh.GitHubError) as error:
            call()
        assert error.value.code == "invalid_argument"
    assert recorder.requests == []


@pytest.mark.parametrize("name", ["acme/payments", "A-b_c.d/E.f-g_1", "x/y"])
def test_k3_valid_full_names_are_accepted(name):
    client, recorder, _ = make_client(lambda request: httpx.Response(200, json={"commit": {"sha": SHA}}))
    assert client.branch_head(name, "main") == SHA
    assert len(recorder.requests) == 1


# =====================================================================================================================
# K4 · schema 12
# =====================================================================================================================

NEW_TABLES = {
    "github_users": ["github_id", "login"],
    "github_repos": ["repo_id", "full_name", "name", "status", "default_branch", "head_sha", "map_status",
                     "map_updated_at", "added_by"],
    "github_collaborators": ["repo_id", "github_id", "permission"],
    "github_files": ["repo_id", "path", "blob_sha", "size", "skipped", "clean_text", "secret_counts", "is_suspicious",
                     "last_author_id"],
    "repo_map": ["repo_id", "path", "line", "edited_by", "file_changed", "updated_at"],
    "repo_map_updates": ["id", "repo_id", "created_at", "trigger", "files_new", "files_changed", "files_deleted",
                         "result", "ai_calls"],
    "assistant_notifications": ["id", "person_id", "kind", "source", "ref", "created_at", "dismissed"],
    "assistant_seen": ["ref", "person_id", "created_at"],
}
OLD_TABLES = {
    "people", "linked_accounts", "slack_users", "channels", "channel_memberships", "messages", "audit_events",
    "ai_calls", "sessions", "masked_texts", "suspicious_messages", "invitations", "oauth_states", "jira_projects",
    "jira_users", "jira_project_access", "jira_items", "sync_runs", "detector_scores", "detector_measurements",
    "actions",
}
NOW = "2026-12-11T10:00:00+00:00"


@pytest.fixture
def db():
    connection = connect(":memory:")
    create_tables(connection)
    yield connection
    connection.close()


def _insert(db, table, row):
    columns = ", ".join(row)
    return db.execute(f"INSERT INTO {table} ({columns}) VALUES ({', '.join('?' * len(row))})", tuple(row.values()))


def _person(db):
    return _insert(db, "people", {"username": "ali", "display_name": "Ali", "created_at": NOW}).lastrowid


def _repo(db, repo_id="5001", **fields):
    row = {"repo_id": repo_id, "full_name": "acme/payments", "name": "payments", "status": "allowed"}
    return _insert(db, "github_repos", row | fields)


def _github_user(db, github_id="777", login="dev"):
    return _insert(db, "github_users", {"github_id": github_id, "login": login})


def _refused(db, table, row):
    with pytest.raises(sqlite3.IntegrityError):
        _insert(db, table, row)


def test_k4_schema_version_is_12_and_stored_in_the_database(db):
    assert SCHEMA_VERSION == 18  # S7-04 18; S6-10 17; S6-02 made it 13, S6-18 14, S6-04 15, S6-26 16 (01-ORTAK-KURALLAR §3)
    assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION


def test_k4_the_eight_new_tables_exist_with_exactly_the_documented_columns_and_are_strict(db):
    names = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(NEW_TABLES) <= names
    for table, columns in NEW_TABLES.items():
        assert [row[1] for row in db.execute(f"PRAGMA table_info({table})")] == columns, table
    strict = {row[1]: row[5] for row in db.execute("PRAGMA table_list")}
    for table in NEW_TABLES:
        assert strict[table] == 1, table


def test_k4_the_old_tables_still_exist_and_nothing_else_was_added(db):
    names = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")}
    assert OLD_TABLES <= names
    assert names == OLD_TABLES | set(NEW_TABLES)


def test_k4_creating_the_tables_twice_is_safe_and_a_fresh_database_gets_version_12(tmp_path):
    path = tmp_path / "fresh.db"
    connection = connect(path)
    create_tables(connection)
    create_tables(connection)
    assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION  # S6-10 17; S6-18 14, S6-04 15, S6-26 16
    connection.close()


def test_k4_valid_rows_are_accepted_in_every_new_table(db):
    person = _person(db)
    _github_user(db)
    _repo(db, default_branch="main", head_sha=SHA, map_status="ready", map_updated_at=NOW, added_by=person)
    _insert(db, "github_collaborators", {"repo_id": "5001", "github_id": "777", "permission": "maintain"})
    _insert(db, "github_files", {"repo_id": "5001", "path": "src/a.py", "blob_sha": SHA, "size": 10,
                                 "skipped": None, "clean_text": "x = 1", "is_suspicious": 0,
                                 "last_author_id": "777"})
    _insert(db, "github_files", {"repo_id": "5001", "path": ".env", "blob_sha": SHA, "size": 10,
                                 "skipped": "secret_file"})
    _insert(db, "repo_map", {"repo_id": "5001", "path": "", "line": "x" * 300, "updated_at": NOW})
    _insert(db, "repo_map", {"repo_id": "5001", "path": "src/", "line": "x", "edited_by": person, "file_changed": 1,
                             "updated_at": NOW})
    _insert(db, "repo_map_updates", {"repo_id": "5001", "created_at": NOW, "trigger": "auto", "files_new": 1,
                                     "files_changed": 2, "files_deleted": 3, "result": "limit", "ai_calls": 4})
    _insert(db, "assistant_notifications", {"person_id": person, "kind": "mentioned", "source": "jira",
                                            "ref": "DEV-1", "created_at": NOW})
    _insert(db, "assistant_seen", {"ref": "C1:1729500000.000100", "person_id": person, "created_at": NOW})
    # Defaults.
    assert db.execute("SELECT map_status FROM github_repos").fetchone()[0] == "ready"
    _repo(db, repo_id="5002", full_name="acme/infra", name="infra", status="excluded")
    assert db.execute("SELECT map_status FROM github_repos WHERE repo_id = '5002'").fetchone()[0] == "none"
    assert db.execute("SELECT secret_counts FROM github_files WHERE path = '.env'").fetchone()[0] == "{}"
    assert db.execute("SELECT file_changed FROM repo_map WHERE path = ''").fetchone()[0] == 0
    assert db.execute("SELECT dismissed FROM assistant_notifications").fetchone()[0] == 0


@pytest.mark.parametrize("bad", ["12a", "", "-1", "1.5", "5001 ", "١٢٣"])
def test_k4_github_ids_must_be_digits(db, bad):
    _refused(db, "github_users", {"github_id": bad, "login": "x"})
    _refused(db, "github_repos", {"repo_id": bad, "full_name": "a/b", "name": "b", "status": "allowed"})


@pytest.mark.parametrize("status", ["Allowed", "open", "", "ALLOWED"])
def test_k4_repo_status_is_exactly_allowed_excluded_or_blocked(db, status):
    _refused(db, "github_repos", {"repo_id": "1", "full_name": "a/b", "name": "b", "status": status})
    for good in ("allowed", "excluded", "blocked"):
        _repo(db, repo_id=str({"allowed": 1, "excluded": 2, "blocked": 3}[good]), status=good)


def test_k4_repo_map_status_is_one_of_none_building_ready_error(db):
    _refused(db, "github_repos", {"repo_id": "1", "full_name": "a/b", "name": "b", "status": "allowed",
                                  "map_status": "done"})
    for number, good in enumerate(("none", "building", "ready", "error"), start=10):
        _repo(db, repo_id=str(number), map_status=good)


@pytest.mark.parametrize("bad", ["pull", "push", "owner", "", "Write", "none"])
def test_k4_collaborator_permission_is_one_of_the_five_roles(db, bad):
    _repo(db)
    _github_user(db)
    _refused(db, "github_collaborators", {"repo_id": "5001", "github_id": "777", "permission": bad})


def test_k4_collaborator_rows_need_a_known_repo_and_user_and_are_unique(db):
    _repo(db)
    _github_user(db)
    _refused(db, "github_collaborators", {"repo_id": "9999", "github_id": "777", "permission": "read"})
    _refused(db, "github_collaborators", {"repo_id": "5001", "github_id": "888", "permission": "read"})
    _insert(db, "github_collaborators", {"repo_id": "5001", "github_id": "777", "permission": "read"})
    _refused(db, "github_collaborators", {"repo_id": "5001", "github_id": "777", "permission": "write"})


def test_k4_github_files_checks(db):
    _repo(db)
    base = {"repo_id": "5001", "path": "a.py", "blob_sha": SHA, "size": 1}
    _refused(db, "github_files", base | {"skipped": "huge"})
    _refused(db, "github_files", base | {"is_suspicious": 2})
    _refused(db, "github_files", base | {"repo_id": "9999"})
    for number, good in enumerate(("secret_file", "binary", "too_large")):
        _insert(db, "github_files", base | {"path": f"f{number}", "skipped": good})
    _insert(db, "github_files", base | {"path": "s1", "is_suspicious": 1})
    _insert(db, "github_files", base)
    _refused(db, "github_files", base)  # the primary key (repo_id, path)


@pytest.mark.parametrize("line", ["", "x" * 301, "x" * 1000])
def test_k4_a_repo_map_line_is_1_to_300_characters(db, line):
    _repo(db)
    _refused(db, "repo_map", {"repo_id": "5001", "path": "", "line": line, "updated_at": NOW})


def test_k4_repo_map_other_checks(db):
    _repo(db)
    base = {"repo_id": "5001", "path": "a.py", "line": "ok", "updated_at": NOW}
    _refused(db, "repo_map", base | {"file_changed": 2})
    _refused(db, "repo_map", base | {"repo_id": "9999"})
    _refused(db, "repo_map", base | {"edited_by": 424242})  # no such person
    _insert(db, "repo_map", base)
    _refused(db, "repo_map", base)


def test_k4_repo_map_updates_checks(db):
    _repo(db)
    base = {"repo_id": "5001", "created_at": NOW, "trigger": "added", "files_new": 0, "files_changed": 0,
            "files_deleted": 0, "result": "ok", "ai_calls": 0}
    _refused(db, "repo_map_updates", base | {"trigger": "manual"})
    _refused(db, "repo_map_updates", base | {"result": "success"})
    _refused(db, "repo_map_updates", base | {"repo_id": "9999"})
    for good in ("added", "auto", "rebuild"):
        _insert(db, "repo_map_updates", base | {"trigger": good})
    for good in ("ok", "error", "limit"):
        _insert(db, "repo_map_updates", base | {"result": good})


def test_k4_assistant_notifications_checks(db):
    person = _person(db)
    base = {"person_id": person, "kind": "task_assigned", "source": "slack", "ref": "C1:1", "created_at": NOW}
    _refused(db, "assistant_notifications", base | {"kind": "reminder"})
    _refused(db, "assistant_notifications", base | {"source": "github"})
    _refused(db, "assistant_notifications", base | {"dismissed": 2})
    _refused(db, "assistant_notifications", base | {"person_id": person + 100})
    _insert(db, "assistant_notifications", base)
    _refused(db, "assistant_notifications", base)  # UNIQUE (person_id, kind, ref)
    _insert(db, "assistant_notifications", base | {"kind": "mentioned"})
    _insert(db, "assistant_notifications", base | {"ref": "C1:2", "source": "jira"})


def test_k4_assistant_seen_is_unique_per_message_and_person_and_needs_a_person(db):
    person = _person(db)
    row = {"ref": "DEV-1", "person_id": person, "created_at": NOW}
    _insert(db, "assistant_seen", row)
    _refused(db, "assistant_seen", row)
    _refused(db, "assistant_seen", row | {"person_id": person + 100})


def _audit(step):
    return {"created_at": NOW, "request_id": "ab12", "step": step, "decision": "ok", "duration_ms": 1.5}


@pytest.mark.parametrize("step", ["github_sync", "repo_map", "assistant"])
def test_k4_audit_events_accept_the_new_steps(db, step):
    _insert(db, "audit_events", _audit(step))
    assert db.execute("SELECT count(*) FROM audit_events WHERE step = ?", (step,)).fetchone()[0] == 1


@pytest.mark.parametrize("step", [
    "identity", "authorization", "data_selection", "sanitization", "ask_ai", "response_check", "presentation",
    "slack_sync", "login", "logout", "action",
])
def test_k4_audit_events_still_accept_the_old_steps(db, step):
    _insert(db, "audit_events", _audit(step))


@pytest.mark.parametrize("step", ["", "github", "jira_sync", "GITHUB_SYNC", "bogus"])
def test_k4_audit_events_still_refuse_an_unknown_step(db, step):
    _refused(db, "audit_events", _audit(step))


def test_k4_the_alarm_rule_of_audit_events_is_unchanged(db):
    _insert(db, "audit_events", _audit("sanitization") | {"alarm": 1})
    _refused(db, "audit_events", _audit("repo_map") | {"alarm": 1})


def test_k4_linked_accounts_accept_github(db):
    person = _person(db)
    _insert(db, "linked_accounts", {"person_id": person, "source": "github", "source_account_id": "777",
                                    "link_method": "self", "linked_at": NOW})
    _refused(db, "linked_accounts", {"person_id": person, "source": "gitlab", "source_account_id": "1",
                                     "link_method": "self", "linked_at": NOW})


def test_k4_an_old_version_database_is_refused_so_it_is_recreated_from_the_seed(tmp_path):
    path = tmp_path / "old.db"
    connection = connect(path)
    create_tables(connection)
    connection.execute("PRAGMA user_version = 11")
    connection.commit()
    with pytest.raises(RuntimeError):
        create_tables(connection)
    connection.close()


def test_k4_data_model_doc_has_a_row_for_every_new_table():
    text = (settings.ROOT / "docs" / "data-model.md").read_text(encoding="utf-8")
    for table in NEW_TABLES:
        assert table in text, table
    assert "github_sync" in text and "repo_map" in text and "assistant" in text
    assert f"**{SCHEMA_VERSION}**" in text


# =====================================================================================================================
# K5 · the client has no write method
# =====================================================================================================================

READ_METHODS = {
    "org_repos", "repo", "branch_head", "tree", "blob", "collaborators", "collaborator_permission",
    "path_last_commit_author",
}


def _client_source() -> str:
    path = SERVER / "app" / "github_connector" / "client.py"
    assert path.is_file(), "server/app/github_connector/client.py does not exist"
    return path.read_text(encoding="utf-8")


@pytest.mark.parametrize("word", ["POST", "PUT", "PATCH", "DELETE"])
def test_k5_the_client_source_never_contains_a_write_http_method_word(word):
    assert not re.search(rf"\b{word}\b", _client_source())


def test_k5_the_client_source_does_not_call_a_write_method_of_httpx_either():
    assert not re.search(r"\.(post|put|patch|delete)\s*\(", _client_source())
    assert not re.search(r"""method\s*=\s*["'](?!GET["'])""", _client_source())


def test_k5_the_protocol_has_exactly_the_eight_read_methods():
    gh = _gh()
    names = {n for n, v in vars(gh.GitHubClient).items() if callable(v) and not n.startswith("_")}
    assert names == READ_METHODS


def test_k5_the_real_client_has_no_public_method_besides_the_read_methods():
    gh = _gh()
    names = {n for n, v in inspect.getmembers(gh.HttpxGitHubClient, predicate=inspect.isfunction)
             if not n.startswith("_")}
    assert READ_METHODS <= names
    assert names <= READ_METHODS | {"close"}


def test_k5_every_request_of_every_method_is_a_get():
    client, recorder, _ = make_client(everything_handler, page_size=2)
    calling_everything(client)
    assert {request.method for request in recorder.requests} == {"GET"}
