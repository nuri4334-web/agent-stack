"""S5-09 acceptance tests: Jira access, item selection and the project list (question time).

Uses the S5-01 Jira test data (tests/fake_jira.py): DEV 10001 allowed, OPS 10002 allowed, HR 10003 blocked,
OLD 10004 excluded; ali -> acc-ali (DEV), ayse -> acc-ayse (DEV, OPS, HR); admin has no Jira account.
"""
import sqlite3

import pytest

from app import settings
from app.data_selection.jira import jira_people_names, jira_targets_in_question
from tests import fake_jira

ASK = "/api/ask"
NO_ACCESS_ANSWER = "There is no channel, project or repository you can ask about with this name."
NO_MESSAGES_ANSWER = "No messages were found for this question."
ZERO_SECURITY = {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}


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
    r = client.post(ASK, json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def last_event(request_id: str) -> tuple:
    return rows(
        "SELECT step, decision, reason_code FROM audit_events WHERE request_id = ? ORDER BY id", (request_id,)
    )[-1]


def without_id(body: dict) -> dict:
    return {k: v for k, v in body.items() if k != "request_id"}


def assert_no_access(body: dict) -> None:
    assert body["status"] == "no_access", body
    assert body["answer"] == NO_ACCESS_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY


# --- K1 ------------------------------------------------------------------------------------------------------------

def test_k1_ali_asks_dev_and_gets_only_dev_items(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert body["status"] == "ok"
    assert body["sources"]
    assert {s["source"] for s in body["sources"]} == {"jira"}
    assert {s["channel"] for s in body["sources"]} == {"DEV"}
    assert all(s["id"].startswith("jira:10001:DEV-") for s in body["sources"])
    keys = {i["item_key"] for i in fake_jira.ITEMS if i["project_id"] == "10001"}
    assert {s["id"].split(":", 2)[2] for s in body["sources"]} <= keys
    assert len(sent_to_ai) == 1


# --- K2 / K3 -------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question, reason", [
    ("@OPS'u özetle", "NOT_PROJECT_MEMBER"),
    ("@HR'ı özetle", "PROJECT_NOT_ALLOWED"),
    ("@OLD'u özetle", "PROJECT_NOT_ALLOWED"),
    ("@XYZ'yi özetle", "PROJECT_NOT_ALLOWED"),
])
def test_k2_refused_projects_get_the_same_body_and_no_ai(client_as, sent_to_ai, question, reason):
    body = ask(client_as("ali"), question)
    assert_no_access(body)
    assert sent_to_ai == []
    assert last_event(body["request_id"]) == ("authorization", "stopped", reason)


def test_k2_every_refusal_body_is_identical(client_as, sent_to_ai):
    client = client_as("ali")
    bodies = [without_id(ask(client, q)) for q in ("@OPS özet", "@HR özet", "@OLD özet", "@XYZ özet")]
    assert all(b == bodies[0] for b in bodies)


def test_k3_admin_without_jira_gets_no_jira_account(client_as, sent_to_ai):
    body = ask(client_as("admin"), "@DEV'i özetle")
    assert_no_access(body)
    assert sent_to_ai == []
    assert last_event(body["request_id"]) == ("authorization", "stopped", "NO_JIRA_ACCOUNT")


# --- K4: the blocked list is read at question time ------------------------------------------------------------------

def test_k4_ayse_hr_is_refused(client_as, sent_to_ai):
    body = ask(client_as("ayse"), "@HR'ı özetle")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "PROJECT_NOT_ALLOWED"


def test_k4_blocking_in_settings_wins_without_a_database_change(client_as, sent_to_ai, monkeypatch):
    client = client_as("ayse")
    assert ask(client, "@OPS'u özetle")["status"] == "ok"
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003", "10002"])
    assert rows("SELECT status FROM jira_projects WHERE jira_id = '10002'") == [("allowed",)]
    body = ask(client, "@OPS'u özetle")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "PROJECT_NOT_ALLOWED"
    assert [p["key"] for p in client.get("/api/jira/projects").json()["projects"]] == ["DEV"]


def test_k4_removed_from_allowed_in_settings_is_refused(client_as, sent_to_ai, monkeypatch):
    monkeypatch.setattr(settings, "ALLOWED_JIRA_PROJECTS", ["10002"])
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "PROJECT_NOT_ALLOWED"


def test_k4_an_invalid_blocked_list_refuses_every_project(client_as, sent_to_ai, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["HR"])
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert_no_access(body)
    assert sent_to_ai == []


def test_k4_lower_case_hr_is_not_a_jira_target(client_as, sent_to_ai):
    assert jira_targets_in_question("@hr'ı özetle") == []
    body = ask(client_as("ayse"), "@hr'ı özetle")
    assert body["status"] == "needs_target"
    assert sent_to_ai == []


# --- K5 / K6: mixed questions ----------------------------------------------------------------------------------------

def test_k5_ayse_dev_channel_and_dev_project_together(client_as, sent_to_ai):
    body = ask(client_as("ayse"), "#dev ve @DEV'de bu hafta ne oldu?")
    assert body["status"] == "ok"
    assert {s["source"] for s in body["sources"]} == {"slack", "jira"}
    assert {s["channel"] for s in body["sources"]} == {"dev", "DEV"}
    assert len(body["sources"]) <= 50


def test_k6_ali_dev_channel_and_ops_project_is_refused_entirely(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#dev ve @OPS'ta ne oldu?")
    assert_no_access(body)
    assert sent_to_ai == []
    assert last_event(body["request_id"])[2] == "NOT_PROJECT_MEMBER"


# --- K7 ------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question", [
    "ali@firma.com adresine yaz", "@Ali ne dedi", "<@U0CA5HH3M1V> ne dedi", "a@DEV.com", "@dev",
    "@DEVELOPMENT1X uzun",
])
def test_k7_no_jira_target(question):
    assert jira_targets_in_question(question) == []


def test_k7_targets_first_seen_order_no_repeats():
    assert jira_targets_in_question("@OPS ve @DEV, yine @OPS (@DEV2)") == ["OPS", "DEV", "DEV2"]


def test_k7_email_question_is_not_a_jira_refusal(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#dev ali@firma.com adresine yaz")
    assert body["status"] == "ok"
    assert {s["source"] for s in body["sources"]} == {"slack"}


# --- K8: the project list ------------------------------------------------------------------------------------------

@pytest.mark.parametrize("who, keys", [("ali", ["DEV"]), ("ayse", ["DEV", "OPS"]), ("admin", [])])
def test_k8_project_list(client_as, who, keys):
    r = client_as(who).get("/api/jira/projects")
    assert r.status_code == 200
    projects = r.json()["projects"]
    assert [p["key"] for p in projects] == keys
    names = dict((k, n) for _, k, n, _ in fake_jira.PROJECTS)
    assert all(p == {"key": p["key"], "name": names[p["key"]]} for p in projects)


def test_k8_project_list_needs_a_session(anonymous_client):
    r = anonymous_client().get("/api/jira/projects")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("who", ["ali", "ayse"])
def test_k8_every_listed_project_really_passes_at_question_time(client_as, sent_to_ai, who):
    client = client_as(who)
    for project in client.get("/api/jira/projects").json()["projects"]:
        body = ask(client, f"@{project['key']} özetle")
        assert body["status"] == "ok", project


def test_k8_an_inactive_jira_user_lists_nothing(client_as):
    execute("UPDATE jira_users SET is_active = 0 WHERE account_id = 'acc-ali'")
    assert client_as("ali").get("/api/jira/projects").json() == {"projects": []}


# --- K9: the hidden instruction detector -------------------------------------------------------------------------

def test_k9_a_hidden_instruction_in_jira_is_removed(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert body["security"]["suspicious"] == 1
    assert len(body["removed_messages"]) == 1
    assert body["removed_messages"][0]["source"] == "jira"
    assert body["removed_messages"][0]["channel"] == "DEV"
    assert fake_jira.HIDDEN_INSTRUCTION not in sent_to_ai[0]
    stored = rows(
        "SELECT source, channel_name, author_name FROM suspicious_messages WHERE request_id = ?", (body["request_id"],)
    )
    assert stored == [("jira", "DEV", "Ayşe Demir")]


# --- K10: names ----------------------------------------------------------------------------------------------------

def test_k10_jira_names_go_to_the_ai_as_placeholders_and_come_back(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    sent = sent_to_ai[0]
    for _, name in fake_jira.USERS:
        assert name not in sent
    assert "PERSON_" in sent
    authors = {s["author"] for s in body["sources"]}
    assert "Mert Çelik" in authors and all("PERSON_" not in a for a in authors)


def test_k10_jira_people_names():
    connection = sqlite3.connect(":memory:")
    connection.execute("CREATE TABLE jira_users (display_name TEXT)")
    connection.executemany("INSERT INTO jira_users VALUES (?)", [(" Ali Kaya ",), ("",), ("Ali Kaya",), ("Zed",)])
    assert jira_people_names(connection) == ("Ali Kaya", "Zed")


# --- K11: no Jira data ---------------------------------------------------------------------------------------------

def test_k11_no_jira_data_is_like_no_slack_data(client_as, sent_to_ai):
    client = client_as("ali")
    for table in ("jira_items", "jira_project_access", "jira_projects"):
        execute(f"DELETE FROM {table}")
    body = ask(client, "@DEV'i özetle")
    assert body["status"] == "ok"
    assert body["answer"] == NO_MESSAGES_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY
    assert sent_to_ai == []
    assert last_event(body["request_id"]) == ("data_selection", "stopped", "NO_JIRA_DATA")


# --- K12: secrets masked at sync count -----------------------------------------------------------------------------

def test_k12_masked_count_includes_the_jira_sync_secret(client_as, sent_to_ai):
    client = client_as("ali")
    with_secret = ask(client, "@DEV'i özetle")["security"]["masked"]
    execute("UPDATE jira_items SET secret_counts = '{}' WHERE project_id = '10001'")
    without_secret = ask(client, "@DEV'i özetle")["security"]["masked"]
    assert with_secret == without_secret + 1


# --- K13: Jira only, no Slack account ------------------------------------------------------------------------------

def test_k13_a_person_without_slack_but_with_jira_gets_an_answer(client_as, sent_to_ai):
    client = client_as("ali")
    execute(
        "DELETE FROM linked_accounts WHERE source = 'slack' AND person_id = (SELECT id FROM people WHERE username = 'ali')"
    )
    assert client.get("/api/auth/me").json()["slack_linked"] is False
    body = ask(client, "@DEV'i özetle")
    assert body["status"] == "ok" and body["sources"]
    assert {s["source"] for s in body["sources"]} == {"jira"}
