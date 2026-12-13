"""S6-17 acceptance tests: the approved Slack direct message and the post to a channel (API contract v7 C3, C8, F1).

Never a real Slack: the executors' client goes to a fake Slack Web API (httpx.MockTransport) defined here.
Seed: #dev C0C83M051QD (ali and ayse are members), #genel C0C8ATRM073, #yonetim C0CB44VUCF2 (ayse only; private).
ali = U0CA5HH3M1V, ayse = U0CAQKKLXTN.
"""
import inspect
import json
import logging
import re
import sqlite3
from pathlib import Path

import httpx
import pytest

from app import gateway, settings
from app.actions import registry
from app.actions.commands import parse_command
from app.actions.slack_dm import SlackDmExecutor
from app.actions.slack_post import SlackPostExecutor
from app.slack_connector import client as slack_client
from app.slack_connector.client import HttpxSlackClient

TOKEN = "xo" + "xb-0000-EXAMPLE-not-a-real-bot-token"
DM = "tell +ali on Slack: the refund fix is deployed"
POST = "post to #dev: the refund fix is deployed"
ALI_SLACK = "U0CA5HH3M1V"
DEV = "C0C83M051QD"
APP = Path(__file__).resolve().parents[1] / "app"
ZERO_SECURITY = {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}


class FakeSlackApi:
    """The two Slack write endpoints. Records (endpoint, JSON body) of every call."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.dm_channel = "D0EXAMPLE01"
        self.errors: dict[str, str] = {}  # endpoint -> Slack error code (ok: false)
        self.raise_error: Exception | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "slack.com"
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
        assert request.method == "POST" and request.url.query == b""  # the text never goes into the URL
        endpoint = request.url.path.rsplit("/", 1)[-1]
        body = json.loads(request.content or b"{}")
        self.calls.append((endpoint, body))
        if self.raise_error is not None:
            raise self.raise_error
        if endpoint in self.errors:
            return httpx.Response(200, json={"ok": False, "error": self.errors[endpoint]})
        if endpoint == "conversations.open":
            return httpx.Response(200, json={"ok": True, "channel": {"id": self.dm_channel}})
        if endpoint == "chat.postMessage":
            return httpx.Response(200, json={"ok": True, "channel": body["channel"], "ts": "1790000000.000200"})
        raise AssertionError(f"Unexpected Slack call: {endpoint}")

    def client(self) -> HttpxSlackClient:
        return HttpxSlackClient(TOKEN, lambda s: None, transport=httpx.MockTransport(self.handler))


@pytest.fixture
def slack(monkeypatch):
    fake = FakeSlackApi()
    registry.register(SlackDmExecutor(client_factory=fake.client))
    registry.register(SlackPostExecutor(client_factory=fake.client))
    return fake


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


def ask(client, question: str) -> dict:
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def propose(client, question: str) -> dict:
    body = ask(client, question)
    assert body["status"] == "action_proposed", body
    return body["action"]


def approve(client, action_id: str):
    return client.post(f"/api/actions/{action_id}/approve")


def without_id(body: dict) -> dict:
    return {k: v for k, v in body.items() if k != "request_id"}


# --- K1: the direct message ---------------------------------------------------------------------------------------

def test_k1_approve_opens_the_dm_and_posts_once(client_as, slack):
    client = client_as("ayse")
    action = propose(client, DM)
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    done = r.json()["action"]
    assert done["status"] == "done" and done["result"] == {"ref": "1790000000.000200", "url": None}
    assert slack.calls == [
        ("conversations.open", {"users": ALI_SLACK}),
        ("chat.postMessage", {
            "channel": "D0EXAMPLE01", "text": "Message from ayse via Agent Stack: the refund fix is deployed",
            "unfurl_links": False, "unfurl_media": False,
        }),
    ]
    assert rows("SELECT status, payload, result_ref FROM actions") == [("done", "{}", "1790000000.000200")]


# --- K2: only a D... channel -------------------------------------------------------------------------------------------

@pytest.mark.parametrize("channel", ["C0C83M051QD", "G0EXAMPLE01", "", "D"])
def test_k2_a_channel_that_is_not_a_dm_gets_nothing(client_as, slack, channel):
    slack.dm_channel = channel
    client = client_as("ayse")
    r = approve(client, propose(client, DM)["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert [endpoint for endpoint, _ in slack.calls] == ["conversations.open"]
    assert rows("SELECT status, error_code FROM actions") == [("failed", "TARGET_ERROR")]


# --- K3: recheck ------------------------------------------------------------------------------------------------------

def test_k3_recipient_unlinked_before_approval(client_as, slack):
    client = client_as("ayse")
    action = propose(client, DM)
    execute("DELETE FROM linked_accounts WHERE source = 'slack' AND source_account_id = ?", (ALI_SLACK,))
    r = approve(client, action["id"])
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "ACTION_STALE" and r.json()["error"]["reason"] == "RECIPIENT_NOT_LINKED"
    assert slack.calls == []


def test_k3_asker_unlinked_before_approval(client_as, slack):
    client = client_as("ayse")
    action = propose(client, DM)
    execute("DELETE FROM linked_accounts WHERE source = 'slack' AND source_account_id = 'U0CAQKKLXTN'")
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "NO_SLACK_ACCOUNT"
    assert slack.calls == []


# --- K4: Slack errors --------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("setup", [
    lambda fake: fake.errors.update({"chat.postMessage": "msg_too_long"}),
    lambda fake: fake.errors.update({"conversations.open": "user_not_found"}),
    lambda fake: setattr(fake, "raise_error", httpx.ConnectError("EXAMPLE network down")),
])
def test_k4_a_slack_error_is_502_failed_and_leaks_nothing(client_as, slack, caplog, setup):
    setup(slack)
    client = client_as("ayse")
    action = propose(client, DM)
    with caplog.at_level(logging.DEBUG):
        r = approve(client, action["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert rows("SELECT status, error_code, payload FROM actions") == [("failed", "TARGET_ERROR", "{}")]
    seen = r.text + caplog.text + json.dumps(rows("SELECT * FROM audit_events"))
    for secret in (TOKEN, "EXAMPLE network down", "the refund fix is deployed"):
        assert secret not in seen


def test_k4_no_bot_token_is_a_target_error(client_as, monkeypatch):
    monkeypatch.setattr(settings, "SLACK_BOT_TOKEN", "")
    client = client_as("ayse")
    r = approve(client, propose(client, DM)["id"])
    assert r.status_code == 502
    assert rows("SELECT status FROM actions") == [("failed",)]


# --- K5: source scan ---------------------------------------------------------------------------------------------------

def test_k5_chat_post_message_only_in_the_two_write_functions():
    places = []
    for path in APP.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"chat\.postMessage", text):
            function = re.findall(r"^def (\w+)", text[:match.start()], re.MULTILINE)
            places.append((path.relative_to(APP).as_posix(), function[-1] if function else None))
    code_places = {place for place in places if place[1] is not None}
    assert code_places == {("slack_connector/client.py", "send_dm"), ("slack_connector/client.py", "post_to_channel")}
    assert list(inspect.signature(slack_client.send_dm).parameters) == ["client", "user_id", "text"]


def test_k5_send_dm_refuses_a_user_id_that_is_a_channel():
    fake = FakeSlackApi()
    with pytest.raises(slack_client.SlackError):
        slack_client.send_dm(fake.client(), DEV, "x")
    assert fake.calls == []


# --- K7: post to a channel ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question", [
    POST, "post in #dev: the refund fix is deployed", "#dev kanalına yaz: the refund fix is deployed",
    "#dev'e gönder: the refund fix is deployed", "paylaş to #dev: the refund fix is deployed",
    'send to #dev "the refund fix is deployed"',
])
def test_k7_post_commands(question):
    command = parse_command(question)
    assert command is not None and command.kind == "slack_post"
    assert (command.channel, command.text) == ("dev", "the refund fix is deployed")


@pytest.mark.parametrize("question", [
    "#dev'i özetle", "what was posted to #dev?", "post to #dev and #genel: x", "post to #dev +ali: x",
    "post to #dev no colon", "posted to #dev: x",
])
def test_k7_not_post_commands(question):
    command = parse_command(question)
    assert command is None or command.kind != "slack_post"


def test_k7_post_card_and_one_post_message(client_as, slack):
    client = client_as("ali")
    action = propose(client, POST)
    assert action["kind"] == "slack_post" and action["title"] == "Post this to Slack?"
    assert action["fields"] == [
        {"label": "Channel", "value": "#dev"},
        {"label": "Message", "value": "Message from ali via Agent Stack: the refund fix is deployed"},
    ]
    payload = json.loads(rows("SELECT payload FROM actions")[0][0])
    assert payload == {
        "channel_id": DEV, "channel_name": "dev",
        "text": "Message from ali via Agent Stack: the refund fix is deployed",
    }
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    assert slack.calls == [("chat.postMessage", {
        "channel": DEV, "text": "Message from ali via Agent Stack: the refund fix is deployed",
        "unfurl_links": False, "unfurl_media": False,
    })]


def test_k7_not_in_channel_is_a_target_error(client_as, slack):
    slack.errors["chat.postMessage"] = "not_in_channel"
    client = client_as("ali")
    r = approve(client, propose(client, POST)["id"])
    assert r.status_code == 502
    assert rows("SELECT status FROM actions") == [("failed",)]


def test_k7_a_secret_in_the_post(client_as, slack):
    body = ask(client_as("ali"), "post to #dev: DEPLOY_TOKEN=EXAMPLE-not-a-real-token-4711")
    assert body["action"]["can_approve"] is False and body["action"]["warnings"] == ["SECRET_IN_ACTION"]
    assert body["security"]["alarm"] is True
    assert rows("SELECT count(*) FROM actions") == [(0,)]


# --- K8: channels the asker may not use ---------------------------------------------------------------------------------

def _no_access(body: dict) -> None:
    assert without_id(body) == {
        "status": "no_access", "answer": gateway.NO_ACCESS_ANSWER, "sources": [], "removed_messages": [],
        "security": ZERO_SECURITY,
    }


def test_k8_not_a_member_excluded_blocked_and_unknown_get_no_access(client_as, slack, monkeypatch):
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0EXCLUDED1', 'random', 0, 'excluded')")
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0IKEXAMPLE', 'ik', 1, 'allowed')")
    for channel in ("C0EXCLUDED1", "C0IKEXAMPLE"):
        execute("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES (?, ?, 'x')",
                (channel, ALI_SLACK))
    # #ik is on both lists: blocked always wins.
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", settings.ALLOWED_CHANNELS + ["C0IKEXAMPLE"])
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", settings.BLOCKED_CHANNELS + ["C0IKEXAMPLE"])
    client = client_as("ali")
    bodies = [ask(client, f"post to #{name}: hello") for name in ("yonetim", "random", "ik", "nosuchchannel")]
    for body in bodies:
        _no_access(body)
    assert without_id(bodies[0]) == without_id(ask(client, "#yonetim'i özetle"))
    assert ask(client_as("admin"), POST)["status"] == "no_access"
    assert rows("SELECT count(*) FROM actions") == [(0,)]
    assert slack.calls == []


@pytest.mark.parametrize("change, reason", [
    ("DELETE FROM channel_memberships WHERE channel_id = 'C0C83M051QD' AND slack_user_id = 'U0CA5HH3M1V'",
     "NOT_CHANNEL_MEMBER"),
    ("UPDATE channels SET status = 'excluded' WHERE slack_id = 'C0C83M051QD'", "CHANNEL_NOT_ALLOWED"),
])
def test_k8_a_change_before_approval_is_stale(client_as, slack, change, reason):
    client = client_as("ali")
    action = propose(client, POST)
    execute(change)
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == reason
    assert slack.calls == []


def test_k8_a_channel_blocked_in_the_settings_before_approval_is_stale(client_as, slack, monkeypatch):
    client = client_as("ali")
    action = propose(client, POST)
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", settings.BLOCKED_CHANNELS + [DEV])
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "CHANNEL_NOT_ALLOWED"
    assert slack.calls == []


# --- K9: a name never gives access ---------------------------------------------------------------------------------------

def test_k9_a_second_channel_with_the_same_name_refuses_the_command(client_as, slack, monkeypatch):
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0DEVCOPY01', 'dev', 0, 'allowed')")
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", settings.ALLOWED_CHANNELS + ["C0DEVCOPY01"])
    _no_access(ask(client_as("ali"), POST))


def test_k9_the_post_goes_to_the_id_of_the_card_whatever_the_names_do(client_as, slack, monkeypatch):
    client = client_as("ali")
    action = propose(client, POST)
    # The real #dev is renamed and another allowed channel takes the name "dev".
    execute("UPDATE channels SET name = 'dev-old' WHERE slack_id = ?", (DEV,))
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0DEVCOPY01', 'dev', 0, 'allowed')")
    execute("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES ('C0DEVCOPY01', ?, 'x')",
            (ALI_SLACK,))
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", settings.ALLOWED_CHANNELS + ["C0DEVCOPY01"])
    assert approve(client, action["id"]).status_code == 200
    assert [body["channel"] for _, body in slack.calls] == [DEV]


def test_k9_blocking_the_id_wins_even_if_the_name_is_allowed_elsewhere(client_as, slack, monkeypatch):
    client = client_as("ali")
    action = propose(client, POST)
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0DEVCOPY01', 'dev', 0, 'allowed')")
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", settings.ALLOWED_CHANNELS + ["C0DEVCOPY01"])
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", settings.BLOCKED_CHANNELS + [DEV])
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "CHANNEL_NOT_ALLOWED"
    assert slack.calls == []


def test_post_to_channel_refuses_a_dm_id():
    fake = FakeSlackApi()
    for channel in ("D0EXAMPLE01", "U0CA5HH3M1V", "dev", ""):
        with pytest.raises(slack_client.SlackError):
            slack_client.post_to_channel(fake.client(), channel, "x")
    assert fake.calls == []


# --- K10 (#61 review): the text is escaped for Slack, the card shows it as it is ------------------------------------------

LOUD = "<!channel> hi & <@U0CA5HH3M1V> see <https://example.com/EXAMPLE|the fix>"
LOUD_SENT = (
    "&lt;!channel&gt; hi &amp; &lt;@U0CA5HH3M1V&gt; see &lt;https://example.com/EXAMPLE|the fix&gt;"
)


@pytest.mark.parametrize(("text", "sent"), [
    ("plain text", "plain text"),
    ("a & b", "a &amp; b"),
    ("<!channel>", "&lt;!channel&gt;"),
    ("<!here> <!everyone>", "&lt;!here&gt; &lt;!everyone&gt;"),
    ("<@U0CA5HH3M1V>", "&lt;@U0CA5HH3M1V&gt;"),
    ("&lt; stays visible", "&amp;lt; stays visible"),  # & first: Slack shows "&lt;", not "<"
    ("x > 3 && y < 4", "x &gt; 3 &amp;&amp; y &lt; 4"),
])
def test_k10_escape_text(text, sent):
    assert slack_client.escape_text(text) == sent


def test_k10_post_to_channel_with_channel_mention_notifies_nobody(client_as, slack):
    client = client_as("ali")
    action = propose(client, f"post to #dev: {LOUD}")
    card_text = f"Message from ali via Agent Stack: {LOUD}"
    assert action["fields"][1] == {"label": "Message", "value": card_text}  # the card shows the text as it is
    assert json.loads(rows("SELECT payload FROM actions")[0][0])["text"] == card_text  # stored as it is
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    assert slack.calls == [("chat.postMessage", {
        "channel": DEV, "text": f"Message from ali via Agent Stack: {LOUD_SENT}",
        "unfurl_links": False, "unfurl_media": False,
    })]


def test_k10_direct_message_is_escaped_too(client_as, slack):
    client = client_as("ayse")
    r = approve(client, propose(client, f"tell +ali on Slack: {LOUD}")["id"])
    assert r.status_code == 200, r.text
    assert slack.calls[-1] == ("chat.postMessage", {
        "channel": "D0EXAMPLE01", "text": f"Message from ayse via Agent Stack: {LOUD_SENT}",
        "unfurl_links": False, "unfurl_media": False,
    })


def test_k10_no_unescaped_text_reaches_chat_post_message():
    source = inspect.getsource(slack_client)
    bodies = re.findall(r'client\.post\("chat\.postMessage", \{(.*?)\}\)', source, re.DOTALL)
    assert len(bodies) == 2
    assert all('"text": escape_text(text)' in body for body in bodies)
