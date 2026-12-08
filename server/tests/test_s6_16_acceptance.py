"""S6-16 acceptance tests: the approved Jira task and the assignee (API contract v7 B, C5, C8).

Never a real Jira: the executor's client goes to tests/fake_jira.FakeJira. The test data is the one of S6-15
(ayse asks; ali is the assignee; DEV 10001 allowed, HR 10003 blocked).
"""
import json
import logging
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from app import settings
from app.actions import registry
from app.actions.jira_task import JiraTaskExecutor
from app.database.schema import connect, create_tables
from app.jira_connector import seed as jira_seed
from app.jira_connector.client import HttpxJiraClient
from app.jira_connector.sync import run_jira_sync
from tests import fake_jira

TASK = "add a task for +ali in @DEV: Fix refund limit check"
NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
APP = Path(__file__).resolve().parents[1] / "app"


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
    """The real jira_task executor on the fake Jira; JIRA_BASE_URL is the fake site."""
    monkeypatch.setattr(settings, "JIRA_BASE_URL", fake_jira.BASE_URL)
    fake = fake_jira.FakeJira()
    registry.register(JiraTaskExecutor(client_factory=lambda: client_for(fake)))
    return fake


def propose(client, question: str = TASK) -> dict:
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200 and r.json()["status"] == "action_proposed", r.text
    return r.json()["action"]


def approve(client, action_id: str):
    return client.post(f"/api/actions/{action_id}/approve")


def writes(fake: fake_jira.FakeJira) -> list[tuple[str, str]]:
    return [(method, path) for method, path, _ in fake.calls if method != "GET"]


def paragraphs(document: dict) -> list[str]:
    return ["".join(part["text"] for part in p.get("content", [])) for p in document["content"]]


# --- K1 ---------------------------------------------------------------------------------------------------------

def test_k1_approve_creates_one_issue_with_the_right_fields(client_as, jira):
    client = client_as("ayse")
    action = propose(client)
    r = approve(client, action["id"])
    assert r.status_code == 200, r.text
    done = r.json()["action"]
    assert done["status"] == "done"
    assert done["result"] == {"ref": "DEV-15", "url": f"{fake_jira.BASE_URL}/browse/DEV-15"}
    assert len(jira.created) == 1
    fields = jira.created[0]
    assert fields["project"] == {"id": "10001"}
    assert fields["issuetype"] == {"id": "10010"}
    assert fields["summary"] == "Fix refund limit check"
    assert fields["assignee"] == {"accountId": "acc-ali"}
    assert paragraphs(fields["description"])[-1] == "Created by ayse via Agent Stack"
    assert rows("SELECT status, payload, result_ref, result_url FROM actions") == [
        ("done", "{}", "DEV-15", f"{fake_jira.BASE_URL}/browse/DEV-15"),
    ]


def test_k1_the_issue_type_comes_from_the_setting(client_as, jira, monkeypatch):
    monkeypatch.setattr(settings, "JIRA_TASK_ISSUE_TYPE", "bug")
    client = client_as("ayse")
    assert approve(client, propose(client)["id"]).status_code == 200
    assert jira.created[0]["issuetype"] == {"id": "10011"}


# --- K2 / K3: recheck, Jira is not called -------------------------------------------------------------------------

def test_k2_assignee_lost_access_before_approval(client_as, jira):
    client = client_as("ayse")
    action = propose(client)
    execute("DELETE FROM jira_project_access WHERE account_id = 'acc-ali'")
    r = approve(client, action["id"])
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "ACTION_STALE" and r.json()["error"]["reason"] == "ASSIGNEE_NO_ACCESS"
    assert jira.calls == []


def test_k3_project_blocked_before_approval(client_as, jira, monkeypatch):
    client = client_as("ayse")
    action = propose(client)
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10003", "10001"])
    r = approve(client, action["id"])
    assert r.status_code == 409 and r.json()["error"]["reason"] == "PROJECT_NOT_ALLOWED"
    assert jira.calls == []


# --- K4: Jira errors -------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("setup", [
    lambda fake: setattr(fake, "create_status", 400),
    lambda fake: setattr(fake, "create_status", 500),
    lambda fake: setattr(fake, "create_status", 403),
    lambda fake: setattr(fake, "create_error", httpx.ReadTimeout("EXAMPLE timeout")),
    lambda fake: fake.errors.update({"/rest/api/3/issuetype": 500}),
])
def test_k4_a_jira_error_is_502_failed_and_leaks_nothing(client_as, jira, caplog, setup):
    setup(jira)
    client = client_as("ayse")
    action = propose(client)
    with caplog.at_level(logging.DEBUG):
        r = approve(client, action["id"])
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "TARGET_ERROR"
    assert rows("SELECT status, error_code, payload FROM actions") == [("failed", "TARGET_ERROR", "{}")]
    seen = r.text + caplog.text + json.dumps(rows("SELECT * FROM audit_events"))
    for secret in (fake_jira.API_TOKEN, fake_jira.EMAIL, "EXAMPLE create error", "EXAMPLE error", "EXAMPLE timeout"):
        assert secret not in seen


def test_k4_jira_not_configured_is_a_target_error(client_as, monkeypatch):
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    client = client_as("ayse")
    r = approve(client, propose(client)["id"])
    assert r.status_code == 502
    assert rows("SELECT status FROM actions") == [("failed",)]


# --- K5 ----------------------------------------------------------------------------------------------------------

def test_k5_a_missing_issue_type_fails_with_issue_type_missing(client_as, jira):
    jira.issue_types = [{"id": "10011", "name": "Bug"}]
    client = client_as("ayse")
    action = propose(client)
    r = approve(client, action["id"])
    assert r.status_code == 502
    assert rows("SELECT status, error_code FROM actions") == [("failed", "ISSUE_TYPE_MISSING")]
    assert jira.created == []
    listed = client.get("/api/actions?status=all").json()["actions"]
    assert listed[0]["error_code"] == "ISSUE_TYPE_MISSING"


# --- K6: sync writes assignee_id --------------------------------------------------------------------------------------

def test_k6_sync_writes_the_assignee(monkeypatch):
    fake = fake_jira.FakeJira()
    fake.assignees = {"DEV-1": "acc-ali", "DEV-2": "acc-not-in-jira-users", "OPS-1": "acc-ayse"}
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        result = run_jira_sync(
            connection, lambda: NOW, "command", client=client_for(fake),
            allowed=fake_jira.TEST_ALLOWED_JIRA_PROJECTS, blocked=fake_jira.TEST_BLOCKED_JIRA_PROJECTS,
        )
        assert result.result == "ok"
        assignees = dict(connection.execute("SELECT item_key, assignee_id FROM jira_items").fetchall())
    finally:
        connection.close()
    assert assignees["DEV-1"] == "acc-ali"
    assert assignees["OPS-1"] == "acc-ayse"
    assert assignees["DEV-2"] is None  # not in jira_users
    assert assignees["DEV-3"] is None  # unassigned
    assert all(value is None for key, value in assignees.items() if "#c" in key)


def test_k6_a_new_assignee_is_written_on_the_next_sync():
    fake = fake_jira.FakeJira()
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        args = dict(allowed=fake_jira.TEST_ALLOWED_JIRA_PROJECTS, blocked=fake_jira.TEST_BLOCKED_JIRA_PROJECTS)
        run_jira_sync(connection, lambda: NOW, "command", client=client_for(fake), **args)
        fake.assignees = {"DEV-3": "acc-ali"}
        run_jira_sync(connection, lambda: NOW, "command", client=client_for(fake), **args)
        assert connection.execute("SELECT assignee_id FROM jira_items WHERE item_key = 'DEV-3'").fetchone() == (
            "acc-ali",)
    finally:
        connection.close()


def test_k6_the_schema_refuses_an_assignee_on_a_comment(fixture_accounts):
    with pytest.raises(sqlite3.IntegrityError):
        execute("UPDATE jira_items SET assignee_id = 'acc-ali' WHERE kind = 'comment'")


# --- K7: create_issue is the only write --------------------------------------------------------------------------------

def test_k7_only_one_post_to_create_issue(client_as, jira):
    client = client_as("ayse")
    approve(client, propose(client)["id"])
    assert writes(jira) == [("POST", "/rest/api/3/issue")]
    assert [m for m, _, _ in jira.calls] == ["GET", "POST"]


def test_k7_no_other_jira_write_in_the_app_code():
    """Source scan of app/: the only POST to an issue path is create_issue; no PUT, DELETE or PATCH to Jira at all."""
    found = []
    for path in APP.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r'"(POST|PUT|DELETE|PATCH)",\s*f?"(/rest/api/[^"]*)"', text):
            found.append((path.relative_to(APP).as_posix(), match.group(1), match.group(2)))
    assert sorted(found) == [
        ("jira_connector/client.py", "POST", "/rest/api/3/issue"),
        ("jira_connector/client.py", "POST", "/rest/api/3/permissions/check"),
        ("jira_connector/client.py", "POST", "/rest/api/3/search/jql"),
    ]
    client = (APP / "jira_connector" / "client.py").read_text(encoding="utf-8")
    create = client[client.index("def create_issue"):]
    assert '"/rest/api/3/issue"' in create[:create.index("def close")]


# --- K9: seed ------------------------------------------------------------------------------------------------------------

def _seed_with(items_update) -> dict:
    data = jira_seed.read_seed(jira_seed.SEED_PATH)
    data = json.loads(json.dumps(data))
    items_update(data["jira_items"])
    return data


def _load(data) -> sqlite3.Connection:
    connection = connect(settings.DATABASE_PATH)
    create_tables(connection)
    jira_seed.load_seed(connection, data, settings.ALLOWED_JIRA_PROJECTS, lambda: NOW,
                        blocked_projects=settings.BLOCKED_JIRA_PROJECTS)
    return connection


def test_k9_an_assigned_issue_loads_and_is_exported(tmp_path):
    def assign(items):
        issue = next(i for i in items if i["kind"] == "issue")
        issue["assignee_id"] = items[0]["author_id"]

    data = _seed_with(assign)
    jira_seed._validate(data)
    connection = _load(data)
    try:
        assigned = connection.execute("SELECT item_key, assignee_id FROM jira_items WHERE assignee_id IS NOT NULL").fetchall()
        exported = jira_seed.export_seed(connection)
    finally:
        connection.close()
    assert len(assigned) == 1
    out = [i for i in exported["jira_items"] if "assignee_id" in i]
    assert [(i["item_key"], i["assignee_id"]) for i in out] == assigned
    jira_seed._validate(exported)


def test_k9_an_assignee_on_a_comment_is_a_seed_error():
    def bad(items):
        comment = next(i for i in items if i["kind"] == "comment")
        comment["assignee_id"] = comment["author_id"]

    with pytest.raises(jira_seed.SeedError):
        jira_seed._validate(_seed_with(bad))


def test_k9_the_old_file_loads_unchanged_and_exports_without_the_field():
    data = jira_seed.read_seed(jira_seed.SEED_PATH)
    assert all("assignee_id" not in i for i in data["jira_items"])
    connection = _load(data)
    try:
        assert connection.execute("SELECT count(*) FROM jira_items WHERE assignee_id IS NOT NULL").fetchone() == (0,)
        exported = jira_seed.export_seed(connection)
    finally:
        connection.close()
    assert all("assignee_id" not in i for i in exported["jira_items"])


def test_k6_transform_adds_the_assignee_only_when_assigned():
    from app.jira_connector.transform import issue_item
    fields = {"summary": "x", "created": "2026-10-21T09:00:00+00:00", "reporter": {"accountId": "acc-ali"}}
    unassigned, _ = issue_item({"key": "DEV-1", "fields": fields}, "10001")
    assigned, _ = issue_item({"key": "DEV-1", "fields": fields | {"assignee": {"accountId": "acc-ayse"}}}, "10001")
    assert "assignee_id" not in unassigned  # K8: the S5-08 row is unchanged
    assert assigned["assignee_id"] == "acc-ayse"
