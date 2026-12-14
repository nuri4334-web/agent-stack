"""S6-10 acceptance tests: Jira status change and comment through the approval card (K1-K7).

Written from the card (S6-10-jira-durum-ve-yorum) and the fixed technical interface (S6-10-TEKNIK-ARAYUZ) before the code
exists. Never a real Jira: the real executors run on tests/fake_jira.FakeJira (transitions, comment, status).

K1 status: card fields, one transitions call with the id looked up again at approval, the tab shows the new status
K2 comment: exact text, ADF, no `visibility`, a secret -> SECRET_IN_ACTION, NO_TITLE
K3 no_access (v6 body, Jira never called), blocked wins, ACTION_STALE after a change between proposal and approval
K4 UNKNOWN_TRANSITION: card cannot be approved; a transition that vanished before approval -> 409
K5 Jira error -> 502 TARGET_ERROR, `failed`, nothing of the token or of Jira's answer in logs or answers
K6 source scan of the client: no delete, no PUT to /issue, Jira writes only in three methods
K7 is the run of the existing S6-14 / S6-16 / Jira sync test files (see the proof run in the report; not copied here)
plus: the parse forms, schema 17 (and the in-place move), sync of the status, `GET /api/jira/issues/{key}/transitions`.

People: ali (Jira acc-ali: DEV only), ayse (acc-ayse: DEV, OPS, HR), admin (no Jira account). Projects: DEV 10001 and
OPS 10002 allowed, HR 10003 blocked, OLD 10004 excluded (fake_jira). The stored status of DEV-1 is "To Do"; DEV-2 has none.
Every setting the tests rely on is set here; nothing comes from .env.
"""
import ast
import base64
import dataclasses
import json
import logging
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

from app import gateway, settings
from app.actions import checks, registry, store
from app.actions.commands import parse_command
from app.audit.rules import GATEWAY_REASON_CODES
from app.database import schema
from app.database.schema import SCHEMA_VERSION, connect, create_tables
from app.jira_connector.client import HttpxJiraClient, JiraError
from app.jira_connector.sync import run_jira_sync
from tests import fake_jira

SERVER = Path(__file__).resolve().parents[1]
APP = SERVER / "app"
ROOT = SERVER.parent
NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)
SECRET_LINE = "DEPLOY_TOKEN=EXAMPLE-not-a-real-token-4711"
SECRET_VALUE = SECRET_LINE.split("=", 1)[1]
TRANSITIONS_PATH = "/rest/api/3/issue/DEV-1/transitions"
COMMENT_PATH = "/rest/api/3/issue/DEV-1/comment"
NOT_FOUND_BODY = {"error": {"code": "NOT_FOUND", "message": "Not found."}}
ZERO_SECURITY = {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}
CREDENTIALS = base64.b64encode(f"{fake_jira.EMAIL}:{fake_jira.API_TOKEN}".encode()).decode()
LEAKS = (
    fake_jira.API_TOKEN, fake_jira.EMAIL, CREDENTIALS, "EXAMPLE error", "EXAMPLE comment error",
    "EXAMPLE transition error", "EXAMPLE transition rejected", "EXAMPLE timeout",
)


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


def client_for(fake: fake_jira.FakeJira) -> HttpxJiraClient:
    return HttpxJiraClient(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None,
                           transport=fake.transport())


@pytest.fixture
def jira(monkeypatch):
    """The real jira_transition and jira_comment executors on the fake Jira; DEV-1 has the stored status "To Do"."""
    from app.actions.jira_update import JiraCommentExecutor, JiraTransitionExecutor

    monkeypatch.setattr(settings, "JIRA_BASE_URL", fake_jira.BASE_URL)
    fake = fake_jira.FakeJira()
    fake.opened = 0
    fake.closed = 0

    def factory():
        client = client_for(fake)
        fake.opened += 1
        original = client.close

        def close():
            fake.closed += 1
            original()

        client.close = close
        return client

    registry.register(JiraTransitionExecutor(client_factory=factory))
    registry.register(JiraCommentExecutor(client_factory=factory))
    execute("UPDATE jira_items SET status = 'To Do' WHERE item_key = 'DEV-1' AND kind = 'issue'")
    return fake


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


def writes(fake: fake_jira.FakeJira) -> list[tuple[str, str]]:
    return [(method, path) for method, path, _ in fake.calls if method != "GET"]


def gets(fake: fake_jira.FakeJira) -> list[str]:
    return [path for method, path, _ in fake.calls if method == "GET"]


def fields_of(action: dict) -> list[tuple[str, str]]:
    return [(f["label"], f["value"]) for f in action["fields"]]


def paragraphs(document: dict) -> list[str]:
    return ["".join(part["text"] for part in p.get("content", [])) for p in document["content"]]


def action_rows() -> list[tuple]:
    return rows("SELECT kind, status, payload, error_code, result_ref, result_url FROM actions")


def payload_of_only_action() -> dict:
    found = rows("SELECT payload FROM actions")
    assert len(found) == 1
    return json.loads(found[0][0])


def status_of(key: str) -> str | None:
    return rows("SELECT status FROM jira_items WHERE item_key = ? AND kind = 'issue'", (key,))[0][0]


def action_events() -> list[tuple]:
    return rows("SELECT decision, reason_code FROM audit_events WHERE step = 'action' ORDER BY id")


def no_leak(*texts: str) -> None:
    seen = "\n".join(texts)
    for secret in LEAKS:
        assert secret not in seen, secret


# =====================================================================================================================
# Commands: the parse forms (pure; C3, F3)
# =====================================================================================================================

@pytest.mark.parametrize("question, key, name", [
    ("move DEV-11 to In Progress", "DEV-11", "In Progress"),
    ("Move DEV-11 To In Progress", "DEV-11", "In Progress"),
    ("MOVE dev-11 TO in progress", "DEV-11", "in progress"),
    ("  move DEV-11 to Done  ", "DEV-11", "Done"),
    ("move\tDEV-11   to\tDone", "DEV-11", "Done"),
    ("move my_proj2-123456789 to Done", "MY_PROJ2-123456789", "Done"),
    ("move DEV-11 to " + "x" * 60, "DEV-11", "x" * 60),
    ("DEV-11 durumunu In Progress yap", "DEV-11", "In Progress"),
    ("dev-11 DURUMUNU Done YAP", "DEV-11", "Done"),
    ("  DEV-11 durumunu  Yapılıyor yap ", "DEV-11", "Yapılıyor"),
])
def test_parse_a_transition(question, key, name):
    command = parse_command(question)
    assert command is not None and command.kind == "jira_transition", question
    assert command.issue_key == key
    assert command.transition == name
    assert command.text == ""


@pytest.mark.parametrize("question, key, text", [
    ("comment on DEV-11: Looks good to me", "DEV-11", "Looks good to me"),
    ("Comment On dev-11 :   spaced out  ", "DEV-11", "spaced out"),
    ("COMMENT ON DEV-11:no space", "DEV-11", "no space"),
    ("comment on DEV-11: see https://example.test/a: b: c", "DEV-11", "see https://example.test/a: b: c"),
    ("comment on DEV-11: line one\nline two\n\nline four", "DEV-11", "line one\nline two\n\nline four"),
    ("comment on DEV-11:", "DEV-11", ""),
    ("comment on DEV-11:    \n  ", "DEV-11", ""),
    ("DEV-11'e yorum yaz: Güzel olmuş", "DEV-11", "Güzel olmuş"),
    ("DEV-11’a yorum yaz: curly apostrophe", "DEV-11", "curly apostrophe"),
    ("dev-11'ye YORUM YAZ: x", "DEV-11", "x"),
    ("DEV-11'ya yorum yaz :bitti: mi", "DEV-11", "bitti: mi"),
    ("DEV-11'e yorum yaz: satır bir\nsatır iki", "DEV-11", "satır bir\nsatır iki"),
])
def test_parse_a_comment(question, key, text):
    command = parse_command(question)
    assert command is not None and command.kind == "jira_comment", question
    assert command.issue_key == key
    assert command.text == text
    assert command.transition is None


@pytest.mark.parametrize("question", [
    "move DEV-11",                               # no "to NAME"
    "move DEV-11 to",                            # empty name
    "move DEV-11 to    ",                        # only spaces
    "please move DEV-11 to Done",                # not the whole question
    "move DEV-11 to Done please\nand more",      # a line break in the name
    "move DEV-11 to " + "x" * 61,                # name over 60 characters
    "move DEVX to Done",                         # no issue number
    "move 11 to Done",
    "move DEV-11 into Done",
    "move DEV-1234567890 to Done",               # more than 9 digits
    "move ABCDEFGHIJKLMNOPQRSTU-1 to Done",      # key part over 20 characters
    "move 1DEV-11 to Done",
    "DEV-11 durumunu yap",
    "DEV-11 durumunu Done",
    "DEV-11 status Done yap",
    "comment on DEV-11 no colon",
    "comment DEV-11: text",
    "comment on DEV: text",
    "comment on DEV-11 to Done",
    "DEV-11 yorum yaz: text",                    # no apostrophe suffix
    "DEV-11'e yorum: text",
    "DEV-11'i yorum yaz: text",                  # not one of e / a / ye / ya
    "please comment on DEV-11: text",
    "Summarize @DEV",
    "what is DEV-11 about?",
])
def test_other_forms_fall_through(question):
    command = parse_command(question)
    assert command is None or command.kind not in ("jira_transition", "jira_comment"), question


def test_the_whole_question_decides_so_other_commands_stay_what_they_were():
    task = parse_command("add a task for +ali in @DEV: comment on DEV-1: x")
    assert task is not None and task.kind == "jira_task"
    dm = parse_command("tell +ali on Slack: move DEV-1 to Done")
    assert dm is not None and dm.kind == "slack_dm"
    post = parse_command("post to #dev: move DEV-1 to Done")
    assert post is not None and post.kind == "slack_post"
    inner = parse_command("comment on DEV-1: tell +ali on Slack: hi there")
    assert inner is not None and inner.kind == "jira_comment" and inner.text == "tell +ali on Slack: hi there"


def test_the_command_repr_never_has_the_text_or_the_transition():
    comment = parse_command("comment on DEV-11: a private remark SHOULD-NOT-SHOW")
    move = parse_command("move DEV-11 to Secret Column Name")
    assert comment is not None and comment.kind == "jira_comment" and move is not None and move.kind == "jira_transition"
    for command in (comment, move):
        assert "SHOULD-NOT-SHOW" not in repr(command) and "Secret Column Name" not in repr(command)
        assert "private remark" not in repr(command)


def test_the_existing_commands_still_parse():
    assert parse_command("add a task for +ali in @DEV: Fix refund limit check").kind == "jira_task"
    assert parse_command("tell +ali on Slack: the refund fix is deployed").kind == "slack_dm"
    assert parse_command("post to #dev: the refund fix is deployed").kind == "slack_post"
    assert parse_command("@DEV'i özetle") is None


# =====================================================================================================================
# Registration and the reason codes
# =====================================================================================================================

def test_both_executors_are_registered_by_the_app():
    from app.actions.jira_update import JiraCommentExecutor, JiraTransitionExecutor

    assert isinstance(registry.executor_for("jira_transition"), JiraTransitionExecutor)
    assert isinstance(registry.executor_for("jira_comment"), JiraCommentExecutor)
    assert JiraTransitionExecutor.kind == "jira_transition" and JiraCommentExecutor.kind == "jira_comment"
    assert checks.CARD_TITLES["jira_transition"] == "Change this Jira task?"
    assert checks.CARD_TITLES["jira_comment"] == "Add this comment in Jira?"
    for kind in ("jira_transition", "jira_comment"):
        assert kind in checks.PROPOSERS and kind in checks.RECHECKS


def test_the_new_reason_codes_are_known_to_the_audit_log():
    for code in ("UNKNOWN_TRANSITION", "ISSUE_NOT_FOUND", "TARGET_ERROR"):
        assert code in GATEWAY_REASON_CODES


def test_the_transitions_of_the_executor_are_transition_objects(jira):
    from app.actions.jira_update import Transition

    jira.transitions = [
        {"id": "21", "name": "Start work", "to": {"name": "In Progress"}},
        {"id": "31", "name": "Done"},  # no "to": the name stands in
    ]
    assert dataclasses.is_dataclass(Transition)
    found = registry.executor_for("jira_transition").transitions("DEV-1")
    assert [(t.id, t.name, t.to_name) for t in found] == [("21", "Start work", "In Progress"), ("31", "Done", "Done")]
    assert all(isinstance(t, Transition) for t in found)


# =====================================================================================================================
# K1: the status change
# =====================================================================================================================

def test_k1_the_card_has_the_right_fields_and_the_row_the_right_payload(client_as, jira):
    body = ask(client_as("ali"), "move DEV-1 to in progress")
    assert body["status"] == "action_proposed"
    assert body["answer"] == gateway.ACTION_PROPOSED_ANSWER
    assert body["security"] == ZERO_SECURITY
    action = body["action"]
    assert action["kind"] == "jira_transition" and action["origin"] == "command" and action["status"] == "pending"
    assert action["title"] == "Change this Jira task?"
    assert fields_of(action) == [("Task", "DEV-1"), ("From", "To Do"), ("To", "In Progress")]  # Jira's spelling
    assert action["warnings"] == [] and action["can_approve"] is True and action["diff"] is None
    assert re.fullmatch(r"[0-9a-f]{32}", action["id"])
    assert payload_of_only_action() == {
        "project_id": "10001", "project_key": "DEV", "issue_key": "DEV-1", "transition_name": "In Progress",
        "to_status": "In Progress", "from_status": "To Do",
    }
    assert [(m, p) for m, p, _ in jira.calls] == [("GET", TRANSITIONS_PATH)]  # one live read, no write


def test_k1_the_card_shows_jiras_transition_name_and_the_payload_keeps_where_it_leads(client_as, jira):
    action = propose(client_as("ali"), "move DEV-1 to RESOLVE IT")
    assert fields_of(action) == [("Task", "DEV-1"), ("From", "To Do"), ("To", "Resolve it")]
    payload = payload_of_only_action()
    assert payload["transition_name"] == "Resolve it" and payload["to_status"] == "Done"
    assert "51" not in json.dumps(payload), "the id is looked up again at approval, it is not stored"


def test_k1_a_task_without_a_stored_status_has_from_unknown(client_as, jira):
    action = propose(client_as("ali"), "move DEV-2 to Done")
    assert fields_of(action) == [("Task", "DEV-2"), ("From", "Unknown"), ("To", "Done")]
    assert payload_of_only_action()["from_status"] is None


def test_k1_the_turkish_form_and_a_padded_name_work_end_to_end(client_as, jira):
    action = propose(client_as("ali"), "dev-1 DURUMUNU   done   yap")
    assert fields_of(action) == [("Task", "DEV-1"), ("From", "To Do"), ("To", "Done")]
    assert approve(client_as("ali"), action["id"]).status_code == 200
    assert jira.transitioned == [("DEV-1", "31")]


def test_k1_approve_makes_exactly_one_transitions_call_with_the_right_id(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to In Progress")
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    done = r.json()["action"]
    assert done["status"] == "done" and done["kind"] == "jira_transition"
    assert done["result"] == {"ref": "DEV-1", "url": f"{fake_jira.BASE_URL}/browse/DEV-1"}
    assert writes(jira) == [("POST", TRANSITIONS_PATH)]
    assert jira.calls[-1][:2] == ("POST", TRANSITIONS_PATH)
    assert jira.calls[-1][2] == {"transition": {"id": "21"}}
    assert jira.transitioned == [("DEV-1", "21")]
    assert action_rows() == [("jira_transition", "done", "{}", None, "DEV-1", f"{fake_jira.BASE_URL}/browse/DEV-1")]
    assert action_events()[-1] == ("ok", None)


def test_k1_the_new_status_is_stored_and_the_tab_shows_it_at_once(client_as, jira):
    execute("UPDATE jira_items SET sent_at = ? WHERE item_key = 'DEV-1' AND kind = 'issue'",
            (datetime.now(timezone.utc).isoformat(),))
    client = client_as("ali")
    shown = lambda: {i["key"]: i["status"] for i in client.get("/api/jira/projects/DEV/items").json()["items"]}  # noqa: E731
    assert shown() == {"DEV-1": "To Do"}
    assert approve(client, propose(client, "move DEV-1 to Resolve it")["id"]).status_code == 200
    assert status_of("DEV-1") == "Done"  # where the transition leads, not its own name
    assert shown() == {"DEV-1": "Done"}
    assert status_of("DEV-2") is None and status_of("DEV-3") is None
    assert rows("SELECT count(*) FROM jira_items WHERE status IS NOT NULL") == [(1,)]


def test_k1_the_id_is_looked_up_again_at_approval(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to In Progress")
    assert [t["id"] for t in jira.transitions if t["name"] == "In Progress"] == ["21"]
    for transition in jira.transitions:
        if transition["name"] == "In Progress":
            transition["id"] = "77"
    gets_before = len(gets(jira))
    assert approve(client, action["id"]).status_code == 200
    assert len(gets(jira)) > gets_before, "a live read at approval"
    assert jira.calls[-1][2] == {"transition": {"id": "77"}}
    assert jira.transitioned == [("DEV-1", "77")]


def test_k1_a_second_approval_does_not_call_jira_again(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to Done")
    assert approve(client, action["id"]).status_code == 200
    again = approve(client, action["id"])
    assert again.status_code == 409 and again.json()["error"]["code"] == "ACTION_NOT_PENDING"
    assert len(jira.transitioned) == 1 and len(writes(jira)) == 1


def test_k1_the_action_is_listed_with_its_result(client_as, jira):
    client = client_as("ali")
    approve(client, propose(client, "move DEV-1 to Done")["id"])
    listed = client.get("/api/actions?status=all").json()["actions"]
    assert [(a["kind"], a["status"], a["fields"]) for a in listed] == [("jira_transition", "done", [])]
    assert listed[0]["result"] == {"ref": "DEV-1", "url": f"{fake_jira.BASE_URL}/browse/DEV-1"}


def test_the_pending_list_shows_the_same_card_as_the_proposal(client_as, jira):
    client = client_as("ayse")
    move = propose(client, "move DEV-1 to Resolve it")
    comment = propose(client, "comment on DEV-1: please look\nat the second line")
    listed = {a["id"]: a for a in client.get("/api/actions").json()["actions"]}
    for proposal in (move, comment):
        shown = listed[proposal["id"]]
        assert shown["title"] == proposal["title"] and shown["can_approve"] is True
        assert fields_of(shown) == fields_of(proposal)
    assert fields_of(listed[comment["id"]])[1] == (
        "Comment", "Comment from ayse via Agent Stack: please look\nat the second line")


def test_k1_a_cancelled_card_never_calls_jira(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to Done")
    assert client.post(f"/api/actions/{action['id']}/cancel", json={"reason": "cancel"}).status_code == 204
    assert writes(jira) == [] and status_of("DEV-1") == "To Do"


def test_k1_every_client_the_executors_open_is_closed(client_as, jira):
    client = client_as("ali")
    approve(client, propose(client, "move DEV-1 to Done")["id"])
    approve(client, propose(client, "comment on DEV-1: hello")["id"])
    assert jira.opened >= 3 and jira.closed == jira.opened


# --- K4: an unknown status name -------------------------------------------------------------------------------------

def test_k4_an_unknown_name_gives_a_card_that_cannot_be_approved_and_stores_nothing(client_as, jira):
    body = ask(client_as("ali"), "move DEV-1 to Flying Carpet")
    assert body["status"] == "action_proposed"
    action = body["action"]
    assert action["can_approve"] is False and action["warnings"] == ["UNKNOWN_TRANSITION"]
    assert action["id"] is None and action["title"] == "Change this Jira task?"
    assert fields_of(action) == [("Task", "DEV-1"), ("From", "To Do"), ("To", "Flying Carpet")]
    assert action_rows() == []
    assert writes(jira) == []
    assert body["security"]["alarm"] is False


def test_k4_a_name_that_only_looks_like_a_transition_is_unknown(client_as, jira):
    for name in ("In Progres", "In  Progress", "Progress", "Done!", "Resolve"):
        action = propose_card(client_as("ali"), f"move DEV-1 to {name}")
        assert action["warnings"] == ["UNKNOWN_TRANSITION"], name
    assert action_rows() == []


def propose_card(client, question: str) -> dict:
    return ask(client, question)["action"]


def test_k4_a_secret_looking_name_is_not_scanned_it_is_just_unknown(client_as, jira):
    body = ask(client_as("ali"), f"move DEV-1 to {SECRET_LINE}")
    assert body["action"]["warnings"] == ["UNKNOWN_TRANSITION"]
    assert body["security"]["alarm"] is False
    assert action_rows() == []


def test_k4_a_transition_that_vanished_before_approval_is_stale_and_nothing_is_written(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to In Progress")
    jira.transitions = [t for t in jira.transitions if t["name"] != "In Progress"]
    r = approve(client, action["id"])
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "ACTION_STALE" and r.json()["error"]["reason"] == "UNKNOWN_TRANSITION"
    assert writes(jira) == [] and jira.transitioned == []
    assert action_rows() == [("jira_transition", "failed", "{}", "UNKNOWN_TRANSITION", None, None)]
    assert status_of("DEV-1") == "To Do"
    assert action_events()[-1] == ("stopped", "UNKNOWN_TRANSITION")


def test_k4_the_same_name_with_other_letter_case_still_matches_at_approval(client_as, jira):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to done")
    for transition in jira.transitions:
        transition["name"] = transition["name"].upper()
    assert approve(client, action["id"]).status_code == 200
    assert jira.transitioned == [("DEV-1", "31")]


def test_k4_a_jira_error_at_the_lookup_of_the_approval_is_502_and_nothing_is_written(client_as, jira, caplog):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to In Progress")
    jira.errors[TRANSITIONS_PATH] = 500
    with caplog.at_level(logging.DEBUG):
        r = approve(client, action["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert writes(jira) == []
    assert action_rows() == [("jira_transition", "failed", "{}", "TARGET_ERROR", None, None)]
    no_leak(r.text, caplog.text)


def test_the_card_warns_when_jira_cannot_be_read_at_the_proposal(client_as, jira, caplog):
    jira.errors[TRANSITIONS_PATH] = 500
    with caplog.at_level(logging.DEBUG):
        body = ask(client_as("ali"), "move DEV-1 to In Progress")
    action = body["action"]
    assert body["status"] == "action_proposed"
    assert action["can_approve"] is False and action["warnings"] == ["TARGET_ERROR"] and action["id"] is None
    assert action_rows() == []
    no_leak(json.dumps(body), caplog.text)


@pytest.mark.parametrize("break_it", [
    lambda jira: setattr(jira, "transitions_get_error", httpx.ReadTimeout("EXAMPLE timeout")),
    lambda jira: setattr(jira, "transitions_body", {"unexpected": "shape"}),
    lambda jira: setattr(jira, "transitions_body", ["not", "an", "object"]),
])
def test_the_card_warns_on_a_timeout_or_a_malformed_answer_too(client_as, jira, break_it):
    break_it(jira)
    action = ask(client_as("ali"), "move DEV-1 to In Progress")["action"]
    assert action["can_approve"] is False and action["warnings"] == ["TARGET_ERROR"]
    assert action_rows() == []


def test_the_card_warns_when_jira_is_not_configured(client_as, monkeypatch):
    from app.actions.jira_update import JiraTransitionExecutor

    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    monkeypatch.setattr(settings, "JIRA_EMAIL", "")
    monkeypatch.setattr(settings, "JIRA_API_TOKEN", "")
    registry.register(JiraTransitionExecutor())  # the default client factory
    action = ask(client_as("ali"), "move DEV-1 to Done")["action"]
    assert action["can_approve"] is False and action["warnings"] == ["TARGET_ERROR"]
    assert action_rows() == []


# =====================================================================================================================
# K2: the comment
# =====================================================================================================================

def test_k2_the_card_shows_the_exact_text_and_jira_is_not_called(client_as, jira):
    body = ask(client_as("ali"), "comment on DEV-1: Looks good to me")
    action = body["action"]
    assert body["status"] == "action_proposed" and body["security"] == ZERO_SECURITY
    assert action["kind"] == "jira_comment" and action["title"] == "Add this comment in Jira?"
    assert fields_of(action) == [("Task", "DEV-1"), ("Comment", "Comment from ali via Agent Stack: Looks good to me")]
    assert action["can_approve"] is True and action["warnings"] == []
    assert payload_of_only_action() == {
        "project_id": "10001", "project_key": "DEV", "issue_key": "DEV-1", "text": "Looks good to me", "username": "ali",
    }
    assert jira.calls == []


def test_k2_approve_posts_one_adf_comment_with_the_prefix_and_no_visibility(client_as, jira):
    client = client_as("ali")
    action = propose(client, "comment on DEV-1: Looks good to me")
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    assert r.json()["action"]["status"] == "done"
    assert r.json()["action"]["result"] == {"ref": "DEV-1", "url": f"{fake_jira.BASE_URL}/browse/DEV-1"}
    assert writes(jira) == [("POST", COMMENT_PATH)]
    [(key, request_body)] = jira.comments_posted
    assert key == "DEV-1"
    assert set(request_body) == {"body"}, "nothing but the body (no visibility, no properties)"
    document = request_body["body"]
    assert document["type"] == "doc" and document["version"] == 1
    assert [p["type"] for p in document["content"]] == ["paragraph"]
    assert paragraphs(document) == ["Comment from ali via Agent Stack: Looks good to me"]
    assert "visibility" not in json.dumps(request_body).lower()
    assert action_rows() == [("jira_comment", "done", "{}", None, "DEV-1", f"{fake_jira.BASE_URL}/browse/DEV-1")]
    assert status_of("DEV-1") == "To Do", "a comment changes no status"


def test_k2_one_paragraph_per_non_empty_line_and_the_prefix_only_on_the_first(client_as, jira):
    client = client_as("ayse")
    action = propose(client, "comment on DEV-1: first line\n\nsecond line\n   \nthird: line")
    assert fields_of(action)[1] == (
        "Comment", "Comment from ayse via Agent Stack: first line\n\nsecond line\n   \nthird: line")
    assert approve(client, action["id"]).status_code == 200
    document = jira.comments_posted[0][1]["body"]
    assert paragraphs(document) == [
        "Comment from ayse via Agent Stack: first line", "second line", "third: line"]


def test_k2_the_turkish_form_and_the_exact_text_with_special_characters(client_as, jira):
    client = client_as("ali")
    text = "Güzel <b>olmuş</b> & \"tamam\" ✓ 100%"
    action = propose(client, f"DEV-1'e yorum yaz: {text}")
    assert fields_of(action)[1] == ("Comment", f"Comment from ali via Agent Stack: {text}")
    assert approve(client, action["id"]).status_code == 200
    assert paragraphs(jira.comments_posted[0][1]["body"]) == [f"Comment from ali via Agent Stack: {text}"]


def test_k2_a_comment_of_exactly_1000_characters_is_fine_and_1001_is_not(client_as, jira):
    words = "lorem ipsum " * 90
    assert propose(client_as("ali"), "comment on DEV-1: " + words[:1000])["can_approve"] is True
    long = ask(client_as("ali"), "comment on DEV-1: " + words[:1001])["action"]
    assert long["can_approve"] is False and long["warnings"] == ["NO_TITLE"] and long["id"] is None
    assert len(action_rows()) == 1


@pytest.mark.parametrize("question", ["comment on DEV-1:", "comment on DEV-1:   \n  ", "DEV-1'e yorum yaz:"])
def test_k2_an_empty_comment_is_no_title(client_as, jira, question):
    action = ask(client_as("ali"), question)["action"]
    assert action["can_approve"] is False and action["warnings"] == ["NO_TITLE"] and action["id"] is None
    assert action_rows() == [] and jira.calls == []


def test_k2_a_secret_is_masked_never_stored_and_the_card_cannot_be_approved(client_as, jira, caplog):
    with caplog.at_level(logging.DEBUG):
        body = ask(client_as("ali"), f"comment on DEV-1: rotate {SECRET_LINE} today")
    action = body["action"]
    assert body["status"] == "action_proposed"
    assert action["can_approve"] is False and "SECRET_IN_ACTION" in action["warnings"] and action["id"] is None
    assert body["security"]["alarm"] is True and body["security"]["masked"] >= 1
    assert SECRET_VALUE not in json.dumps(body) and SECRET_VALUE not in caplog.text
    assert "[REDACTED]" in json.dumps(action["fields"])
    assert action_rows() == [] and jira.calls == []
    for table in ("audit_events", "actions", "masked_texts"):
        assert SECRET_VALUE not in json.dumps(rows(f"SELECT * FROM {table}")), table
    sanitization = rows("SELECT alarm FROM audit_events WHERE request_id = ? AND step = 'sanitization'",
                        (body["request_id"],))
    assert sanitization == [(1,)]


def test_k2_a_comment_that_gained_a_secret_or_lost_its_text_is_stale(client_as, jira):
    client = client_as("ali")
    action = propose(client, "comment on DEV-1: harmless")
    payload = payload_of_only_action() | {"text": f"harmless {SECRET_LINE}"}
    execute("UPDATE actions SET payload = ?", (json.dumps(payload),))
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "SECRET_IN_ACTION"
    action = propose(client, "comment on DEV-1: harmless")
    execute("UPDATE actions SET payload = ? WHERE status = 'pending'", (json.dumps(payload | {"text": "  "}),))
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "NO_TITLE"
    assert jira.comments_posted == [] and writes(jira) == []


def test_k2_the_comment_is_attributed_to_the_asking_person(client_as, jira):
    for username in ("ali", "ayse"):
        client = client_as(username)
        assert approve(client, propose(client, "comment on DEV-1: hi")["id"]).status_code == 200
    assert [paragraphs(body["body"])[0] for _, body in jira.comments_posted] == [
        "Comment from ali via Agent Stack: hi", "Comment from ayse via Agent Stack: hi"]


# =====================================================================================================================
# K3: access (no_access, blocked wins, stale)
# =====================================================================================================================

REFUSED = [
    # asker, question, reason of the authorization row
    ("ali", "move OPS-1 to Done", "NOT_PROJECT_MEMBER"),
    ("ali", "comment on OPS-1: x", "NOT_PROJECT_MEMBER"),
    ("ayse", "move HR-1 to Done", "PROJECT_NOT_ALLOWED"),
    ("ayse", "comment on HR-1: x", "PROJECT_NOT_ALLOWED"),
    ("ayse", "move OLD-1 to Done", "PROJECT_NOT_ALLOWED"),
    ("ayse", "comment on XYZ-1: x", "PROJECT_NOT_ALLOWED"),
    ("admin", "move DEV-1 to Done", "NO_JIRA_ACCOUNT"),
    ("admin", "comment on DEV-1: x", "NO_JIRA_ACCOUNT"),
    ("unlinked", "DEV-1 durumunu Done yap", "NO_JIRA_ACCOUNT"),
    ("ali", "move DEV-99 to Done", "ISSUE_NOT_FOUND"),
    ("ali", "comment on DEV-99: x", "ISSUE_NOT_FOUND"),
    ("ali", "DEV-99'e yorum yaz: x", "ISSUE_NOT_FOUND"),
]


@pytest.mark.parametrize("asker, question, reason", REFUSED)
def test_k3_a_refusal_is_the_v6_no_access_body_and_jira_is_never_called(client_as, jira, asker, question, reason):
    body = ask(client_as(asker), question)
    assert body == {
        "request_id": body["request_id"], "status": "no_access", "answer": gateway.NO_ACCESS_ANSWER,
        "sources": [], "removed_messages": [], "security": ZERO_SECURITY,
    }
    assert action_rows() == []
    assert jira.calls == []
    events = rows("SELECT step, decision, reason_code FROM audit_events WHERE request_id = ?", (body["request_id"],))
    assert events[-1] == ("authorization", "stopped", reason)


def test_k3_the_refusals_look_alike_from_outside(client_as, jira):
    bodies = []
    for asker, question, _ in REFUSED:
        body = ask(client_as(asker), question)
        bodies.append({k: v for k, v in body.items() if k != "request_id"})
    assert all(b == bodies[0] for b in bodies)


def test_k3_the_refusal_is_the_body_of_a_refused_question(client_as, jira):
    command = ask(client_as("ali"), "move OPS-1 to Done")
    question = ask(client_as("ali"), "@OPS'u özetle")
    assert {k: v for k, v in command.items() if k != "request_id"} == {
        k: v for k, v in question.items() if k != "request_id"}


def test_k3_the_blocked_list_wins_even_when_the_project_is_allowed_everywhere(client_as, jira, monkeypatch):
    execute("UPDATE jira_projects SET status = 'allowed' WHERE jira_id = '10003'")
    monkeypatch.setattr(settings, "ALLOWED_JIRA_PROJECTS", ["10001", "10002", "10003"])
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003"])
    ayse = client_as("ayse")
    for question in ("move HR-1 to Done", "comment on HR-1: x"):
        assert ask(ayse, question)["status"] == "no_access"
    assert jira.calls == [] and action_rows() == []
    assert ask(ayse, "move OPS-1 to Done")["status"] == "action_proposed"  # the other projects are unaffected


@pytest.mark.parametrize("question", ["move DEV-1 to Done", "comment on DEV-1: x"])
def test_k3_a_project_blocked_in_the_settings_is_refused_at_the_proposal(client_as, jira, monkeypatch, question):
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003", "10001"])
    assert ask(client_as("ali"), question)["status"] == "no_access"
    assert jira.calls == [] and action_rows() == []


def test_k3_an_issue_row_of_another_project_is_not_found(client_as, jira):
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts) "
        "VALUES ('10002', 'DEV-50', 'issue', 'acc-ali', '2026-10-25T09:00:00+00:00', 'x', '{}')")
    for question in ("move DEV-50 to Done", "comment on DEV-50: x"):
        assert ask(client_as("ayse"), question)["status"] == "no_access"
    assert jira.calls == []


def test_k3_a_comment_row_is_not_an_issue(client_as, jira):
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts) "
        "VALUES ('10001', 'DEV-60', 'comment', 'acc-ali', '2026-10-25T09:00:00+00:00', 'x', '{}')")
    assert ask(client_as("ali"), "move DEV-60 to Done")["status"] == "no_access"
    assert jira.calls == []


def test_k3_a_refusal_never_reaches_the_ai(client_as, jira, sent_to_ai):
    ask(client_as("ali"), "move OPS-1 to Done")
    ask(client_as("ali"), "comment on DEV-1: hello")
    assert sent_to_ai == []


STALE_CASES = [
    ("blocked_now", lambda m: m.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003", "10001"]), "PROJECT_NOT_ALLOWED"),
    ("project_excluded", lambda m: execute("UPDATE jira_projects SET status = 'excluded' WHERE jira_id = '10001'"),
     "PROJECT_NOT_ALLOWED"),
    ("issue_gone", lambda m: execute("DELETE FROM jira_items WHERE item_key = 'DEV-1' AND kind = 'issue'"),
     "ISSUE_NOT_FOUND"),
    ("jira_unlinked", lambda m: execute("DELETE FROM linked_accounts WHERE source = 'jira' AND source_account_id = 'acc-ali'"),
     "NO_JIRA_ACCOUNT"),
    ("access_lost", lambda m: execute("DELETE FROM jira_project_access WHERE account_id = 'acc-ali'"),
     "NOT_PROJECT_MEMBER"),
]


@pytest.mark.parametrize("question", ["move DEV-1 to Done", "comment on DEV-1: please check"])
@pytest.mark.parametrize("name, change, reason", STALE_CASES, ids=[c[0] for c in STALE_CASES])
def test_k3_a_change_between_proposal_and_approval_is_stale_and_jira_is_not_called(
    client_as, jira, monkeypatch, question, name, change, reason,
):
    client = client_as("ali")
    action = propose(client, question)
    calls_after_proposal = len(jira.calls)
    change(monkeypatch)
    r = approve(client, action["id"])
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "ACTION_STALE" and r.json()["error"]["reason"] == reason
    assert len(jira.calls) == calls_after_proposal, "Jira was called after the proposal"
    assert writes(jira) == []
    [(kind, status, payload, error_code, ref, url)] = action_rows()
    assert (status, payload, error_code, ref, url) == ("failed", "{}", reason, None, None)
    assert action_events()[-1] == ("stopped", reason)


def test_k3_a_project_blocked_between_proposal_and_approval_by_blocked_wins_over_an_allowed_list(
    client_as, jira, monkeypatch,
):
    client = client_as("ali")
    action = propose(client, "move DEV-1 to Done")
    monkeypatch.setattr(settings, "ALLOWED_JIRA_PROJECTS", ["10001", "10002"])
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10001"])  # allowed AND blocked: blocked wins
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "PROJECT_NOT_ALLOWED"
    assert writes(jira) == []


# =====================================================================================================================
# K5: Jira errors
# =====================================================================================================================

def _break_transition_post(fake, status=None, error=None):
    if status is not None:
        fake.transition_status = status
    if error is not None:
        fake.transition_error = error


def _break_comment_post(fake, status=None, error=None):
    if status is not None:
        fake.comment_status = status
    if error is not None:
        fake.comment_error = error


FAILURES = [
    ("move DEV-1 to Done", lambda f: _break_transition_post(f, status=500)),
    ("move DEV-1 to Done", lambda f: _break_transition_post(f, status=403)),
    ("move DEV-1 to Done", lambda f: _break_transition_post(f, status=400)),
    ("move DEV-1 to Done", lambda f: _break_transition_post(f, status=200)),  # 204 is the only success
    ("move DEV-1 to Done", lambda f: _break_transition_post(f, error=httpx.ReadTimeout("EXAMPLE timeout"))),
    ("comment on DEV-1: hello", lambda f: _break_comment_post(f, status=500)),
    ("comment on DEV-1: hello", lambda f: _break_comment_post(f, status=403)),
    ("comment on DEV-1: hello", lambda f: _break_comment_post(f, status=400)),
    ("comment on DEV-1: hello", lambda f: _break_comment_post(f, status=200)),  # 201 is the only success
    ("comment on DEV-1: hello", lambda f: _break_comment_post(f, error=httpx.ReadTimeout("EXAMPLE timeout"))),
]


@pytest.mark.parametrize("question, setup", FAILURES)
def test_k5_a_jira_error_is_502_failed_and_leaks_nothing(client_as, jira, caplog, question, setup):
    client = client_as("ali")
    action = propose(client, question)
    setup(jira)
    with caplog.at_level(logging.DEBUG):
        r = approve(client, action["id"])
    assert r.status_code == 502, r.text
    assert r.json()["error"]["code"] == "TARGET_ERROR"
    assert r.json().get("action") is None
    kind, status, payload, error_code, ref, url = action_rows()[0]
    assert (status, payload, error_code, ref, url) == ("failed", "{}", "TARGET_ERROR", None, None)
    assert status_of("DEV-1") == "To Do", "a failed change leaves the stored status alone"
    assert action_events()[-1] == ("error", "TARGET_ERROR")
    no_leak(r.text, caplog.text, json.dumps(rows("SELECT * FROM audit_events")), json.dumps(action_rows()))
    assert client.get("/api/actions?status=all").json()["actions"][0]["error_code"] == "TARGET_ERROR"


def test_k5_jira_not_configured_at_approval_is_a_target_error(client_as, jira, monkeypatch):
    from app.actions.jira_update import JiraCommentExecutor

    client = client_as("ali")
    action = propose(client, "comment on DEV-1: hello")
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    registry.register(JiraCommentExecutor())  # default factory, nothing configured
    r = approve(client, action["id"])
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert action_rows()[0][1] == "failed"


def test_k5_the_token_is_only_in_the_header(client_as, jira, caplog):
    seen_urls = []
    original = jira.handler

    def spy(request):
        seen_urls.append(str(request.url) + (request.content or b"").decode())
        return original(request)

    jira.handler = spy
    client = client_as("ali")
    with caplog.at_level(logging.DEBUG):
        approve(client, propose(client, "move DEV-1 to Done")["id"])
        approve(client, propose(client, "comment on DEV-1: hello")["id"])
    assert seen_urls and all(fake_jira.API_TOKEN not in u and CREDENTIALS not in u for u in seen_urls)
    no_leak(caplog.text)


# =====================================================================================================================
# GET /api/jira/issues/{key}/transitions (F2)
# =====================================================================================================================

def get_transitions(client, key: str = "DEV-1"):
    return client.get(f"/api/jira/issues/{key}/transitions")


def test_the_transitions_endpoint_lists_names_only_in_jiras_order_without_repeats(client_as, jira):
    jira.transitions = [
        {"id": "21", "name": "In Progress", "to": {"name": "In Progress"}},
        {"id": "11", "name": "To Do", "to": {"name": "To Do"}},
        {"id": "22", "name": "In Progress", "to": {"name": "In Progress"}},
        {"id": "31", "name": "Done", "to": {"name": "Done"}},
    ]
    r = get_transitions(client_as("ali"))
    assert r.status_code == 200, r.text
    assert r.json() == {"transitions": [{"name": "In Progress"}, {"name": "To Do"}, {"name": "Done"}]}
    assert "21" not in r.text and '"id"' not in r.text and "to_name" not in r.text
    assert [(m, p) for m, p, _ in jira.calls] == [("GET", TRANSITIONS_PATH)]


def test_the_transitions_endpoint_reads_the_key_in_any_case(client_as, jira):
    r = get_transitions(client_as("ali"), "dev-1")
    assert r.status_code == 200
    assert [t["name"] for t in r.json()["transitions"]] == ["To Do", "In Progress", "Done", "Resolve it"]
    assert gets(jira) == [TRANSITIONS_PATH]


def test_the_transitions_endpoint_changes_nothing_and_writes_no_audit_row(client_as, jira, sent_to_ai):
    client = client_as("ali")
    before = rows("SELECT count(*) FROM audit_events")
    for key in ("DEV-1", "OPS-1", "DEV-99"):
        get_transitions(client, key)
    assert rows("SELECT count(*) FROM audit_events") == before
    assert rows("SELECT count(*) FROM actions") == [(0,)]
    assert sent_to_ai == [] and writes(jira) == []


REFUSED_READS = [
    ("ali", "OPS-1"),      # not a member
    ("ayse", "HR-1"),      # blocked
    ("ayse", "OLD-1"),     # excluded
    ("ali", "XYZ-1"),      # unknown project
    ("ali", "DEV-99"),     # not in jira_items
    ("admin", "DEV-1"),    # no Jira account
    ("ali", "DEV-1%23c1"), # not an issue key
    ("ali", "nonsense"),
    ("ali", "DEV-0001x"),
]


@pytest.mark.parametrize("asker, key", REFUSED_READS)
def test_the_transitions_endpoint_answers_every_refusal_with_the_same_404_and_never_calls_jira(
    client_as, jira, asker, key,
):
    r = get_transitions(client_as(asker), key)
    assert r.status_code == 404
    assert r.json() == NOT_FOUND_BODY
    assert jira.calls == []


def test_the_transitions_endpoint_refuses_a_blocked_project_even_when_allowed_everywhere(client_as, jira, monkeypatch):
    execute("UPDATE jira_projects SET status = 'allowed' WHERE jira_id = '10003'")
    monkeypatch.setattr(settings, "ALLOWED_JIRA_PROJECTS", ["10001", "10002", "10003"])
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003"])
    r = get_transitions(client_as("ayse"), "HR-1")
    assert r.status_code == 404 and r.json() == NOT_FOUND_BODY and jira.calls == []


def test_the_transitions_endpoint_needs_a_session(anonymous_client, jira):
    before = rows("SELECT count(*) FROM audit_events")
    r = get_transitions(anonymous_client())
    assert r.status_code == 401
    assert jira.calls == []
    assert rows("SELECT count(*) FROM audit_events") == before


@pytest.mark.parametrize("break_it", [
    lambda jira: jira.errors.update({TRANSITIONS_PATH: 500}),
    lambda jira: jira.errors.update({TRANSITIONS_PATH: 403}),
    lambda jira: setattr(jira, "transitions_get_error", httpx.ReadTimeout("EXAMPLE timeout")),
    lambda jira: setattr(jira, "transitions_body", {"transitions": "nope"}),
])
def test_the_transitions_endpoint_answers_502_when_jira_fails(client_as, jira, caplog, break_it):
    break_it(jira)
    with caplog.at_level(logging.DEBUG):
        r = get_transitions(client_as("ali"))
    assert r.status_code == 502
    assert r.json() == {"error": {"code": "TARGET_ERROR", "message": "Could not reach Jira."}}
    no_leak(r.text, caplog.text)


def test_the_transitions_endpoint_answers_502_when_jira_is_not_configured(client_as, monkeypatch):
    from app.actions.jira_update import JiraTransitionExecutor

    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    registry.register(JiraTransitionExecutor())
    r = get_transitions(client_as("ali"))
    assert r.status_code == 502
    assert r.json() == {"error": {"code": "TARGET_ERROR", "message": "Could not reach Jira."}}


# =====================================================================================================================
# The Jira client (the only place that talks to Jira): validation and the three new calls
# =====================================================================================================================

def test_client_issue_transitions_returns_the_list_and_checks_the_key():
    fake = fake_jira.FakeJira()
    client = client_for(fake)
    found = client.issue_transitions("DEV-1")
    assert [t["name"] for t in found] == ["To Do", "In Progress", "Done", "Resolve it"]
    assert [(m, p) for m, p, _ in fake.calls] == [("GET", TRANSITIONS_PATH)]
    for bad in ("dev-1", "DEV-1/../DEV-2", "DEV-", "DEV-1 ", "DEV-1234567890", "A" * 21 + "-1", "", "DEV-1\n"):
        with pytest.raises(JiraError) as error:
            client.issue_transitions(bad)
        assert error.value.code == "invalid_issue_key", repr(bad)
    assert len(fake.calls) == 1, "a bad key never becomes a request"


@pytest.mark.parametrize("body", [{"nothing": 1}, {"transitions": {}}, [], "x", {"transitions": None}])
def test_client_issue_transitions_refuses_a_malformed_answer(body):
    fake = fake_jira.FakeJira()
    fake.transitions_body = body
    with pytest.raises(JiraError) as error:
        client_for(fake).issue_transitions("DEV-1")
    assert error.value.code == "invalid_response"


def test_client_transition_issue_posts_the_id_and_expects_204():
    fake = fake_jira.FakeJira()
    client = client_for(fake)
    assert client.transition_issue("DEV-1", "21") is None
    assert fake.calls == [("POST", TRANSITIONS_PATH, {"transition": {"id": "21"}})]
    assert fake.transitioned == [("DEV-1", "21")]
    for bad_id in ("", "abc", "2 1", "21; DROP", "12345678901", "-1", "２１", "21\n"):
        with pytest.raises(JiraError) as error:
            client.transition_issue("DEV-1", bad_id)
        assert error.value.code == "invalid_transition_id", repr(bad_id)
    with pytest.raises(JiraError) as error:
        client.transition_issue("dev-1", "21")
    assert error.value.code == "invalid_issue_key"
    assert len(fake.calls) == 1
    with pytest.raises(JiraError) as error:  # 10 digits are the longest id: valid, so it goes to Jira (which refuses it)
        client.transition_issue("DEV-1", "1234567890")
    assert error.value.code == "http_400"


@pytest.mark.parametrize("status", [200, 201, 400, 401, 403, 404, 500])
def test_client_transition_issue_refuses_anything_but_204(status):
    fake = fake_jira.FakeJira()
    fake.transition_status = status
    with pytest.raises(JiraError) as error:
        client_for(fake).transition_issue("DEV-1", "21")
    assert "EXAMPLE" not in str(error.value) and "EXAMPLE" not in repr(error.value)
    assert fake_jira.API_TOKEN not in str(error.value)


def test_client_add_comment_posts_only_the_body_and_expects_201():
    fake = fake_jira.FakeJira()
    client = client_for(fake)
    document = fake_jira.adf("hello")
    answer = client.add_comment("DEV-1", document)
    assert isinstance(answer, dict)
    assert fake.calls == [("POST", COMMENT_PATH, {"body": document})]
    for bad_key in ("dev-1", "DEV-1/x", ""):
        with pytest.raises(JiraError) as error:
            client.add_comment(bad_key, document)
        assert error.value.code == "invalid_issue_key"
    assert len(fake.calls) == 1


@pytest.mark.parametrize("status", [200, 204, 400, 403, 404, 500])
def test_client_add_comment_refuses_anything_but_201(status):
    fake = fake_jira.FakeJira()
    fake.comment_status = status
    with pytest.raises(JiraError):
        client_for(fake).add_comment("DEV-1", fake_jira.adf("x"))


def test_client_a_network_error_is_a_jira_error_without_details():
    fake = fake_jira.FakeJira()
    fake.comment_error = httpx.ReadTimeout("EXAMPLE timeout")
    fake.transition_error = httpx.ConnectError("EXAMPLE timeout")
    with pytest.raises(JiraError) as first:
        client_for(fake).add_comment("DEV-1", fake_jira.adf("x"))
    with pytest.raises(JiraError) as second:
        client_for(fake).transition_issue("DEV-1", "21")
    for error in (first.value, second.value):
        assert "EXAMPLE" not in str(error) and error.__cause__ is None


def test_client_the_credentials_go_in_the_header_for_the_new_calls():
    fake = fake_jira.FakeJira()  # require_auth: a call without the right header would be a 401 -> JiraError
    client = client_for(fake)
    client.issue_transitions("DEV-1")
    client.transition_issue("DEV-1", "21")
    client.add_comment("DEV-1", fake_jira.adf("x"))
    bad = HttpxJiraClient(fake_jira.BASE_URL, "someone@example.com", "wrong", lambda s: None, transport=fake.transport())
    for call in (lambda: bad.issue_transitions("DEV-1"), lambda: bad.transition_issue("DEV-1", "21"),
                 lambda: bad.add_comment("DEV-1", fake_jira.adf("x"))):
        with pytest.raises(JiraError):
            call()


def test_client_the_search_asks_for_the_status_field_and_keeps_the_others():
    fake = fake_jira.FakeJira()
    client_for(fake).search_issues("10001", 30)
    [body] = [b for m, p, b in fake.calls if p == "/rest/api/3/search/jql"]
    assert "status" in body["fields"]
    for field in ("summary", "description", "reporter", "creator", "created", "project", "assignee", "security"):
        assert field in body["fields"]


# =====================================================================================================================
# K6: source scan of the client
# =====================================================================================================================

def _client_tree() -> ast.Module:
    return ast.parse((APP / "jira_connector" / "client.py").read_text(encoding="utf-8"))


def _functions_with(tree: ast.Module, literal: str) -> set[str]:
    """The names of the functions that have the string constant `literal` somewhere in their body."""
    found = set()
    for function in ast.walk(tree):
        if isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for node in ast.walk(function):
                if isinstance(node, ast.Constant) and node.value == literal:
                    found.add(function.name)
    return found


def test_k6_jira_writes_exist_only_in_the_three_write_methods():
    tree = _client_tree()
    for method in ("PUT", "DELETE", "PATCH"):
        assert _functions_with(tree, method) == set(), method
    # two POSTs that only read (permission check, JQL search) and the three writes
    assert _functions_with(tree, "POST") == {
        "add_comment", "browsable_project_ids", "create_issue", "search_issues", "transition_issue"}
    # a write path (an issue path with a POST) is built only inside the three write methods
    assert _functions_with(tree, "/rest/api/3/issue") >= {"create_issue"}


def test_k6_the_client_has_no_delete_edit_or_assign_call():
    tree = _client_tree()
    source = (APP / "jira_connector" / "client.py").read_text(encoding="utf-8")
    names = [n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    for name in names:
        assert not re.search(r"delete|remove|destroy|\bput\b|patch|update|edit|assign|set_|rename", name, re.I), name
    code_strings = [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    assert not [s for s in code_strings if s in ("DELETE", "PUT", "PATCH", "delete", "put", "patch")]
    assert not re.search(r"\._http\.(delete|put|patch)\(|\.(delete|put|patch)\(", source)
    assert "visibility" not in [s.lower() for s in code_strings]
    request_paths = [s for s in code_strings if s.startswith("/rest/api/")]
    assert not [p for p in request_paths if p.rstrip("/").endswith(("/assignee", "/notify", "/attachments"))]


def test_k6_no_put_and_no_delete_to_jira_anywhere_in_the_app():
    for path in APP.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        assert not re.search(r'"(PUT|DELETE|PATCH)",\s*f?"/rest/api', text), path
    jira_code = "".join(p.read_text(encoding="utf-8") for p in (APP / "jira_connector").rglob("*.py"))
    assert not re.search(r'"(PUT|DELETE|PATCH)"', jira_code)


def test_k6_nothing_in_the_new_code_sets_a_visibility():
    for rel in ("jira_connector/client.py", "actions/jira_update.py"):
        tree = ast.parse((APP / rel).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Dict):
                for key in node.keys:
                    assert not (isinstance(key, ast.Constant) and key.value == "visibility"), rel
            if isinstance(node, ast.keyword):
                assert node.arg != "visibility", rel
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert node.value != "visibility", rel


# =====================================================================================================================
# Sync: the status name
# =====================================================================================================================

def _sync(fake: fake_jira.FakeJira) -> dict[str, str | None]:
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        result = run_jira_sync(
            connection, lambda: NOW, "command", client=client_for(fake),
            allowed=fake_jira.TEST_ALLOWED_JIRA_PROJECTS, blocked=fake_jira.TEST_BLOCKED_JIRA_PROJECTS,
        )
        assert result.result == "ok"
        return dict(connection.execute("SELECT item_key, status FROM jira_items").fetchall())
    finally:
        connection.close()


def test_sync_stores_the_status_name_of_issues_and_null_for_comments_and_missing_ones():
    fake = fake_jira.FakeJira()
    fake.statuses = {
        "DEV-1": "To Do", "DEV-2": "  In Progress  ", "OPS-1": "Done",
        "OPS-2": "x" * 150, "OPS-3": "", "DEV-3": {"id": "3"},
    }
    stored = _sync(fake)
    assert stored["DEV-1"] == "To Do"
    assert stored["DEV-2"] == "In Progress"
    assert stored["OPS-1"] == "Done"
    assert stored["OPS-2"] == "x" * 100
    assert stored["OPS-3"] is None and stored["DEV-3"] is None
    assert all(value is None for key, value in stored.items() if "#c" in key)
    assert any(key.startswith("DEV-1#c") for key in stored)


def test_sync_updates_the_status_on_the_next_run_and_clears_it_when_jira_has_none():
    fake = fake_jira.FakeJira()
    fake.statuses = {"DEV-1": "To Do", "DEV-2": "To Do"}
    assert _sync(fake)["DEV-1"] == "To Do"
    fake.statuses = {"DEV-1": "Done"}
    second = _sync(fake)
    assert second["DEV-1"] == "Done"
    assert second["DEV-2"] is None


def test_sync_status_leaves_the_other_columns_as_before():
    fake = fake_jira.FakeJira()
    plain = _sync(fake)
    assert set(plain.values()) == {None}
    fake.statuses = {"DEV-1": "To Do"}
    rows_before = rows("SELECT item_key, kind, author_id, clean_text, assignee_id FROM jira_items ORDER BY id")
    _sync(fake)
    assert rows("SELECT item_key, kind, author_id, clean_text, assignee_id FROM jira_items ORDER BY id") == rows_before


def test_transform_puts_the_status_only_on_issues():
    from app.jira_connector.transform import issue_item

    fields = {"summary": "x", "created": "2026-10-21T09:00:00+00:00", "reporter": {"accountId": "acc-ali"}}
    plain, _ = issue_item({"key": "DEV-1", "fields": fields}, "10001")
    named, _ = issue_item({"key": "DEV-1", "fields": fields | {"status": {"name": " Done "}}}, "10001")
    empty, _ = issue_item({"key": "DEV-1", "fields": fields | {"status": {"name": "  "}}}, "10001")
    odd, _ = issue_item({"key": "DEV-1", "fields": fields | {"status": "Done"}}, "10001")
    long, _ = issue_item({"key": "DEV-1", "fields": fields | {"status": {"name": "y" * 300}}}, "10001")
    assert "status" not in plain and "status" not in empty and "status" not in odd
    assert named["status"] == "Done"
    assert long["status"] == "y" * 100


# =====================================================================================================================
# Schema 17
# =====================================================================================================================

def test_the_schema_version_is_17_and_a_new_database_has_the_column_last():
    assert SCHEMA_VERSION == 17
    assert rows("PRAGMA user_version") == [(17,)]
    info = rows("PRAGMA table_info(jira_items)")
    assert info[-1][1] == "status" and info[-1][2] == "TEXT" and info[-1][3] == 0 and info[-1][4] is None


def _put_issue(kind: str, status, key: str = "DEV-70") -> None:
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts, status) "
        "VALUES ('10001', ?, ?, 'acc-ali', '2026-10-25T09:00:00+00:00', 'x', '{}', ?)", (key, kind, status))


def test_the_status_column_check(fixture_accounts):
    _put_issue("issue", None, "DEV-71")
    _put_issue("issue", "To Do", "DEV-72")
    _put_issue("issue", "s" * 100, "DEV-73")
    _put_issue("comment", None, "DEV-74#c1")
    assert rows("SELECT status FROM jira_items WHERE item_key = 'DEV-72'") == [("To Do",)]
    for kind, status, key in (
        ("issue", "", "DEV-75"), ("issue", "s" * 101, "DEV-76"), ("comment", "To Do", "DEV-77#c1"),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            _put_issue(kind, status, key)


def _drop_status(connection: sqlite3.Connection) -> None:
    if "status" in [r[1] for r in connection.execute("PRAGMA table_info(jira_items)")]:
        connection.execute("ALTER TABLE jira_items DROP COLUMN status")


OLD_ACTIONS_DDL = """
DROP TABLE actions;
CREATE TABLE actions (
    id            TEXT PRIMARY KEY CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
    created_at    TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('jira_task', 'slack_dm', 'github_pr', 'slack_post')),
    origin        TEXT NOT NULL CHECK (origin IN ('command', 'assistant')),
    requested_by  INTEGER REFERENCES people (id),
    approver_id   INTEGER NOT NULL REFERENCES people (id),
    request_id    TEXT,
    status        TEXT NOT NULL CHECK (status IN (
                      'pending', 'running', 'done', 'failed', 'cancelled', 'dismissed', 'snoozed', 'expired')),
    payload       TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
    decided_at    TEXT,
    result_ref    TEXT CHECK (result_ref IS NULL OR length(result_ref) BETWEEN 1 AND 200),
    result_url    TEXT CHECK (result_url IS NULL OR length(result_url) BETWEEN 1 AND 500),
    error_code    TEXT CHECK (error_code IS NULL OR (length(error_code) BETWEEN 1 AND 40
                                                      AND error_code NOT GLOB '*[^A-Z0-9_]*'))
) STRICT;
CREATE INDEX actions_approver_status ON actions (approver_id, status);
"""


def _old_database(version: int) -> None:
    """The temporary database (accounts, Jira data) set back to what schema `version` (15 or 16) left: no
    jira_items.status, the actions table with the four kinds it had, one pending jira_task action, user_version."""
    connection = sqlite3.connect(settings.DATABASE_PATH, isolation_level=None)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        _drop_status(connection)
        if version == 15 and "caution_count" in [r[1] for r in connection.execute("PRAGMA table_info(audit_events)")]:
            connection.execute("ALTER TABLE audit_events DROP COLUMN caution_count")
        connection.executescript(OLD_ACTIONS_DDL)
        connection.execute(
            "INSERT INTO actions (id, created_at, expires_at, kind, origin, requested_by, approver_id, status, payload) "
            "VALUES (?, '2026-12-01T10:00:00+00:00', '2099-12-01T10:30:00+00:00', 'jira_task', 'command', 1, 1, "
            "'pending', '{\"title\": \"old row\"}')", ("a" * 32,))
        connection.execute(f"PRAGMA user_version = {version}")
    finally:
        connection.close()


def _jira_items_snapshot(connection) -> list[tuple]:
    return connection.execute(
        "SELECT project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts FROM jira_items "
        "ORDER BY id").fetchall()


@pytest.mark.parametrize("version", [16, 15])
def test_an_old_database_is_moved_in_place_and_keeps_every_row(fixture_accounts, version):
    assert SCHEMA_VERSION == 17
    fresh = [tuple(r) for r in rows("PRAGMA table_info(jira_items)")]
    before = sqlite3.connect(settings.DATABASE_PATH)
    try:
        items_before = _jira_items_snapshot(before)
    finally:
        before.close()
    assert len(items_before) == 20
    _old_database(version)
    old = sqlite3.connect(settings.DATABASE_PATH)
    try:
        assert "status" not in [r[1] for r in old.execute("PRAGMA table_info(jira_items)")]
        assert old.execute("PRAGMA user_version").fetchone()[0] == version
    finally:
        old.close()
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 17
        assert _jira_items_snapshot(connection) == items_before
        assert connection.execute("SELECT count(*) FROM jira_items WHERE status IS NOT NULL").fetchone() == (0,)
        assert [tuple(r) for r in connection.execute("PRAGMA table_info(jira_items)")] == fresh
        assert connection.execute("SELECT id, kind, status FROM actions").fetchall() == [("a" * 32, "jira_task", "pending")]
        if version == 15:
            assert "caution_count" in [r[1] for r in connection.execute("PRAGMA table_info(audit_events)")]
        create_tables(connection)  # a second run changes nothing
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 17
    finally:
        connection.close()


def test_the_migration_text_is_the_alter_table_of_the_status_column():
    assert 16 in schema.MIGRATIONS
    text = " ".join(schema.MIGRATIONS[16].split())
    assert text.upper().startswith("ALTER TABLE JIRA_ITEMS ADD COLUMN STATUS TEXT")
    assert "length(status) BETWEEN 1 AND 100" in text and "kind = 'issue'" in text


def test_a_moved_database_stores_the_two_new_action_kinds_and_still_refuses_others(fixture_accounts):
    _old_database(16)
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        for kind in ("jira_transition", "jira_comment", "jira_task", "slack_post"):
            row = store.create_action(connection, kind, "command", 1, {"issue_key": "DEV-1"}, 30, requested_by=1)
            assert row.kind == kind
        with pytest.raises((ValueError, sqlite3.IntegrityError)):
            store.create_action(connection, "jira_delete", "command", 1, {}, 30, requested_by=1)
        with pytest.raises(sqlite3.IntegrityError), connection:
            connection.execute(
                "INSERT INTO actions (id, created_at, expires_at, kind, origin, approver_id, status, payload) "
                "VALUES (?, 'a', 'b', 'jira_delete', 'command', 1, 'pending', '{}')", ("b" * 32,))
    finally:
        connection.close()


def test_a_moved_database_runs_the_whole_flow(client_as, jira):
    _old_database(16)
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
    finally:
        connection.close()
    client = client_as("ali")
    assert approve(client, propose(client, "move DEV-1 to In Progress")["id"]).status_code == 200
    assert status_of("DEV-1") == "In Progress"
    assert approve(client, propose(client, "comment on DEV-1: after the move")["id"]).status_code == 200


# =====================================================================================================================
# The documents
# =====================================================================================================================

def test_the_documents_describe_the_new_column_commands_codes_and_endpoint():
    model = (ROOT / "docs" / "data-model.md").read_text(encoding="utf-8")
    contract = (ROOT / "docs" / "api-contract.md").read_text(encoding="utf-8")
    assert "**17**" in model and "jira_items.status" in model
    assert re.search(r"^## 9p\. Jira status and comment", contract, re.M)
    for word in ("jira_transition", "jira_comment", "UNKNOWN_TRANSITION", "ISSUE_NOT_FOUND",
                 "/api/jira/issues/{key}/transitions", "Change this Jira task?", "Add this comment in Jira?"):
        assert word in contract, word
