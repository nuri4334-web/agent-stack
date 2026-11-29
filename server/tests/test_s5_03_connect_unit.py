"""S5-03 own tests: Connect Slack with a fake Slack (MockTransport). No real network, no real secret."""
import json
import logging
import socket
import sqlite3
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app import settings
from app.accounts import connect_slack, invites
from app.database.schema import connect

TEAM = "T0EXAMPLE1"
FAKE_SECRET = "EXAMPLE-client-secret"
FAKE_CODE = "EXAMPLE-code"
FAKE_TOKEN = "EXAMPLE-access-token"
USER_ALI = "U0CA5HH3M1V"
USER_AYSE = "U0CAQKKLXTN"
FREE_USER = "U0CFREEEXAM"  # in slack_users, linked to nobody
NEW_USER = "U0CNEWEXAMP"
NOW = datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)
BASE = "http://localhost:5173"


@pytest.fixture(autouse=True)
def _connect_settings(monkeypatch):
    monkeypatch.setattr(settings, "SLACK_CLIENT_ID", "EXAMPLE-client-id")
    monkeypatch.setattr(settings, "SLACK_CLIENT_SECRET", FAKE_SECRET)
    monkeypatch.setattr(settings, "SLACK_TEAM_ID", TEAM)
    monkeypatch.setattr(settings, "PUBLIC_BASE_URL", BASE)


@pytest.fixture(autouse=True)
def _extra_slack_users(_temporary_database):
    connection = connect(_temporary_database)
    for slack_id in (FREE_USER, NEW_USER):
        connection.execute(
            "INSERT INTO slack_users (slack_id, display_name, real_name, is_bot) VALUES (?, 'x', 'x', 0)", (slack_id,))
    connection.commit()
    connection.close()


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("a test tried to open a real network connection")
    monkeypatch.setattr(socket.socket, "connect", refuse)


class FakeSlack:
    """Replaces make_http_client; records requests and answers like Slack."""

    def __init__(self, monkeypatch, user=FREE_USER, team=TEAM, token_answer=None, info_answer=None, error=None):
        self.requests: list[httpx.Request] = []
        self.clients = 0
        self.user, self.team, self.error = user, team, error
        self.token_answer = token_answer if token_answer is not None else {"ok": True, "access_token": FAKE_TOKEN}
        self.info_answer = info_answer if info_answer is not None else {
            "ok": True, "https://slack.com/user_id": user, "https://slack.com/team_id": team}
        monkeypatch.setattr(connect_slack, "make_http_client", self._make)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.error:
            raise self.error
        answer = self.token_answer if request.url.path.endswith("openid.connect.token") else self.info_answer
        if isinstance(answer, (bytes, str)):
            return httpx.Response(200, content=answer)
        return httpx.Response(200, json=answer)

    def _make(self):
        self.clients += 1
        return httpx.Client(transport=httpx.MockTransport(self._handle), timeout=5)


def _start(client) -> str:
    response = client.get("/api/slack/connect", follow_redirects=False)
    assert response.status_code == 302
    return parse_qs(urlparse(response.headers["location"]).query)["state"][0]


def _callback(client, state, **extra):
    params = {"code": FAKE_CODE, "state": state, **extra}
    return client.get("/api/slack/callback", params=params, follow_redirects=False)


def _links(person: str, source="slack"):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(
            "SELECT source_account_id, link_method FROM linked_accounts a JOIN people p ON p.id = a.person_id "
            "WHERE p.username = ? AND a.source = ?", (person, source)).fetchall()
    finally:
        connection.close()


def test_authorize_url_parameters_and_nonce(client_as, monkeypatch):
    settings.SLACK_REDIRECT_URI = "http://localhost:8000/api/slack/callback"
    response = client_as("unlinked").get("/api/slack/connect", follow_redirects=False)
    assert response.status_code == 302
    url = urlparse(response.headers["location"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://slack.com/openid/connect/authorize"
    query = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert query["response_type"] == "code" and query["scope"] == "openid profile"
    assert query["client_id"] == "EXAMPLE-client-id" and query["team"] == TEAM
    assert query["redirect_uri"] == "http://localhost:8000/api/slack/callback"
    assert query["nonce"] and query["nonce"] != query["state"]
    assert FAKE_SECRET not in response.headers["location"]


def test_connect_without_session_or_settings(anonymous_client, client_as, monkeypatch):
    assert anonymous_client().get("/api/slack/connect", follow_redirects=False).status_code == 401
    monkeypatch.setattr(settings, "SLACK_TEAM_ID", "")
    response = client_as("ali").get("/api/slack/connect", follow_redirects=False)
    assert response.status_code == 503 and response.json()["error"]["code"] == "CONNECT_NOT_CONFIGURED"
    connection = sqlite3.connect(settings.DATABASE_PATH)
    assert connection.execute("SELECT COUNT(*) FROM oauth_states").fetchone()[0] == 0


def test_token_request_form_and_single_client(client_as, monkeypatch):
    fake = FakeSlack(monkeypatch)
    client = client_as("unlinked")
    response = _callback(client, _start(client))
    assert response.headers["location"] == f"{BASE}/?connected=slack"
    assert fake.clients == 1 and len(fake.requests) == 2
    token_request, info_request = fake.requests
    assert token_request.method == "POST" and str(token_request.url) == "https://slack.com/api/openid.connect.token"
    form = {k: v[0] for k, v in parse_qs(token_request.content.decode()).items()}
    assert form == {"client_id": "EXAMPLE-client-id", "client_secret": FAKE_SECRET, "code": FAKE_CODE,
                    "redirect_uri": settings.SLACK_REDIRECT_URI}
    assert info_request.method == "GET" and str(info_request.url) == "https://slack.com/api/openid.connect.userInfo"
    assert info_request.headers["authorization"] == f"Bearer {FAKE_TOKEN}"
    assert _links("unlinked") == [(FREE_USER, "self")]


def test_success_links_as_self_and_replaces_old_link(client_as, monkeypatch):
    FakeSlack(monkeypatch, user=FREE_USER)
    client = client_as("unlinked")
    assert _callback(client, _start(client)).headers["location"].endswith("?connected=slack")
    assert _links("unlinked") == [(FREE_USER, "self")]
    # Same person, other account: the old link is replaced in one step.
    FakeSlack(monkeypatch, user=NEW_USER)
    assert _callback(client, _start(client)).headers["location"].endswith("?connected=slack")
    assert _links("unlinked") == [(NEW_USER, "self")]
    assert _callback(client, _start(client)).headers["location"].endswith("?connected=slack")  # same account again
    assert _links("unlinked") == [(NEW_USER, "self")]


def test_same_person_same_account_again_is_ok(client_as, monkeypatch):
    FakeSlack(monkeypatch, user=USER_ALI)
    client = client_as("ali")
    assert _callback(client, _start(client)).headers["location"].endswith("?connected=slack")
    assert _links("ali") == [(USER_ALI, "self")]  # replaced by the person's own link


@pytest.mark.parametrize("bad", [
    b"not json", {"ok": False, "error": "invalid_code"}, {"ok": True}, {"ok": True, "access_token": ""},
    {"ok": True, "access_token": 5}, [], "null",
])
def test_bad_token_answers_are_provider_refused(client_as, monkeypatch, bad):
    fake = FakeSlack(monkeypatch, token_answer=bad)
    client = client_as("unlinked")
    response = _callback(client, _start(client))
    assert response.status_code == 302 and response.headers["location"] == f"{BASE}/?connect_error=PROVIDER_REFUSED"
    assert fake.clients == 1 and _links("unlinked") == []


@pytest.mark.parametrize("bad", [
    b"<html>", {"ok": False}, {"ok": True}, {"ok": True, "https://slack.com/user_id": USER_AYSE},
    {"ok": True, "https://slack.com/user_id": 7, "https://slack.com/team_id": TEAM},
    {"ok": True, "https://slack.com/user_id": "", "https://slack.com/team_id": TEAM},
])
def test_bad_userinfo_answers_are_provider_refused(client_as, monkeypatch, bad):
    FakeSlack(monkeypatch, info_answer=bad)
    client = client_as("unlinked")
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=PROVIDER_REFUSED")
    assert _links("unlinked") == []


@pytest.mark.parametrize("error", [httpx.ConnectError("x"), httpx.ReadTimeout("x"), RuntimeError("boom")])
def test_network_errors_never_500(client_as, monkeypatch, caplog, error):
    FakeSlack(monkeypatch, error=error)
    client = client_as("unlinked")
    with caplog.at_level(logging.DEBUG):
        response = _callback(client, _start(client))
    assert response.status_code == 302 and response.headers["location"].endswith("connect_error=PROVIDER_REFUSED")
    assert "boom" not in caplog.text and FAKE_SECRET not in caplog.text


def test_user_cancelled_or_no_code_never_calls_slack(client_as, monkeypatch):
    fake = FakeSlack(monkeypatch)
    client = client_as("ali")
    before = _links("ali")
    state = _start(client)
    response = client.get("/api/slack/callback", params={"error": "access_denied", "state": state}, follow_redirects=False)
    assert response.headers["location"].endswith("connect_error=PROVIDER_REFUSED")
    state = _start(client)
    response = client.get("/api/slack/callback", params={"state": state}, follow_redirects=False)
    assert response.headers["location"].endswith("connect_error=PROVIDER_REFUSED")
    assert fake.clients == 0 and _links("ali") == before


def test_state_problems_never_call_slack(client_as, anonymous_client, monkeypatch):
    fake = FakeSlack(monkeypatch)
    ali, ayse = client_as("ali"), client_as("ayse")
    state = _start(ali)
    assert _callback(ayse, state).headers["location"].endswith("connect_error=STATE_INVALID")  # other person's
    assert fake.clients == 0
    state2 = _start(ali)
    _callback(ali, state2)
    calls_after_first_use = fake.clients
    assert _callback(ali, state2).headers["location"].endswith("connect_error=STATE_INVALID")  # used
    assert _callback(ali, "x" * 43).headers["location"].endswith("connect_error=STATE_INVALID")  # unknown
    assert _callback(ali, "bad!").headers["location"].endswith("connect_error=STATE_INVALID")  # malformed
    state3 = _start(ali)
    assert _callback(anonymous_client(), state3).headers["location"].endswith("connect_error=STATE_INVALID")  # no session
    assert fake.clients == calls_after_first_use  # none of the refused callbacks reached Slack


def test_expired_state(client_as, monkeypatch):
    fake = FakeSlack(monkeypatch)
    client = client_as("ali")
    state = _start(client)
    connection = connect(settings.DATABASE_PATH)
    connection.execute("UPDATE oauth_states SET expires_at = '2000-01-01T00:00:00+00:00'")
    connection.commit()
    connection.close()
    assert _callback(client, state).headers["location"].endswith("connect_error=STATE_INVALID")
    assert fake.clients == 0


def test_wrong_workspace_unknown_and_taken(client_as, monkeypatch):
    client = client_as("unlinked")
    FakeSlack(monkeypatch, team="T0OTHEREXAM")
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=WRONG_WORKSPACE")
    FakeSlack(monkeypatch, user="U0NOTINDB00")
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=UNKNOWN_ACCOUNT")
    connection = connect(settings.DATABASE_PATH)
    connection.execute("INSERT INTO slack_users (slack_id, display_name, real_name, is_bot) VALUES ('U0BOTEXAMPL','b','b',1)")
    connection.commit()
    connection.close()
    FakeSlack(monkeypatch, user="U0BOTEXAMPL")
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=UNKNOWN_ACCOUNT")
    FakeSlack(monkeypatch, user=USER_ALI)  # ali's account belongs to ali
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=ACCOUNT_TAKEN")
    assert _links("unlinked") == []


def test_failed_relink_keeps_old_link(client_as, monkeypatch):
    FakeSlack(monkeypatch, user=USER_AYSE)
    client = client_as("ali")  # ali is linked to USER_ALI; wants ayse's account
    assert _callback(client, _start(client)).headers["location"].endswith("connect_error=ACCOUNT_TAKEN")
    assert [row[0] for row in _links("ali")] == [USER_ALI]


def test_redirect_ignores_request_values_and_leaks_nothing(client_as, monkeypatch, caplog):
    FakeSlack(monkeypatch)
    client = client_as("unlinked")
    state = _start(client)
    with caplog.at_level(logging.DEBUG):
        response = _callback(client, state, redirect_uri="https://evil.example/x", next="https://evil.example")
    location = response.headers["location"]
    assert location == f"{BASE}/?connected=slack"
    for secret in (FAKE_TOKEN, FAKE_SECRET, FAKE_CODE, state):
        # Server logs only (the test client's own httpx log line shows the request it sends, not the server).
        server_log = "\n".join(r.getMessage() for r in caplog.records if r.name in ("agentstack", "uvicorn.access"))
        assert secret not in location and secret not in server_log and secret not in response.text
    connection = sqlite3.connect(settings.DATABASE_PATH)
    dump = "\n".join(connection.iterdump())
    for secret in (FAKE_TOKEN, FAKE_SECRET, FAKE_CODE, state):
        assert secret not in dump


def test_unexpected_error_is_logged_by_type_only(client_as, monkeypatch, caplog):
    def explode(*_a, **_k):
        raise ValueError("secret-detail-EXAMPLE")
    monkeypatch.setattr(connect_slack, "finish_callback", explode)
    client = client_as("ali")
    with caplog.at_level(logging.DEBUG):
        response = _callback(client, "x" * 43)
    assert response.status_code == 302 and response.headers["location"].endswith("connect_error=PROVIDER_REFUSED")
    assert "ValueError" in caplog.text and "secret-detail-EXAMPLE" not in caplog.text
    assert all(r.exc_info is None for r in caplog.records if r.name == "agentstack")


def test_slack_user_can_ask_after_connect(client_as, monkeypatch):
    FakeSlack(monkeypatch, user=USER_ALI)
    # Ali links her own account again and can still ask.
    client = client_as("ali")
    assert _callback(client, _start(client)).headers["location"].endswith("?connected=slack")
    assert client.post("/api/ask", json={"question": "#dev'i özetle"}).status_code == 200


# --- the access log ---

def _filtered(path: str) -> str:
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:1", "GET", path, "1.1", 302), None)
    assert invites.InviteTokenLogFilter().filter(record)
    return record.getMessage()


@pytest.mark.parametrize("provider", ["slack", "jira"])
def test_access_log_hides_code_and_state_only(provider):
    line = _filtered(f"/api/{provider}/callback?code=SECRETCODE&state=SECRETSTATE&error=access_denied")
    assert "SECRETCODE" not in line and "SECRETSTATE" not in line
    assert "error=access_denied" in line and "GET" in line and "302" in line
    assert f"/api/{provider}/callback?code=[hidden]&state=[hidden]&error=access_denied" in line


def test_access_log_other_paths_and_lookalike_names_unchanged():
    assert "code=abc" in _filtered("/api/other?code=abc")
    line = _filtered("/api/slack/callback?zipcode=12345&state=S&error=x")
    assert "zipcode=12345" in line and "state=[hidden]" in line
    assert "[hidden]" not in _filtered("/api/slack/connect")
