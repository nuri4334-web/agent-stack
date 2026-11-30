"""S5-10 acceptance tests: Connect Jira with a fake Atlassian (MockTransport). No real network, no real secret.

Test data (S5-01): jira_users acc-ali, acc-ayse, acc-mert; ali -> acc-ali and ayse -> acc-ayse already linked;
acc-mert is linked to nobody. "unlinked" and "admin_linked" have no Jira link.
"""
import json
import logging
import socket
import sqlite3
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app import settings
from app.accounts import connect_jira
from app.accounts.commands import run_command
from app.accounts.rules import hash_session_token

CLIENT_ID = "EXAMPLE-atlassian-client-id"
FAKE_SECRET = "EXAMPLE-atlassian-client-secret"
FAKE_CODE = "EXAMPLE-code-0001"
FAKE_TOKEN = "EXAMPLE-access-token-0001"
FAKE_REFRESH = "EXAMPLE-refresh-token-0001"
REDIRECT = "http://localhost:8000/api/jira/callback"
BASE = "http://localhost:5173"
FREE_ACCOUNT = "acc-mert"


@pytest.fixture(autouse=True)
def _connect_settings(monkeypatch):
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_SECRET", FAKE_SECRET)
    monkeypatch.setattr(settings, "ATLASSIAN_REDIRECT_URI", REDIRECT)
    monkeypatch.setattr(settings, "PUBLIC_BASE_URL", BASE)


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    # Loopback stays open: on Windows the asyncio event loop of the test client connects a local socket pair.
    real_connect = socket.socket.connect

    def refuse(self, address, *args, **kwargs):
        host = address[0] if isinstance(address, tuple) else address
        if host in ("127.0.0.1", "::1", "localhost"):
            return real_connect(self, address, *args, **kwargs)
        raise AssertionError("a test tried to open a real network connection")
    monkeypatch.setattr(socket.socket, "connect", refuse)


class FakeAtlassian:
    """Replaces make_http_client; records requests and answers like Atlassian."""

    def __init__(self, monkeypatch, account_id=FREE_ACCOUNT, token_status=200, token_answer=None, me_answer=None,
                 error=None):
        self.requests: list[httpx.Request] = []
        self.token_status, self.error = token_status, error
        self.token_answer = token_answer if token_answer is not None else {
            "access_token": FAKE_TOKEN, "refresh_token": FAKE_REFRESH, "expires_in": 3600, "scope": "read:me",
            "token_type": "Bearer",
        }
        self.me_answer = me_answer if me_answer is not None else {
            "account_id": account_id, "email": "EXAMPLE@example.com", "name": "Example"}
        monkeypatch.setattr(connect_jira, "make_http_client", self._make)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.error:
            raise self.error
        if request.url.host == "auth.atlassian.com" and request.url.path == "/oauth/token":
            return httpx.Response(self.token_status, json=self.token_answer)
        if request.url.host == "api.atlassian.com" and request.url.path == "/me":
            if request.headers.get("authorization") != f"Bearer {FAKE_TOKEN}":
                return httpx.Response(401, json={"code": 401})
            return httpx.Response(200, json=self.me_answer)
        return httpx.Response(404)

    def _make(self):
        return httpx.Client(transport=httpx.MockTransport(self._handle), timeout=5)


def rows(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def links(person: str, source="jira"):
    return rows(
        "SELECT source_account_id, link_method FROM linked_accounts a JOIN people p ON p.id = a.person_id "
        "WHERE p.username = ? AND a.source = ?", (person, source))


def start(client) -> str:
    response = client.get("/api/jira/connect", follow_redirects=False)
    assert response.status_code == 302
    return parse_qs(urlparse(response.headers["location"]).query)["state"][0]


def callback(client, state, **extra):
    params = {"code": FAKE_CODE, "state": state, **extra}
    return client.get("/api/jira/callback", params=params, follow_redirects=False)


def error_of(response) -> str | None:
    assert response.status_code == 302
    location = response.headers["location"]
    assert location.startswith(f"{BASE}/?")
    query = parse_qs(urlparse(location).query)
    return query.get("connect_error", [None])[0]


def assert_connected(response) -> None:
    assert response.status_code == 302
    assert response.headers["location"] == f"{BASE}/?connected=jira"


# --- K1 ------------------------------------------------------------------------------------------------------------

def test_k1_connect_without_session_is_401(anonymous_client):
    response = anonymous_client().get("/api/jira/connect", follow_redirects=False)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("name", ["ATLASSIAN_CLIENT_ID", "ATLASSIAN_CLIENT_SECRET"])
def test_k1_missing_settings_is_503(client_as, monkeypatch, name):
    monkeypatch.setattr(settings, name, "")
    response = client_as("unlinked").get("/api/jira/connect", follow_redirects=False)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "CONNECT_NOT_CONFIGURED"
    assert rows("SELECT COUNT(*) FROM oauth_states") == [(0,)]


# --- K2 ------------------------------------------------------------------------------------------------------------

def test_k2_authorize_url(client_as):
    response = client_as("unlinked").get("/api/jira/connect", follow_redirects=False)
    assert response.status_code == 302
    url = urlparse(response.headers["location"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://auth.atlassian.com/authorize"
    query = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert query["audience"] == "api.atlassian.com"
    assert query["scope"] == "read:me"
    assert query["client_id"] == CLIENT_ID
    assert query["redirect_uri"] == REDIRECT
    assert query["response_type"] == "code"
    assert query["prompt"] == "consent"
    assert query["state"]
    assert FAKE_SECRET not in response.headers["location"]


def test_k2_state_is_stored_only_as_a_hash(client_as):
    state = start(client_as("unlinked"))
    stored = rows("SELECT provider, state_hash FROM oauth_states")
    assert stored == [("jira", hash_session_token(state))]
    assert state not in stored[0][1]


# --- K3 ------------------------------------------------------------------------------------------------------------

def test_k3_successful_connect_links_and_dev_works(client_as, monkeypatch, sent_to_ai):
    fake = FakeAtlassian(monkeypatch)
    execute("INSERT INTO jira_project_access (project_id, account_id, updated_at) VALUES ('10001', ?, 'x')",
            (FREE_ACCOUNT,))
    client = client_as("admin_linked")
    assert client.get("/api/auth/me").json()["jira_linked"] is False
    assert_connected(callback(client, start(client)))
    assert links("admin_linked") == [(FREE_ACCOUNT, "self")]
    assert client.get("/api/auth/me").json()["jira_linked"] is True
    assert [p["key"] for p in client.get("/api/jira/projects").json()["projects"]] == ["DEV"]
    body = client.post("/api/ask", json={"question": "@DEV'i özetle"}).json()
    assert body["status"] == "ok" and body["sources"]
    token_request, me_request = fake.requests
    assert str(token_request.url) == "https://auth.atlassian.com/oauth/token"
    assert json.loads(token_request.content) == {
        "grant_type": "authorization_code", "client_id": CLIENT_ID, "client_secret": FAKE_SECRET,
        "code": FAKE_CODE, "redirect_uri": REDIRECT,
    }
    assert str(me_request.url) == "https://api.atlassian.com/me"


def test_k3_connecting_again_replaces_the_own_link(client_as, monkeypatch):
    FakeAtlassian(monkeypatch, account_id=FREE_ACCOUNT)
    execute("DELETE FROM linked_accounts WHERE source = 'jira' AND source_account_id = 'acc-ali'")
    client = client_as("ayse")
    assert_connected(callback(client, start(client)))
    assert links("ayse") == [(FREE_ACCOUNT, "self")]


def test_k3_the_same_account_again_is_fine(client_as, monkeypatch):
    FakeAtlassian(monkeypatch, account_id="acc-ali")
    client = client_as("ali")
    assert_connected(callback(client, start(client)))
    assert links("ali") == [("acc-ali", "self")]


# --- K4 ------------------------------------------------------------------------------------------------------------

def test_k4_state_used_twice(client_as, monkeypatch):
    FakeAtlassian(monkeypatch)
    client = client_as("unlinked")
    state = start(client)
    assert_connected(callback(client, state))
    assert error_of(callback(client, state)) == "STATE_INVALID"


def test_k4_state_expired(client_as, monkeypatch):
    fake = FakeAtlassian(monkeypatch)
    client = client_as("unlinked")
    state = start(client)
    old = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    execute("UPDATE oauth_states SET expires_at = ?", (old,))
    assert error_of(callback(client, state)) == "STATE_INVALID"
    assert fake.requests == [] and links("unlinked") == []


def test_k4_state_of_another_person(client_as, monkeypatch):
    fake = FakeAtlassian(monkeypatch)
    state = start(client_as("admin_linked"))
    assert error_of(callback(client_as("unlinked"), state)) == "STATE_INVALID"
    assert fake.requests == [] and links("unlinked") == [] and links("admin_linked") == []


def test_k4_slack_state_is_not_a_jira_state(client_as, monkeypatch):
    fake = FakeAtlassian(monkeypatch)
    monkeypatch.setattr(settings, "SLACK_CLIENT_ID", "EXAMPLE-slack-id")
    monkeypatch.setattr(settings, "SLACK_CLIENT_SECRET", "EXAMPLE-slack-secret")
    monkeypatch.setattr(settings, "SLACK_TEAM_ID", "T0EXAMPLE1")
    client = client_as("unlinked")
    response = client.get("/api/slack/connect", follow_redirects=False)
    state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
    assert error_of(callback(client, state)) == "STATE_INVALID"
    assert fake.requests == []


def test_k4_no_session(client_as, anonymous_client, monkeypatch):
    fake = FakeAtlassian(monkeypatch)
    state = start(client_as("unlinked"))
    assert error_of(callback(anonymous_client(), state)) == "STATE_INVALID"
    assert fake.requests == []


@pytest.mark.parametrize("extra", [{"error": "access_denied"}, {"code": ""}])
def test_k4_user_cancelled(client_as, monkeypatch, extra):
    fake = FakeAtlassian(monkeypatch)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client), **extra)) == "PROVIDER_REFUSED"
    assert fake.requests == [] and links("unlinked") == []


@pytest.mark.parametrize("kwargs", [
    {"token_status": 401},
    {"token_answer": {"error": "invalid_grant"}},
    {"me_answer": {"name": "no id"}},
    {"me_answer": {"account_id": ""}},
    {"error": httpx.ConnectTimeout("timeout")},
])
def test_k4_provider_problems_are_provider_refused(client_as, monkeypatch, kwargs):
    FakeAtlassian(monkeypatch, **kwargs)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert links("unlinked") == []


# --- K5 ------------------------------------------------------------------------------------------------------------

def test_k5_unknown_account(client_as, monkeypatch):
    FakeAtlassian(monkeypatch, account_id="acc-not-on-our-site")
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "UNKNOWN_ACCOUNT"
    assert links("unlinked") == []


def test_k5_account_taken(client_as, monkeypatch):
    FakeAtlassian(monkeypatch, account_id="acc-ali")
    client = client_as("ayse")
    assert error_of(callback(client, start(client))) == "ACCOUNT_TAKEN"
    assert links("ayse") == [("acc-ayse", "admin")]  # the old link stays
    assert links("ali") == [("acc-ali", "admin")]


# --- K6 ------------------------------------------------------------------------------------------------------------

def test_k6_slack_and_jira_links_do_not_touch_each_other(client_as, monkeypatch):
    FakeAtlassian(monkeypatch)
    client = client_as("admin_linked")
    slack_before = links("admin_linked", "slack")
    assert slack_before
    assert_connected(callback(client, start(client)))
    assert links("admin_linked", "slack") == slack_before
    assert links("admin_linked", "jira") == [(FREE_ACCOUNT, "self")]
    me = client.get("/api/auth/me").json()
    assert me["slack_linked"] is True and me["jira_linked"] is True


# --- K7 ------------------------------------------------------------------------------------------------------------

def test_k7_no_token_or_secret_anywhere(client_as, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    FakeAtlassian(monkeypatch)
    client = client_as("unlinked")
    connect_response = client.get("/api/jira/connect", follow_redirects=False)
    state = parse_qs(urlparse(connect_response.headers["location"]).query)["state"][0]
    response = callback(client, state)
    assert_connected(response)
    secrets = [FAKE_SECRET, FAKE_TOKEN, FAKE_REFRESH, FAKE_CODE, state]
    # The test client's own "httpx" log prints the URL it calls; that is the browser side, not a server log.
    server_log = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for secret in secrets:
        assert secret not in server_log
        assert secret not in response.headers["location"]
        assert secret not in response.text
    for secret in [FAKE_SECRET, FAKE_TOKEN, FAKE_REFRESH]:
        assert secret not in connect_response.headers["location"]
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        dump = "\n".join(connection.iterdump())
    finally:
        connection.close()
    for secret in secrets:
        assert secret not in dump


def test_k7_a_provider_error_logs_only_the_type(client_as, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    FakeAtlassian(monkeypatch, error=httpx.ConnectError(f"failed with {FAKE_TOKEN}"))
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert FAKE_TOKEN not in caplog.text
    assert "ConnectError" in caplog.text


# --- K8 ------------------------------------------------------------------------------------------------------------

def run(*argv):
    output: list[str] = []
    code = run_command(
        list(argv), database_path=settings.DATABASE_PATH, now=lambda: datetime(2026, 11, 30, tzinfo=timezone.utc),
        write=output.append, read_password=lambda prompt: pytest.fail("no password needed"),
    )
    return code, output


def test_k8_link_jira_command_links(fixture_accounts):
    code, output = run("link-jira", "--username", "unlinked", "--account-id", FREE_ACCOUNT)
    assert code == 0, output
    assert links("unlinked") == [(FREE_ACCOUNT, "admin")]


def test_k8_link_jira_command_unknown_account(fixture_accounts):
    code, output = run("link-jira", "--username", "unlinked", "--account-id", "acc-nobody")
    assert code == 2
    assert links("unlinked") == []


def test_k8_link_jira_command_taken_account(fixture_accounts):
    code, _ = run("link-jira", "--username", "unlinked", "--account-id", "acc-ali")
    assert code == 2
    assert links("unlinked") == []
