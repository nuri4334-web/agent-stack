"""S5-08: Jira sync against the fake Jira (tests/fake_jira.py). Never a real Jira, never a real database.

K1 items and comments are written; a second run changes no row count (a changed text is updated, not added).
K2 no request carries the id of the blocked project; an id on both lists is blocked.
K3 an excluded project loses its earlier items and access rows.
K4 a blocked list value that is not digits -> exit 2, database unchanged; a key on the allow list opens nothing.
K7 a changed permissions/check answer adds and removes access rows.
K8 JIRA_BASE_URL empty -> no request, nothing written, exit 0.
K9 429 -> waits and retries; after 3 attempts the project ends in error and nothing of it is written.
K10 no token, e-mail or error body in any log line or command output.
"""
import json
import logging
from datetime import datetime, timezone

import pytest

from app import settings
from app.database.schema import connect, create_tables
from app.jira_connector import sync as jira_sync
from app.jira_connector.client import HttpxJiraClient, JiraError
from app.jira_connector.sync import run_jira_sync
from tests import fake_jira

NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
ALLOWED = list(fake_jira.TEST_ALLOWED_JIRA_PROJECTS)  # DEV 10001, OPS 10002
BLOCKED = list(fake_jira.TEST_BLOCKED_JIRA_PROJECTS)  # HR 10003
JIRA_TABLES = ("jira_projects", "jira_users", "jira_project_access", "jira_items", "sync_runs")


def _now():
    return NOW


@pytest.fixture
def db():
    connection = connect(settings.DATABASE_PATH)
    create_tables(connection)
    yield connection
    connection.close()


def make_client(fake, waits=None):
    return HttpxJiraClient(
        fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN,
        waits.append if waits is not None else (lambda seconds: None),
        transport=fake.transport(),
    )


def sync(db, fake, *, allowed=ALLOWED, blocked=BLOCKED, waits=None, **options):
    return run_jira_sync(db, _now, "command", client=make_client(fake, waits), allowed=allowed, blocked=blocked,
                         **options)


def rows(db, sql, params=()):
    return db.execute(sql, params).fetchall()


def snapshot(db):
    return {table: rows(db, f"SELECT * FROM {table} ORDER BY 1, 2") for table in JIRA_TABLES}


def command(argv=(), *, fake=None, base_url=fake_jira.BASE_URL, allowed=ALLOWED, blocked=BLOCKED):
    lines = []
    made = []

    def factory(url, email, token):
        made.append(url)
        return make_client(fake or fake_jira.FakeJira())

    code = jira_sync.run_command(
        list(argv), base_url=base_url, email=fake_jira.EMAIL, token=fake_jira.API_TOKEN,
        client_factory=factory, database_path=settings.DATABASE_PATH, allowed_projects=allowed,
        blocked_projects=blocked, now=_now, write=lines.append,
    )
    return code, lines, made


# --- K1 ---------------------------------------------------------------------------------------------------------

def test_k1_issues_and_comments_of_allowed_projects_are_written(db):
    result = sync(db, fake_jira.FakeJira())
    assert result.result == "ok"
    assert rows(db, "SELECT project_id, kind, count(*) FROM jira_items GROUP BY 1, 2 ORDER BY 1, 2") == [
        ("10001", "comment", 2), ("10001", "issue", 3), ("10002", "comment", 2), ("10002", "issue", 3),
    ]
    keys = {r[0] for r in rows(db, "SELECT item_key FROM jira_items WHERE project_id = '10001'")}
    assert {"DEV-1", "DEV-2", "DEV-3", "DEV-1#c100011", "DEV-2#c100012"} == keys
    issue = rows(db, "SELECT clean_text, author_id, sent_at FROM jira_items WHERE item_key = 'DEV-1'")[0]
    assert issue == ("DEV issue 1 summary\nDEV issue 1 description", "acc-ali", "2026-10-21T09:00:00+00:00")


def test_k1_running_again_changes_no_row_count(db):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    first = snapshot(db)
    second_result = sync(db, fake)
    second = snapshot(db)
    for table in ("jira_projects", "jira_users", "jira_project_access", "jira_items"):
        assert len(second[table]) == len(first[table]), table
    assert sum(p.new_items + p.updated_items for p in second_result.projects) == 0


def test_k1_a_changed_text_is_updated_not_added(db, monkeypatch):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    changed = [
        dict(i, clean_text="DEV issue 1 summary\nThe description was edited") if i["item_key"] == "DEV-1" else i
        for i in fake_jira.ITEMS
    ]
    monkeypatch.setattr(fake_jira, "ITEMS", changed)
    result = sync(db, fake)
    dev = next(p for p in result.projects if p.key == "DEV")
    assert (dev.new_items, dev.updated_items) == (0, 1)
    assert rows(db, "SELECT count(*) FROM jira_items")[0][0] == 10
    assert rows(db, "SELECT clean_text FROM jira_items WHERE item_key = 'DEV-1'")[0][0].endswith("was edited")


def test_k1_every_run_is_one_sync_runs_row(db):
    sync(db, fake_jira.FakeJira())
    assert rows(db, "SELECT source, trigger, result, error_kind, ok_count, failed_count FROM sync_runs") == [
        ("jira", "command", "ok", None, 2, 0),
    ]


def test_k1_command_prints_the_slack_style_summary(db):
    code, lines, _ = command()
    assert code == 0
    assert lines[-1] == "Loaded: 4 projects (allowed 2, blocked 1), 3 users, 3 access rows, 10 items."


# --- K2 ---------------------------------------------------------------------------------------------------------

def test_k2_no_request_ever_carries_the_blocked_project(db):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    for method, path, payload in fake.calls:
        text = path + json.dumps(payload)
        assert "10003" not in text, f"a request mentions the blocked project: {method} {path}"
        assert "HR-" not in text
    assert rows(db, "SELECT status FROM jira_projects WHERE jira_id = '10003'") == [("blocked",)]
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10003'")[0][0] == 0
    assert rows(db, "SELECT count(*) FROM jira_project_access WHERE project_id = '10003'")[0][0] == 0


def test_k2_an_id_on_both_lists_is_blocked(db):
    fake = fake_jira.FakeJira()
    sync(db, fake, allowed=["10001", "10003"], blocked=["10003"])
    assert rows(db, "SELECT status FROM jira_projects WHERE jira_id = '10003'") == [("blocked",)]
    assert all("10003" not in path + json.dumps(payload) for _, path, payload in fake.calls)


def test_k2_permission_check_sends_only_allowed_ids(db):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    checks = [payload for _, path, payload in fake.calls if path == "/rest/api/3/permissions/check"]
    assert checks, "the access check ran"
    for payload in checks:
        assert payload["projectPermissions"][0]["projects"] == [10001, 10002]


# --- K3 ---------------------------------------------------------------------------------------------------------

def test_k3_an_excluded_project_loses_its_items_and_access(db):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10002'")[0][0] == 5
    result = sync(db, fake, allowed=["10001"])
    assert rows(db, "SELECT status FROM jira_projects WHERE jira_id = '10002'") == [("excluded",)]
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10002'")[0][0] == 0
    assert rows(db, "SELECT count(*) FROM jira_project_access WHERE project_id = '10002'")[0][0] == 0
    ops = next(p for p in result.projects if p.key == "OPS")
    assert (ops.status, ops.deleted_items) == ("excluded", 5)
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10001'")[0][0] == 5


def test_k3_from_scratch_deletes_first(db, monkeypatch):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    monkeypatch.setattr(fake_jira, "ITEMS", [i for i in fake_jira.ITEMS if i["item_key"] != "DEV-3"])
    sync(db, fake, from_scratch=True)
    assert rows(db, "SELECT count(*) FROM jira_items WHERE item_key = 'DEV-3'")[0][0] == 0


# --- K4 ---------------------------------------------------------------------------------------------------------

def test_k4_a_blocked_value_that_is_not_digits_stops_with_exit_2(db):
    sync(db, fake_jira.FakeJira())
    before = snapshot(db)
    fake = fake_jira.FakeJira()
    code, lines, made = command(fake=fake, blocked=["HR"])
    assert code == 2
    assert any("BLOCKED_JIRA_PROJECTS" in line and "HR" in line for line in lines)
    assert made == [] and fake.calls == []
    assert snapshot(db) == before


def test_k4_run_jira_sync_also_refuses_it_without_writing(db):
    result = run_jira_sync(db, _now, "auto", client=make_client(fake_jira.FakeJira()), allowed=ALLOWED,
                           blocked=["10003", "HR"])
    assert (result.result, result.error_kind) == ("error", "InvalidSettings")
    assert rows(db, "SELECT count(*) FROM sync_runs")[0][0] == 0


def test_k4_a_key_on_the_allow_list_opens_no_project_and_warns(db):
    code, lines, _ = command(allowed=["DEV"])
    assert code == 0
    assert any(line.startswith("WARNING") and "DEV" in line for line in lines)
    assert rows(db, "SELECT count(*) FROM jira_projects WHERE status = 'allowed'")[0][0] == 0
    assert rows(db, "SELECT count(*) FROM jira_items")[0][0] == 0


# --- K7 ---------------------------------------------------------------------------------------------------------

def test_k7_access_rows_follow_the_permission_check(db, monkeypatch):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    assert ("10001", "acc-ali") in rows(db, "SELECT project_id, account_id FROM jira_project_access")
    monkeypatch.setattr(fake_jira, "ACCESS", {"acc-ali": [], "acc-ayse": ["10001", "10002"], "acc-mert": ["10002"]})
    sync(db, fake)
    assert rows(db, "SELECT project_id, account_id FROM jira_project_access ORDER BY 1, 2") == [
        ("10001", "acc-ayse"), ("10002", "acc-ayse"), ("10002", "acc-mert"),
    ]


def test_k7_a_person_who_left_keeps_items_but_browses_nothing(db, monkeypatch):
    fake = fake_jira.FakeJira()
    sync(db, fake)
    monkeypatch.setattr(fake_jira, "USERS", [u for u in fake_jira.USERS if u[0] != "acc-ali"])
    sync(db, fake)
    assert rows(db, "SELECT is_active FROM jira_users WHERE account_id = 'acc-ali'") == [(0,)]
    assert rows(db, "SELECT count(*) FROM jira_project_access WHERE account_id = 'acc-ali'")[0][0] == 0
    assert rows(db, "SELECT count(*) FROM jira_items WHERE author_id = 'acc-ali'")[0][0] > 0


# --- K8 ---------------------------------------------------------------------------------------------------------

def test_k8_not_configured_means_no_request_and_no_write(db):
    before = snapshot(db)
    code, lines, made = command(base_url="")
    assert code == 0
    assert lines == ["Jira is not configured (JIRA_BASE_URL is empty in .env). Nothing was synced."]
    assert made == []
    assert snapshot(db) == before


def test_k8_run_jira_sync_without_settings_is_skipped(db, monkeypatch):
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")
    result = run_jira_sync(db, _now, "auto")
    assert (result.result, result.run_id) == ("skipped", None)
    assert rows(db, "SELECT count(*) FROM sync_runs")[0][0] == 0


# --- K9 ---------------------------------------------------------------------------------------------------------

def test_k9_429_waits_and_retries_then_the_project_fails_with_nothing_written(db):
    fake = fake_jira.FakeJira()
    fake.errors["/rest/api/3/issue/OPS-"] = 429  # the comments of OPS are rate limited
    waits = []
    result = sync(db, fake, waits=waits)
    ops = next(p for p in result.projects if p.key == "OPS")
    assert (ops.status, ops.error_kind) == ("error", "RateLimited")
    assert waits == [5.0, 5.0], "3 attempts: two waits (default 5 s without Retry-After)"
    assert len([c for c in fake.calls if c[1] == "/rest/api/3/issue/OPS-1/comment"]) == 3
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10002'")[0][0] == 0, "no half write"
    assert rows(db, "SELECT count(*) FROM jira_items WHERE project_id = '10001'")[0][0] == 5
    assert rows(db, "SELECT result, error_kind, ok_count, failed_count FROM sync_runs") == [
        ("error", "RateLimited", 1, 1),
    ]


def test_k9_retry_after_is_honoured_up_to_a_limit():
    import httpx

    answers = iter([
        httpx.Response(429, headers={"Retry-After": "2"}),
        httpx.Response(429, headers={"Retry-After": "999"}),
        httpx.Response(200, json={"values": [], "isLast": True}),
    ])
    waits = []
    client = HttpxJiraClient(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, waits.append,
                             transport=httpx.MockTransport(lambda request: next(answers)))
    assert client.list_projects() == []
    assert waits == [2.0, 60.0]


def test_k9_a_list_that_fails_writes_nothing_and_exits_2(db):
    fake = fake_jira.FakeJira()
    fake.errors["/rest/api/3/users/search"] = 429
    code, lines, _ = command(fake=fake)
    assert code == 2
    assert lines[-1] == "ERROR RateLimited. No project was synced."
    assert rows(db, "SELECT count(*) FROM jira_projects")[0][0] == 0
    assert rows(db, "SELECT result, error_kind FROM sync_runs") == [("error", "RateLimited")]


# --- K10 --------------------------------------------------------------------------------------------------------

def test_k10_no_token_email_or_error_body_in_logs_or_output(db, caplog):
    caplog.set_level(logging.DEBUG)
    fake = fake_jira.FakeJira()
    fake.errors["/rest/api/3/search/jql"] = 500
    code, lines, _ = command(fake=fake)
    unauthorized = fake_jira.FakeJira()
    bad = HttpxJiraClient(fake_jira.BASE_URL, "wrong-EXAMPLE@example.com", "wrong-token-EXAMPLE", lambda s: None,
                          transport=unauthorized.transport())
    with pytest.raises(JiraError) as raised:
        bad.list_projects()
    everything = caplog.text + "\n".join(lines) + str(raised.value) + repr(bad) + repr(make_client(fake))
    assert code == 1
    for secret in (fake_jira.API_TOKEN, fake_jira.EMAIL, "wrong-token-EXAMPLE", "wrong-EXAMPLE@example.com"):
        assert secret not in everything
    assert "EXAMPLE error" not in everything, "the body of an error answer is never shown"
    assert str(raised.value) == "http_401"
