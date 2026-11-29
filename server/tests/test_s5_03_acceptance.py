"""S5-03 acceptance tests ("Connect Slack": OpenID Connect sign-in with Slack links the person's Slack account).

Written before the code by the test chat (A) from the card S5-03 and the fixed interface v6 (9f).
Slack is faked with httpx.MockTransport; any real network use fails the test (K8).

Technical points fixed by A (they are in the Claude Code prompt as well):
- `app.accounts.connect_slack.make_http_client()` returns the `httpx.Client` used for the two Slack calls; the tests
  replace it with a client on a MockTransport. The code calls it once per callback and closes the client.
- Every callback answer is a 302 to PUBLIC_BASE_URL (never to an address taken from the request).
- With an invalid state Slack is never called (no token exchange).
- A bot account of `slack_users` (is_bot = 1) cannot be connected: UNKNOWN_ACCOUNT.
- A network error or a non-JSON / `ok: false` answer of Slack in either call → PROVIDER_REFUSED (never a 500).
- `code` and `state` in the query string of `/api/slack/callback` (and `/api/jira/callback`) are hidden in the uvicorn
  access log, with the same filter as the invite token (S5-02).
"""
import hashlib
import logging
import sqlite3
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from app import settings

TEAM = "T0TESTTEAM"
CLIENT_ID = "1111111111.2222222222"
CLIENT_SECRET = "FAKEclientSECRET0000EXAMPLE0000"
ACCESS_TOKEN = "xoxp-FAKE-access-token-0000-EXAMPLE"
FREE_USER = "U0C82UDJNQK"  # in slack_users, not linked to anybody, member of #dev
BOT_USER = "U0C9UDSFKUP"
ALI_SLACK = "U0CA5HH3M1V"
PUBLIC = "http://localhost:5173"
AUTHORIZE = "https://slack.com/openid/connect/authorize"
TOKEN_URL = "https://slack.com/api/openid.connect.token"
USERINFO_URL = "https://slack.com/api/openid.connect.userInfo"


# --- fake Slack -----------------------------------------------------------------------------------------------------

class FakeSlack:
    def __init__(self):
        self.user_id = FREE_USER
        self.team_id = TEAM
        self.token_answer: object = None  # None: a good answer
        self.userinfo_answer: object = None
        self.calls: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        url = str(request.url).split("?")[0]
        if url == TOKEN_URL and request.method == "POST":
            if isinstance(self.token_answer, Exception):
                raise self.token_answer
            if self.token_answer is not None:
                return self.token_answer
            body = request.content.decode()
            assert "code=good-code" in body
            return httpx.Response(200, json={"ok": True, "access_token": ACCESS_TOKEN, "token_type": "Bearer",
                                             "id_token": "header.payload.signature"})
        if url == USERINFO_URL:
            if isinstance(self.userinfo_answer, Exception):
                raise self.userinfo_answer
            if self.userinfo_answer is not None:
                return self.userinfo_answer
            if request.headers.get("Authorization") != f"Bearer {ACCESS_TOKEN}":
                return httpx.Response(200, json={"ok": False, "error": "invalid_auth"})
            return httpx.Response(200, json={
                "ok": True, "sub": self.user_id, "https://slack.com/user_id": self.user_id,
                "https://slack.com/team_id": self.team_id, "name": "Musa Ok",
            })
        return httpx.Response(404, json={"ok": False, "error": "unknown_method"})


@pytest.fixture
def slack(monkeypatch, fixture_accounts):
    from app.accounts import connect_slack  # noqa: PLC0415  (does not exist before S5-03)

    fake = FakeSlack()

    def no_network(self, request):
        raise AssertionError(f"real network call: {request.url}")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", no_network)  # K8
    monkeypatch.setattr(connect_slack, "make_http_client", lambda: httpx.Client(transport=httpx.MockTransport(fake.handler)))
    monkeypatch.setattr(settings, "SLACK_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "SLACK_CLIENT_SECRET", CLIENT_SECRET)
    monkeypatch.setattr(settings, "SLACK_TEAM_ID", TEAM)
    monkeypatch.setattr(settings, "PUBLIC_BASE_URL", PUBLIC)
    return fake


# --- helpers ---------------------------------------------------------------------------------------------------------

def rows(sql: str, params=()) -> list[tuple]:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql: str, params=()) -> None:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def all_text_in_database() -> str:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        parts = []
        for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
            for row in connection.execute(f"SELECT * FROM {table}").fetchall():
                parts.extend(str(v) for v in row if isinstance(v, str))
        return "\n".join(parts)
    finally:
        connection.close()


def connect(client) -> str:
    """Starts Connect Slack; returns the state from the authorize URL."""
    r = client.get("/api/slack/connect", follow_redirects=False)
    assert r.status_code == 302, r.text
    query = parse_qs(urlsplit(r.headers["location"]).query)
    return query["state"][0]


def callback(client, **params) -> str:
    r = client.get("/api/slack/callback", params=params, follow_redirects=False)
    assert r.status_code == 302, r.text
    return r.headers["location"]


def connect_error(location: str) -> str | None:
    assert location.startswith(PUBLIC + "/"), location
    return parse_qs(urlsplit(location).query).get("connect_error", [None])[0]


def slack_links() -> list[tuple]:
    return rows("SELECT p.username, l.source_account_id, l.link_method FROM linked_accounts l "
                "JOIN people p ON p.id = l.person_id WHERE l.source = 'slack' ORDER BY p.username")


# --- K1 --------------------------------------------------------------------------------------------------------------

def test_k1_connect_needs_a_session(slack, anonymous_client):
    r = anonymous_client().get("/api/slack/connect", follow_redirects=False)
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("missing", ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_TEAM_ID"])
def test_k1_connect_without_settings_is_503(slack, client_as, monkeypatch, missing):
    monkeypatch.setattr(settings, missing, "")
    r = client_as("unlinked").get("/api/slack/connect", follow_redirects=False)
    assert r.status_code == 503 and r.json()["error"]["code"] == "CONNECT_NOT_CONFIGURED"
    assert rows("SELECT count(*) FROM oauth_states") == [(0,)]


# --- K2 --------------------------------------------------------------------------------------------------------------

def test_k2_connect_redirects_to_slack_with_a_hashed_state(slack, client_as):
    r = client_as("unlinked").get("/api/slack/connect", follow_redirects=False)
    assert r.status_code == 302
    location = urlsplit(r.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == AUTHORIZE
    query = {k: v[0] for k, v in parse_qs(location.query).items()}
    assert query["response_type"] == "code"
    assert set(query["scope"].split()) == {"openid", "profile"}
    assert query["client_id"] == CLIENT_ID and query["team"] == TEAM
    assert query["redirect_uri"] == settings.SLACK_REDIRECT_URI
    assert query["nonce"] and query["state"] and query["nonce"] != query["state"]
    assert len(query["state"]) >= 43
    assert CLIENT_SECRET not in r.headers["location"]
    state_rows = rows("SELECT provider, state_hash, used_at FROM oauth_states")
    assert state_rows == [("slack", hashlib.sha256(query["state"].encode()).hexdigest(), None)]
    assert query["state"] not in all_text_in_database()
    assert slack.calls == []


# --- K3 --------------------------------------------------------------------------------------------------------------

def test_k3_a_good_callback_links_the_account(slack, client_as):
    client = client_as("unlinked")
    state = connect(client)
    location = callback(client, code="good-code", state=state)
    assert location == f"{PUBLIC}/?connected=slack"
    assert ("unlinked", FREE_USER, "self") in slack_links()
    assert [c.url.path for c in slack.calls] == ["/api/openid.connect.token", "/api/openid.connect.userInfo"]
    token_body = parse_qs(slack.calls[0].content.decode())
    assert token_body["code"] == ["good-code"]
    assert token_body["redirect_uri"] == [settings.SLACK_REDIRECT_URI]
    me = client.get("/api/auth/me").json()
    assert me["slack_linked"] is True
    answer = client.post("/api/ask", json={"question": "#dev'i özetle"}).json()
    assert answer["status"] == "ok" and {s["channel"] for s in answer["sources"]} == {"dev"}


def test_k3_a_new_link_replaces_the_old_one_of_the_same_person(slack, client_as):
    client = client_as("ali")
    callback(client, code="good-code", state=connect(client))
    ali_links = [link for link in slack_links() if link[0] == "ali"]
    assert ali_links == [("ali", FREE_USER, "self")]
    assert ALI_SLACK not in {link[1] for link in slack_links()}


def test_k3_connecting_the_same_account_again_works(slack, client_as):
    slack.user_id = ALI_SLACK
    client = client_as("ali")
    assert callback(client, code="good-code", state=connect(client)) == f"{PUBLIC}/?connected=slack"
    assert [link for link in slack_links() if link[0] == "ali"] == [("ali", ALI_SLACK, "self")]


# --- K4 --------------------------------------------------------------------------------------------------------------

def test_k4_a_state_works_once(slack, client_as):
    client = client_as("unlinked")
    state = connect(client)
    assert connect_error(callback(client, code="good-code", state=state)) is None
    calls = len(slack.calls)
    assert connect_error(callback(client, code="good-code", state=state)) == "STATE_INVALID"
    assert len(slack.calls) == calls


def test_k4_an_expired_state(slack, client_as):
    client = client_as("unlinked")
    state = connect(client)
    execute("UPDATE oauth_states SET expires_at = '2000-01-01T00:00:00+00:00'")
    assert connect_error(callback(client, code="good-code", state=state)) == "STATE_INVALID"
    assert slack.calls == [] and ("unlinked", FREE_USER, "self") not in slack_links()


def test_k4_another_persons_state(slack, client_as):
    ayse = client_as("ayse")
    stolen = connect(ayse)
    unlinked = client_as("unlinked")
    assert connect_error(callback(unlinked, code="good-code", state=stolen)) == "STATE_INVALID"
    assert slack.calls == [] and [link for link in slack_links() if link[0] == "unlinked"] == []
    # The owner can still use it (another person's try does not use it up).
    assert connect_error(callback(ayse, code="good-code", state=stolen)) is None


def test_k4_callback_without_a_session(slack, client_as, anonymous_client):
    state = connect(client_as("unlinked"))
    assert connect_error(callback(anonymous_client(), code="good-code", state=state)) == "STATE_INVALID"
    assert slack.calls == []


@pytest.mark.parametrize("state", ["", "x", "A" * 43, "../../etc"])
def test_k4_unknown_or_malformed_state(slack, client_as, state):
    client = client_as("unlinked")
    connect(client)
    assert connect_error(callback(client, code="good-code", state=state)) == "STATE_INVALID"
    assert slack.calls == []


def test_k4_no_state_parameter(slack, client_as):
    client = client_as("unlinked")
    connect(client)
    assert connect_error(callback(client, code="good-code")) == "STATE_INVALID"


def test_k4_a_jira_state_does_not_work_for_slack(slack, client_as):
    from app.accounts.oauth_state import new_state  # noqa: PLC0415
    from datetime import datetime, timezone  # noqa: PLC0415

    client = client_as("unlinked")
    person_id = rows("SELECT id FROM people WHERE username = 'unlinked'")[0][0]
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        jira_state = new_state(connection, person_id, "jira", datetime.now(timezone.utc))
    finally:
        connection.close()
    assert connect_error(callback(client, code="good-code", state=jira_state)) == "STATE_INVALID"


# --- K5 --------------------------------------------------------------------------------------------------------------

def test_k5_the_user_cancelled(slack, client_as):
    client = client_as("ali")
    before = slack_links()
    assert connect_error(callback(client, error="access_denied", state=connect(client))) == "PROVIDER_REFUSED"
    assert slack_links() == before and slack.calls == []


def test_k5_no_code(slack, client_as):
    client = client_as("unlinked")
    assert connect_error(callback(client, state=connect(client))) == "PROVIDER_REFUSED"
    assert slack.calls == []


@pytest.mark.parametrize("which, answer", [
    ("token", httpx.Response(200, json={"ok": False, "error": "invalid_code"})),
    ("token", httpx.Response(500, text="oops")),
    ("token", httpx.Response(200, text="not json")),
    ("token", httpx.ConnectError("no route")),
    ("token", httpx.ReadTimeout("slow")),
    ("userinfo", httpx.Response(200, json={"ok": False, "error": "invalid_auth"})),
    ("userinfo", httpx.Response(200, json={"ok": True})),
    ("userinfo", httpx.ConnectError("no route")),
])
def test_k5_a_failing_slack_call(slack, client_as, which, answer):
    setattr(slack, f"{which}_answer", answer)
    client = client_as("unlinked")
    before = slack_links()
    assert connect_error(callback(client, code="good-code", state=connect(client))) == "PROVIDER_REFUSED"
    assert slack_links() == before


# --- K6 --------------------------------------------------------------------------------------------------------------

def test_k6_another_workspace(slack, client_as):
    slack.team_id = "T0OTHERTEAM"
    client = client_as("unlinked")
    before = slack_links()
    assert connect_error(callback(client, code="good-code", state=connect(client))) == "WRONG_WORKSPACE"
    assert slack_links() == before


@pytest.mark.parametrize("user_id", ["U0NOTEXIST1", BOT_USER])
def test_k6_unknown_or_bot_account(slack, client_as, user_id):
    slack.user_id = user_id
    client = client_as("unlinked")
    before = slack_links()
    assert connect_error(callback(client, code="good-code", state=connect(client))) == "UNKNOWN_ACCOUNT"
    assert slack_links() == before


def test_k6_an_account_linked_to_another_person(slack, client_as):
    slack.user_id = ALI_SLACK
    client = client_as("unlinked")
    before = slack_links()
    assert connect_error(callback(client, code="good-code", state=connect(client))) == "ACCOUNT_TAKEN"
    assert slack_links() == before


def test_k6_the_redirect_never_leaves_the_app(slack, client_as):
    client = client_as("unlinked")
    state = connect(client)
    for extra in ({"redirect_uri": "https://evil.example"}, {"next": "https://evil.example"}):
        location = callback(client, code="good-code", state=state, **extra)
        assert location.startswith(PUBLIC + "/") and "evil" not in location


# --- K7 --------------------------------------------------------------------------------------------------------------

def test_k7_no_token_or_secret_anywhere(slack, client_as, caplog):
    caplog.set_level(logging.DEBUG)
    client = client_as("unlinked")
    state = connect(client)
    responses = [client.get("/api/slack/callback", params={"code": "good-code", "state": state},
                            follow_redirects=False)]
    slack.token_answer = httpx.Response(200, json={"ok": False, "error": f"bad {CLIENT_SECRET}"})
    responses.append(client.get("/api/slack/callback", params={"code": "good-code", "state": connect(client)},
                                follow_redirects=False))
    slack.token_answer = None
    slack.userinfo_answer = httpx.Response(200, json={"ok": False, "error": f"bad {ACCESS_TOKEN}"})
    responses.append(client.get("/api/slack/callback", params={"code": "good-code", "state": connect(client)},
                                follow_redirects=False))
    # The test client's own log (httpx) prints the URLs it calls, with code and state; that is not the server's log.
    server_log = "\n".join(r.getMessage() for r in caplog.records
                           if not (r.name.startswith("httpx") and "testserver" in r.getMessage()))
    for secret in (ACCESS_TOKEN, CLIENT_SECRET, "good-code", state):
        assert secret not in server_log, secret
        assert secret not in all_text_in_database(), secret
        for r in responses:
            assert secret not in r.text and secret not in r.headers.get("location", ""), secret


def test_k7b_the_access_log_hides_code_and_state(caplog):
    import app.main  # noqa: F401,PLC0415  (installs the filter)

    caplog.set_level(logging.INFO, logger="uvicorn.access")
    access = logging.getLogger("uvicorn.access")
    for provider in ("slack", "jira"):
        access.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "GET",
                    f"/api/{provider}/callback?code=SECRETCODE123&state=SECRETSTATE456", "1.1", 302)
        access.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "GET",
                    f"/api/{provider}/callback?state=SECRETSTATE456&error=access_denied", "1.1", 302)
    assert "SECRETCODE123" not in caplog.text and "SECRETSTATE456" not in caplog.text
    assert caplog.text.count("/callback") == 4
    assert "access_denied" in caplog.text  # only code and state are hidden
