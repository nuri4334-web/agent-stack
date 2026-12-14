"""S6-10 own tests (implementer): Jira status change and comment, with a stub Jira client (never a real Jira).

Covers the commands, the cards, the access rule (blocked wins, checked again at approval), the executors, the client
write methods, the sync status, schema 17 and the transitions endpoint.
"""
import json
import logging
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from app import settings
from app.actions import checks, registry
from app.actions.commands import parse_command
from app.actions.jira_update import (
    JiraCommentExecutor, JiraTransitionExecutor, Transition, comment_document,
)
from app.database import schema
from app.database.schema import connect, create_tables
from app.jira_connector import client as jira_client
from app.jira_connector.client import HttpxJiraClient, JiraError
from app.jira_connector.sync import run_jira_sync
from app.jira_connector.transform import issue_item
from tests import fake_jira

BASE = "https://stub.example.net"
APP = Path(__file__).resolve().parents[1] / "app"
TRANSITIONS = [
    {"id": "11", "name": "Start progress", "to": {"name": "In Progress"}},
    {"id": "21", "name": "Done", "to": {"name": "Done"}},
    {"id": "31", "name": "Done", "to": {"name": "Done"}},  # a duplicate name
]


class StubJira:
    """A JiraClient that records its calls. `fail` is an exception raised by every call (None: works)."""

    def __init__(self, transitions=None, fail=None):
        self.transitions = TRANSITIONS if transitions is None else transitions
        self.fail = fail
        self.calls: list[tuple] = []

    def issue_transitions(self, key):
        self.calls.append(("GET", key))
        if self.fail:
            raise self.fail
        return list(self.transitions)

    def transition_issue(self, key, transition_id):
        self.calls.append(("TRANSITION", key, transition_id))
        if self.fail:
            raise self.fail

    def add_comment(self, key, body):
        self.calls.append(("COMMENT", key, body))
        if self.fail:
            raise self.fail
        return {"id": "1"}

    def close(self):
        pass

    def writes(self):
        return [c for c in self.calls if c[0] in ("TRANSITION", "COMMENT")]


@pytest.fixture
def jira(monkeypatch, fixture_accounts):
    monkeypatch.setattr(settings, "JIRA_BASE_URL", BASE)
    stub = StubJira()
    registry.register(JiraTransitionExecutor(client_factory=lambda: stub))
    registry.register(JiraCommentExecutor(client_factory=lambda: stub))
    return stub


def db(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def ask(client, question):
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def propose(client, question):
    body = ask(client, question)
    assert body["status"] == "action_proposed", body
    return body["action"], body


def approve(client, action_id):
    return client.post(f"/api/actions/{action_id}/approve")


def fields(action):
    return {f["label"]: f["value"] for f in action["fields"]}


# --- commands -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question, name", [
    ("move DEV-11 to In Progress", "In Progress"),
    ("  MOVE dev-11 TO   In Progress  ", "In Progress"),
    ("DEV-11 durumunu In Progress yap", "In Progress"),
    ("dev-11 DURUMUNU Devam Ediyor YAP", "Devam Ediyor"),
    ("move DEV-11 to Done", "Done"),
])
def test_transition_commands(question, name):
    command = parse_command(question)
    assert (command.kind, command.issue_key, command.transition, command.text) == ("jira_transition", "DEV-11", name, "")


@pytest.mark.parametrize("question, text", [
    ("comment on DEV-11: looks good", "looks good"),
    ("Comment on dev-11:  a: b\nsecond line ", "a: b\nsecond line"),
    ("DEV-11'e yorum yaz: harika", "harika"),
    ("DEV-11’ya yorum yaz:harika", "harika"),
    ("dev-11'ye yorum yaz: x", "x"),
    ("comment on DEV-11:", ""),
])
def test_comment_commands(question, text):
    command = parse_command(question)
    assert (command.kind, command.issue_key, command.text, command.transition) == ("jira_comment", "DEV-11", text, None)


@pytest.mark.parametrize("question", [
    "move DEV-11 to", "move DEV 11 to Done", "move DEV-11 on Done", "please move DEV-11 to Done",
    "move DEV-11 to " + "x" * 61, "move DEV-11 to Done\nnow", "DEV-11 durumunu yap", "comment DEV-11: x",
    "comment on DEV-11 x", "DEV-11 yorum yaz: x", "what is DEV-11?",
])
def test_other_questions_are_no_jira_update(question):
    command = parse_command(question)
    assert command is None or command.kind not in ("jira_transition", "jira_comment")


def test_existing_commands_still_parse():
    assert parse_command("add a task for +ali in @DEV: Fix it").kind == "jira_task"
    assert parse_command("tell +ali on Slack: hi").kind == "slack_dm"
    assert parse_command("post to #dev: hi").kind == "slack_post"


def test_command_repr_has_no_text_or_transition():
    shown = repr(parse_command("comment on DEV-1: SECRET-TEXT-123"))
    assert "SECRET-TEXT-123" not in shown and "DEV-1" in shown
    assert "Progress" not in repr(parse_command("move DEV-1 to Progress"))


# --- status card ---------------------------------------------------------------------------------------------------

def test_transition_card_fields_and_no_jira_write(client_as, jira):
    action, body = propose(client_as("ayse"), "move dev-1 to start PROGRESS")
    assert action["kind"] == "jira_transition" and action["title"] == "Change this Jira task?"
    assert fields(action) == {"Task": "DEV-1", "From": "Unknown", "To": "Start progress"}
    assert action["can_approve"] is True and action["warnings"] == [] and action["id"]
    assert jira.calls == [("GET", "DEV-1")]
    stored = json.loads(db("SELECT payload FROM actions")[0][0])
    assert stored == {
        "project_id": "10001", "project_key": "DEV", "issue_key": "DEV-1", "transition_name": "Start progress",
        "to_status": "In Progress", "from_status": None,
    }
    assert body["security"]["alarm"] is False


def test_from_shows_the_stored_status(client_as, jira):
    db("UPDATE jira_items SET status = 'To Do' WHERE item_key = 'DEV-1'")
    action, _ = propose(client_as("ayse"), "DEV-1 durumunu Done yap")
    assert fields(action) == {"Task": "DEV-1", "From": "To Do", "To": "Done"}


def test_unknown_transition_cannot_be_approved_and_nothing_is_stored(client_as, jira):
    action, _ = propose(client_as("ayse"), "move DEV-1 to Teleport")
    assert action["can_approve"] is False and action["warnings"] == ["UNKNOWN_TRANSITION"] and action["id"] is None
    assert fields(action)["To"] == "Teleport"
    assert db("SELECT count(*) FROM actions") == [(0,)] and jira.writes() == []


@pytest.mark.parametrize("fail", [JiraError("http_500"), JiraError("connection_error")])
def test_jira_error_at_proposal_is_a_card_warning(client_as, jira, fail):
    jira.fail = fail
    action, _ = propose(client_as("ayse"), "move DEV-1 to Done")
    assert action["can_approve"] is False and action["warnings"] == ["TARGET_ERROR"] and action["id"] is None
    assert db("SELECT count(*) FROM actions") == [(0,)]


def test_jira_not_configured_at_proposal_is_a_card_warning(client_as, monkeypatch):
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    registry.register(JiraTransitionExecutor())
    action, _ = propose(client_as("ayse"), "move DEV-1 to Done")
    assert action["warnings"] == ["TARGET_ERROR"] and action["can_approve"] is False


# --- access: no_access, Jira never called -----------------------------------------------------------------------------

@pytest.mark.parametrize("who, question", [
    ("ali", "move OPS-1 to Done"),  # may not browse OPS
    ("ayse", "move HR-1 to Done"),  # blocked project, even for someone who may browse it
    ("ayse", "move OLD-1 to Done"),  # excluded project
    ("ayse", "move DEV-999 to Done"),  # not in jira_items
    ("ayse", "move NOPE-1 to Done"),  # unknown project
    ("ali", "comment on OPS-1: hi"),
    ("ayse", "comment on HR-1: hi"),
    ("ayse", "comment on DEV-999: hi"),
    ("ayse", "DEV-1#c101'e yorum yaz: hi"),
    ("unlinked", "move DEV-1 to Done"),  # no Jira account
    ("unlinked", "comment on DEV-1: hi"),
])
def test_no_access_gives_the_plain_answer_and_never_calls_jira(client_as, jira, who, question):
    body = ask(client_as(who), question)
    assert body["status"] == "no_access" and body.get("action") is None
    assert jira.calls == [] and db("SELECT count(*) FROM actions") == [(0,)]


def test_a_comment_item_is_not_an_issue(client_as, jira):
    comment_key = db("SELECT item_key FROM jira_items WHERE kind = 'comment' AND project_id = '10001'")[0][0]
    assert ask(client_as("ayse"), f"move {comment_key.split('#')[0]} to Done")["status"] == "action_proposed"
    assert checks.issue_decision(connect(settings.DATABASE_PATH), "DEV-1#c1", "acc-ayse")[1] is not None


def test_issue_decision_reasons(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    try:
        assert checks.issue_decision(connection, "DEV-1", None) == (None, "NO_JIRA_ACCOUNT")
        assert checks.issue_decision(connection, "DEV-1", "acc-ayse") == ("10001", None)
        assert checks.issue_decision(connection, "DEV-99", "acc-ayse") == ("10001", "ISSUE_NOT_FOUND")
        assert checks.issue_decision(connection, "OPS-1", "acc-ali")[1] is not None
        assert checks.issue_decision(connection, "HR-1", "acc-ayse") == (None, "PROJECT_NOT_ALLOWED")
    finally:
        connection.close()


def test_no_ai_call_on_these_paths(client_as, jira, sent_to_ai):
    ask(client_as("ayse"), "move DEV-1 to Done")
    ask(client_as("ayse"), "comment on DEV-1: hello")
    ask(client_as("ali"), "move OPS-1 to Done")
    assert sent_to_ai == []


# --- approve a status change ----------------------------------------------------------------------------------------------

def test_approve_makes_one_transition_with_the_id_found_again_and_updates_the_status(client_as, jira):
    client = client_as("ayse")
    action, _ = propose(client, "move DEV-1 to start progress")
    jira.calls.clear()
    jira.transitions = [{"id": "77", "name": "Start progress", "to": {"name": "In Progress"}}]  # id changed meanwhile
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    done = r.json()["action"]
    assert done["status"] == "done" and done["result"] == {"ref": "DEV-1", "url": f"{BASE}/browse/DEV-1"}
    assert jira.writes() == [("TRANSITION", "DEV-1", "77")]
    assert db("SELECT status FROM jira_items WHERE item_key = 'DEV-1'") == [("In Progress",)]
    assert db("SELECT status, payload FROM actions") == [("done", "{}")]
    db("UPDATE jira_items SET sent_at = ? WHERE project_id = '10001'", (datetime.now(timezone.utc).isoformat(),))
    items = client.get("/api/jira/projects/DEV/items").json()["items"]
    assert {i["key"]: i["status"] for i in items}["DEV-1"] == "In Progress"


def test_only_the_asked_issue_changes(client_as, jira):
    client = client_as("ayse")
    approve(client, propose(client, "move DEV-1 to Done")[0]["id"])
    assert dict(db("SELECT item_key, status FROM jira_items WHERE kind = 'issue'"))["DEV-2"] is None


def test_the_transition_name_disappears_before_approval(client_as, jira):
    client = client_as("ayse")
    action, _ = propose(client, "move DEV-1 to Done")
    jira.transitions = [TRANSITIONS[0]]
    jira.calls.clear()
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "UNKNOWN_TRANSITION"
    assert jira.writes() == [] and db("SELECT status, error_code FROM actions") == [("failed", "UNKNOWN_TRANSITION")]


def test_project_blocked_before_approval_never_reaches_jira(client_as, jira, monkeypatch):
    client = client_as("ayse")
    action, _ = propose(client, "move DEV-1 to Done")
    jira.calls.clear()
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003", "10001"])
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["code"] == "ACTION_STALE"
    assert r.json()["error"]["reason"] == "PROJECT_NOT_ALLOWED"
    assert jira.calls == []


def test_access_removed_or_issue_gone_before_approval(client_as, jira):
    client = client_as("ali")
    action, _ = propose(client, "move DEV-1 to Done")
    db("DELETE FROM jira_project_access WHERE account_id = 'acc-ali'")
    jira.calls.clear()
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "NOT_PROJECT_MEMBER"
    assert jira.calls == []
    client = client_as("ayse")
    action, _ = propose(client, "move DEV-2 to Done")
    db("DELETE FROM jira_items WHERE item_key LIKE 'DEV-2%'")
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "ISSUE_NOT_FOUND"
    assert jira.writes() == []


@pytest.mark.parametrize("fail", [JiraError("http_400"), JiraError("rate_limited"), JiraError("connection_error")])
def test_jira_error_at_approval_is_502_failed_and_leaks_nothing(client_as, jira, caplog, fail):
    client = client_as("ayse")
    action, _ = propose(client, "move DEV-1 to Done")
    jira.fail = fail
    with caplog.at_level(logging.DEBUG):
        r = approve(client, action["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert db("SELECT status, error_code, payload FROM actions") == [("failed", "TARGET_ERROR", "{}")]
    assert db("SELECT status FROM jira_items WHERE item_key = 'DEV-1'") == [(None,)]
    assert settings.JIRA_BASE_URL not in r.text


def test_transition_listed_card_keeps_fields(client_as, jira):
    client = client_as("ayse")
    propose(client, "move DEV-1 to Done")
    listed = client.get("/api/actions").json()["actions"][0]
    assert listed["title"] == "Change this Jira task?" and fields(listed) == {"Task": "DEV-1", "From": "Unknown", "To": "Done"}


# --- comment -----------------------------------------------------------------------------------------------------------------

def test_comment_card_and_exact_adf(client_as, jira):
    client = client_as("ayse")
    action, _ = propose(client, "comment on dev-1: first line\n\nsecond: line")
    assert action["kind"] == "jira_comment" and action["title"] == "Add this comment in Jira?"
    assert fields(action) == {"Task": "DEV-1", "Comment": "Comment from ayse via Agent Stack: first line\n\nsecond: line"}
    assert jira.calls == []  # Jira is not called to propose a comment
    r = approve(client, action["id"])
    assert r.status_code == 200 and r.json()["action"]["result"] == {"ref": "DEV-1", "url": f"{BASE}/browse/DEV-1"}
    (call,) = jira.writes()
    assert call[:2] == ("COMMENT", "DEV-1")
    assert call[2] == {"type": "doc", "version": 1, "content": [
        {"type": "paragraph", "content": [{"type": "text", "text": "Comment from ayse via Agent Stack: first line"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": "second: line"}]},
    ]}
    assert "visibility" not in json.dumps(call[2])


def test_comment_turkish_form(client_as, jira):
    action, _ = propose(client_as("ali"), "DEV-2'ye yorum yaz: harika iş")
    assert fields(action)["Comment"] == "Comment from ali via Agent Stack: harika iş"


def test_secret_in_a_comment_is_masked_never_stored_and_cannot_be_approved(client_as, jira):
    secret = "EXAMPLE-not-a-real-token-4711"
    action, body = propose(client_as("ayse"), f"comment on DEV-1: rotate DEPLOY_TOKEN={secret}")
    assert action["can_approve"] is False and "SECRET_IN_ACTION" in action["warnings"] and action["id"] is None
    assert body["security"]["alarm"] is True
    assert secret not in json.dumps(body) and "[REDACTED]" in json.dumps(action["fields"])
    assert db("SELECT count(*) FROM actions") == [(0,)] and jira.calls == []
    assert secret not in json.dumps(db("SELECT * FROM audit_events"))


def test_empty_comment_is_no_title(client_as, jira):
    action, _ = propose(client_as("ayse"), "comment on DEV-1:   ")
    assert action["warnings"] == ["NO_TITLE"] and action["can_approve"] is False
    action, _ = propose(client_as("ayse"), "comment on DEV-1: " + "x" * 1001)
    assert action["warnings"] == ["NO_TITLE"]
    action, _ = propose(client_as("ayse"), "comment on DEV-1: " + "x" * 1000)
    assert action["can_approve"] is True


def test_comment_recheck_and_error(client_as, jira, monkeypatch):
    client = client_as("ayse")
    action, _ = propose(client, "comment on DEV-1: hi")
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10001"])
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "PROJECT_NOT_ALLOWED" and jira.calls == []
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003"])
    action, _ = propose(client, "comment on DEV-1: hi")
    jira.fail = JiraError("http_403")
    r = approve(client, action["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert db("SELECT status FROM actions ORDER BY created_at DESC LIMIT 1") == [("failed",)]


def test_only_the_approver_can_approve(client_as, jira):
    action, _ = propose(client_as("ayse"), "comment on DEV-1: hi")
    assert approve(client_as("ali"), action["id"]).status_code == 404
    assert jira.writes() == []


def test_comment_document_skips_empty_lines():
    document = comment_document("ali", "a\r\n\r\n  \nb")
    assert [p["content"][0]["text"] for p in document["content"]] == ["Comment from ali via Agent Stack: a", "b"]


# --- the transitions endpoint ---------------------------------------------------------------------------------------------------

def test_transitions_endpoint(client_as, jira, anonymous_client):
    r = client_as("ayse").get("/api/jira/issues/dev-1/transitions")
    assert r.status_code == 200
    assert r.json() == {"transitions": [{"name": "Start progress"}, {"name": "Done"}]}
    assert db("SELECT count(*) FROM audit_events WHERE step = 'action'") == [(0,)]
    assert anonymous_client().get("/api/jira/issues/DEV-1/transitions").status_code == 401


@pytest.mark.parametrize("who, key", [
    ("ali", "OPS-1"), ("ayse", "HR-1"), ("ayse", "DEV-999"), ("unlinked", "DEV-1"), ("ayse", "bad key"), ("ayse", "DEV-1%23c1"),
])
def test_transitions_endpoint_404_is_one_body(client_as, jira, who, key):
    jira.calls.clear()
    r = client_as(who).get(f"/api/jira/issues/{key}/transitions")
    assert r.status_code == 404 and r.json() == {"error": {"code": "NOT_FOUND", "message": "Not found."}}
    assert jira.calls == []


def test_transitions_endpoint_jira_error_is_502(client_as, jira, caplog):
    jira.fail = JiraError("http_500")
    with caplog.at_level(logging.DEBUG):
        r = client_as("ayse").get("/api/jira/issues/DEV-1/transitions")
    assert r.status_code == 502
    assert r.json() == {"error": {"code": "TARGET_ERROR", "message": "Could not reach Jira."}}
    assert "http_500" not in r.text


# --- the client ---------------------------------------------------------------------------------------------------------------

def _client(handler):
    return HttpxJiraClient(BASE, "me@example.com", "tok-EXAMPLE", lambda s: None, transport=httpx.MockTransport(handler))


def test_client_transition_methods():
    seen = []

    def handler(request):
        seen.append((request.method, request.url.path, request.content.decode()))
        if request.method == "GET":
            return httpx.Response(200, json={"transitions": [{"id": "1", "name": "Done"}]})
        if request.url.path.endswith("/transitions"):
            return httpx.Response(204)
        return httpx.Response(201, json={"id": "5"})

    client = _client(handler)
    assert client.issue_transitions("DEV-1") == [{"id": "1", "name": "Done"}]
    assert client.transition_issue("DEV-1", "21") is None
    body = {"type": "doc", "version": 1, "content": []}
    assert client.add_comment("DEV-1", body) == {"id": "5"}
    assert seen[0][:2] == ("GET", "/rest/api/3/issue/DEV-1/transitions")
    assert seen[1][:2] == ("POST", "/rest/api/3/issue/DEV-1/transitions")
    assert json.loads(seen[1][2]) == {"transition": {"id": "21"}}
    assert seen[2][:2] == ("POST", "/rest/api/3/issue/DEV-1/comment")
    assert json.loads(seen[2][2]) == {"body": body}


def test_client_refuses_bad_keys_and_ids_before_any_request():
    def handler(request):
        raise AssertionError("no request expected")

    client = _client(handler)
    for call in (
        lambda: client.issue_transitions("dev-1"), lambda: client.transition_issue("DEV-1/../x", "1"),
        lambda: client.add_comment("DEV-1 ", {}), lambda: client.add_comment("1-DEV", {}),
    ):
        with pytest.raises(JiraError) as error:
            call()
        assert error.value.code == "invalid_issue_key"
    for bad in ("", "abc", "12345678901", "1;2", "1 "):
        with pytest.raises(JiraError) as error:
            client.transition_issue("DEV-1", bad)
        assert error.value.code == "invalid_transition_id"


@pytest.mark.parametrize("status", [200, 201, 400, 401, 404, 500])
def test_client_transition_expects_204_and_reads_no_error_body(status):
    body = "SECRET-BODY-EXAMPLE"
    client = _client(lambda request: httpx.Response(status, text=body))
    with pytest.raises(JiraError) as error:
        client.transition_issue("DEV-1", "1")
    assert error.value.code == f"http_{status}" and body not in str(error.value)


def test_client_comment_expects_201_and_a_dict():
    with pytest.raises(JiraError):
        _client(lambda request: httpx.Response(200, json={"id": "1"})).add_comment("DEV-1", {})
    with pytest.raises(JiraError) as error:
        _client(lambda request: httpx.Response(201, json=[1])).add_comment("DEV-1", {})
    assert error.value.code == "invalid_response"


def test_client_transitions_shape_and_retry():
    with pytest.raises(JiraError) as error:
        _client(lambda request: httpx.Response(200, json={"transitions": "x"})).issue_transitions("DEV-1")
    assert error.value.code == "invalid_response"
    answers = iter([httpx.Response(429, headers={"Retry-After": "1"}), httpx.Response(204)])
    assert _client(lambda request: next(answers)).transition_issue("DEV-1", "1") is None


def test_client_status_is_in_the_issue_fields_and_nothing_was_dropped():
    assert "status" in jira_client.ISSUE_FIELDS and "security" in jira_client.ISSUE_FIELDS


def test_source_scan_no_delete_or_edit_calls():
    text = (APP / "jira_connector" / "client.py").read_text(encoding="utf-8")
    for forbidden in ('"PUT"', '"DELETE"', '"PATCH"', ".put(", ".delete(", ".patch("):
        assert forbidden not in text
    for path in APP.rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        assert "/rest/api/3/issue/{" not in source.replace("jira_connector/client.py", "") or path.name == "client.py"


# --- sync and schema ----------------------------------------------------------------------------------------------------------

def test_issue_item_reads_the_status_name():
    def issue(status):
        fields = {"summary": "s", "created": "2026-10-21T09:00:00.000+0000", "reporter": {"accountId": "a"}}
        if status is not ...:
            fields["status"] = status
        return {"key": "DEV-1", "fields": fields}

    assert issue_item(issue({"name": "  In Progress "}), "1")[0]["status"] == "In Progress"
    assert issue_item(issue({"name": "x" * 150}), "1")[0]["status"] == "x" * 100
    for bad in (..., None, "In Progress", {}, {"name": ""}, {"name": "  "}, {"name": 5}):
        assert "status" not in issue_item(issue(bad), "1")[0]


def _syncing_client(status_of):
    fake = fake_jira.FakeJira()

    def handler(request):
        response = fake.handler(request)
        if request.url.path == "/rest/api/3/search/jql":
            data = response.json()
            for issue in data["issues"]:
                name = status_of(issue["key"])
                if name:
                    issue["fields"]["status"] = {"name": name}
            return httpx.Response(response.status_code, json=data)
        return response

    return HttpxJiraClient(
        fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None, transport=httpx.MockTransport(handler),
    )


def test_sync_writes_and_updates_the_status():
    now = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        args = dict(allowed=fake_jira.TEST_ALLOWED_JIRA_PROJECTS, blocked=fake_jira.TEST_BLOCKED_JIRA_PROJECTS)
        names = {"DEV-1": "To Do", "DEV-2": "In Progress"}
        assert run_jira_sync(connection, lambda: now, "command", client=_syncing_client(names.get), **args).result == "ok"
        status = dict(connection.execute("SELECT item_key, status FROM jira_items").fetchall())
        assert status["DEV-1"] == "To Do" and status["DEV-2"] == "In Progress" and status["DEV-3"] is None
        assert all(v is None for k, v in status.items() if "#c" in k)
        names["DEV-1"] = "Done"
        run_jira_sync(connection, lambda: now, "command", client=_syncing_client(names.get), **args)
        assert connection.execute("SELECT status FROM jira_items WHERE item_key = 'DEV-1'").fetchone() == ("Done",)
    finally:
        connection.close()


def test_schema_17_status_column_is_last_and_checked():
    info = db("PRAGMA table_info(jira_items)")
    assert info[-1][1] == "status" and schema.SCHEMA_VERSION == 17


def test_status_check_refuses_a_comment_and_long_or_empty_names(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        for sql in (
            "UPDATE jira_items SET status = 'Done' WHERE kind = 'comment'",
            "UPDATE jira_items SET status = '' WHERE kind = 'issue'",
            f"UPDATE jira_items SET status = '{'x' * 101}' WHERE kind = 'issue'",
        ):
            with pytest.raises(sqlite3.IntegrityError):
                with connection:
                    connection.execute(sql)
        with connection:
            connection.execute("UPDATE jira_items SET status = ? WHERE kind = 'issue'", ("x" * 100,))
    finally:
        connection.close()


def test_a_schema_16_database_moves_to_17_in_place(tmp_path):
    path = tmp_path / "v16.db"
    connection = connect(path)
    try:
        # A schema 16 database: no status column, the old kind list of the actions table.
        sql = schema.SCHEMA_SQL.replace(
            "    status         TEXT CHECK (status IS NULL OR (kind = 'issue' AND length(status) BETWEEN 1 AND 100)),\n", "",
        ).replace(
            "CHECK (kind IN (\n                      'jira_task', 'slack_dm', 'github_pr', 'slack_post', 'jira_transition', 'jira_comment'))",
            "CHECK (kind IN ('jira_task', 'slack_dm', 'github_pr', 'slack_post'))",
        )
        assert sql != schema.SCHEMA_SQL
        connection.executescript(sql + "PRAGMA user_version = 16;")
        assert "status" not in [r[1] for r in connection.execute("PRAGMA table_info(jira_items)")]
        with connection:
            connection.execute(
                "INSERT INTO people (username, display_name, created_at) VALUES ('ali', 'Ali', '2026-11-01T00:00:00+00:00')")
            connection.execute("INSERT INTO jira_projects (jira_id, project_key, name, status) VALUES ('1', 'DEV', 'D', 'allowed')")
            connection.execute("INSERT INTO jira_users (account_id, display_name, is_active) VALUES ('a', 'A', 1)")
            connection.execute(
                "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) "
                "VALUES ('1', 'DEV-1', 'issue', 'a', '2026-11-01T00:00:00+00:00', 't')")
            connection.execute(
                "INSERT INTO actions (id, created_at, expires_at, kind, origin, approver_id, status, payload) "
                "VALUES (?, 'a', 'b', 'jira_task', 'command', 1, 'pending', '{\"k\": 1}')", ("0" * 32,))
        with pytest.raises(sqlite3.IntegrityError):
            with connection:
                connection.execute(
                    "INSERT INTO actions (id, created_at, expires_at, kind, origin, approver_id, status, payload) "
                    "VALUES (?, 'a', 'b', 'jira_comment', 'command', 1, 'pending', '{}')", ("1" * 32,))
        create_tables(connection)
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 17
        assert connection.execute("SELECT item_key, status FROM jira_items").fetchall() == [("DEV-1", None)]
        assert connection.execute("SELECT id, kind, payload FROM actions").fetchall() == [("0" * 32, "jira_task", '{"k": 1}')]
        with connection:
            connection.execute(
                "INSERT INTO actions (id, created_at, expires_at, kind, origin, approver_id, status, payload) "
                "VALUES (?, 'a', 'b', 'jira_transition', 'command', 1, 'pending', '{}')", ("2" * 32,))
            connection.execute("UPDATE jira_items SET status = 'Done'")
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert "actions_approver_status" in [r[1] for r in connection.execute("PRAGMA index_list(actions)")]
    finally:
        connection.close()


def test_the_documents_name_the_new_things():
    root = Path(__file__).resolve().parents[2]
    contract = (root / "docs" / "api-contract.md").read_text(encoding="utf-8")
    model = (root / "docs" / "data-model.md").read_text(encoding="utf-8")
    for text in ("## 9p. Jira status and comment", "/api/jira/issues/{key}/transitions", "UNKNOWN_TRANSITION", "ISSUE_NOT_FOUND"):
        assert text in contract
    assert "jira_items.status" in model and f"**{schema.SCHEMA_VERSION}**" in model


def test_transition_dataclass():
    assert Transition("1", "a", "b").to_name == "b"
