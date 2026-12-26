"""S6-14 acceptance tests: what someone may not see in Jira never comes out of Agent Stack; what is gone stays gone.

Never a real Jira: tests/fake_jira.FakeJira. Its search ignores the "updated" filter (every issue of the project is
returned), like an issue that was updated in the window. NOW = 2026-11-29; the fake items were created 2026-10-21..23
(older than the 30-day window), RECENT items below are inside it.
"""
import json
import logging
import sqlite3
from datetime import datetime, timezone

import pytest

from app import settings
from app.database.schema import connect, create_tables
from app.jira_connector import sync as jira_sync
from app.jira_connector.client import HttpxJiraClient
from app.jira_connector.sync import print_summary, run_jira_sync
from app.jira_connector.transform import comment_item, issue_item
from tests import fake_jira

NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
RECENT = "2026-11-20T09:00:00+00:00"
SECRET_COMMENT = "Board only: the EXAMPLE acquisition price is still open."
SECRET_ISSUE = "EXAMPLE layoffs plan\nOnly HR leads may see this."
VISIBILITY = {"type": "role", "value": "Administrators"}
SECURITY = {"id": "10100", "name": "Leads only"}
ROLE_ITEMS = fake_jira.ITEMS


def client_for(fake):
    return HttpxJiraClient(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None,
                           transport=fake.transport())


@pytest.fixture
def db():
    connection = connect(settings.DATABASE_PATH)
    create_tables(connection)
    yield connection
    connection.close()


@pytest.fixture
def items(monkeypatch):
    """The fake Jira's items as a list this test can change between two syncs."""
    current = [dict(i) for i in ROLE_ITEMS]
    monkeypatch.setattr(fake_jira, "ITEMS", current)
    return current


def sync(db, fake=None, **options):
    return run_jira_sync(db, lambda: NOW, "command", client=client_for(fake or fake_jira.FakeJira()),
                         allowed=fake_jira.TEST_ALLOWED_JIRA_PROJECTS, blocked=fake_jira.TEST_BLOCKED_JIRA_PROJECTS,
                         **options)


def keys(db, project_id="10001") -> set[str]:
    return {k for (k,) in db.execute("SELECT item_key FROM jira_items WHERE project_id = ?", (project_id,))}


def item(key, project_id="10001", kind="issue", text="Vendor contract renewal\nCheck the new terms.", **extra):
    return {"project_id": project_id, "item_key": key, "kind": kind, "author_id": "acc-ali", "sent_at": RECENT,
            "clean_text": text, **extra}


def dev(result):
    return next(p for p in result.projects if p.key == "DEV")


def set_item(items, key, **changes):
    index = next(n for n, i in enumerate(items) if i["item_key"] == key)
    items[index] = dict(items[index], **changes)


# --- K1: a comment with a visibility rule ------------------------------------------------------------------------------

def test_k1_a_restricted_comment_is_not_stored_the_open_one_is(db, items):
    set_item(items, "DEV-1#c100011", clean_text=SECRET_COMMENT, visibility=VISIBILITY)
    items.append(item("DEV-1#c100019", kind="comment", text="Open comment: release on Friday."))
    result = sync(db)
    assert "DEV-1#c100011" not in keys(db) and "DEV-1#c100019" in keys(db)
    assert dev(result).skipped["restricted_comment"] == 1
    lines = []
    print_summary(result, lines.append)
    dev_line = next(line for line in lines if line.startswith("DEV"))
    assert "skipped (1 restricted)" in dev_line


def test_k1_transform_rules():
    comment = {"id": "1", "author": {"accountId": "acc-ali"}, "created": RECENT, "body": fake_jira.adf("x")}
    assert comment_item(comment | {"visibility": VISIBILITY}, "DEV-1", "10001") == (None, "restricted_comment")
    assert comment_item(comment | {"visibility": {"type": "group", "identifier": "x"}}, "DEV-1", "10001")[0] is None
    assert comment_item(comment | {"visibility": None}, "DEV-1", "10001")[0] is not None
    fields = {"summary": "x", "created": RECENT, "reporter": {"accountId": "acc-ali"}}
    assert issue_item({"key": "DEV-9", "fields": fields | {"security": SECURITY}}, "10001") == (
        None, "restricted_issue")
    assert issue_item({"key": "DEV-9", "fields": fields | {"security": None}}, "10001")[0] is not None
    from app.jira_connector.client import ISSUE_FIELDS
    assert "security" in ISSUE_FIELDS


# --- K2: an issue with a security level --------------------------------------------------------------------------------

def test_k2_a_restricted_issue_and_its_comments_are_not_stored(db, items):
    set_item(items, "DEV-2", clean_text=SECRET_ISSUE, security=SECURITY)
    fake = fake_jira.FakeJira()
    result = sync(db, fake)
    assert not {"DEV-2", "DEV-2#c100012"} & keys(db)
    assert {"DEV-1", "DEV-3", "DEV-1#c100011"} <= keys(db)
    assert dev(result).skipped["restricted_issue"] == 1
    assert ("GET", "/rest/api/3/issue/DEV-2/comment") not in [(m, p) for m, p, _ in fake.calls]


def test_k2_an_issue_that_gets_a_security_level_later_is_deleted(db, items):
    sync(db)
    assert {"DEV-2", "DEV-2#c100012"} <= keys(db)
    set_item(items, "DEV-2", security=SECURITY)  # older than the window: still removed, Jira returned it
    result = sync(db)
    assert not {"DEV-2", "DEV-2#c100012"} & keys(db)
    assert dev(result).removed_items == 2


# --- K3: a deleted issue ------------------------------------------------------------------------------------------------

def test_k3_a_deleted_issue_goes_with_its_comments(db, items):
    items += [item("DEV-4"), item("DEV-4#c100049", kind="comment", text="Agreed.")]
    sync(db)
    assert {"DEV-4", "DEV-4#c100049"} <= keys(db)
    items[:] = [i for i in items if not i["item_key"].startswith("DEV-4")]
    result = sync(db)
    assert not {"DEV-4", "DEV-4#c100049"} & keys(db)
    assert {"DEV-1", "DEV-2", "DEV-3"} <= keys(db)  # the others stay
    assert dev(result).removed_items == 2
    lines = []
    print_summary(result, lines.append)
    assert any(line.startswith("DEV") and line.endswith("· 2 removed") for line in lines)


def test_k3_a_deleted_issue_is_not_in_answers(client_as, sent_to_ai, items):
    items.append(item("DEV-4", text="Quarterly vendor contract renewal\nThe EXAMPLE vendor wants two years."))
    connection = connect(settings.DATABASE_PATH)
    try:
        sync(connection)
        client = client_as("ayse")
        client.post("/api/ask", json={"question": "@DEV'i özetle"})
        assert "Quarterly vendor contract renewal" in sent_to_ai[-1]
        items[:] = [i for i in items if i["item_key"] != "DEV-4"]
        sync(connection)
    finally:
        connection.close()
    body = client.post("/api/ask", json={"question": "@DEV'i özetle"}).json()
    assert "Quarterly vendor contract renewal" not in sent_to_ai[-1]
    assert all("Quarterly" not in s["text"] for s in body["sources"])


def test_k3_known_limit_an_old_deleted_issue_stays_until_from_scratch(db, items):
    sync(db)
    items[:] = [i for i in items if not i["item_key"].startswith("DEV-3")]
    sync(db)
    assert "DEV-3" in keys(db)  # created before the 30-day window: the documented limit
    sync(db, from_scratch=True)
    assert "DEV-3" not in keys(db)


# --- K4: a moved issue --------------------------------------------------------------------------------------------------

def test_k4_moved_to_an_allowed_project(db, items):
    items.append(item("DEV-4"))
    sync(db)
    set_item(items, "DEV-4", project_id="10002", item_key="OPS-9")
    sync(db)
    assert "DEV-4" not in keys(db)
    assert "OPS-9" in keys(db, "10002")


def test_k4_moved_to_a_blocked_project(db, items):
    items.append(item("DEV-4", text=SECRET_ISSUE))
    sync(db)
    set_item(items, "DEV-4", project_id="10003", item_key="HR-9")
    sync(db)
    assert "DEV-4" not in keys(db)
    assert keys(db, "10003") == set()


def test_k4_an_issue_answered_with_another_project_is_removed_here(db, items, monkeypatch):
    sync(db)
    real = fake_jira._issue_json

    def moved(i):
        answer = real(i)
        if i["item_key"] == "DEV-3":
            answer["fields"]["project"] = {"id": "10002", "key": "OPS"}
        return answer

    monkeypatch.setattr(fake_jira, "_issue_json", moved)
    sync(db)
    assert "DEV-3" not in keys(db)


# --- K5: a deleted comment ----------------------------------------------------------------------------------------------

def test_k5_a_deleted_comment_goes_when_its_issue_is_synced(db, items):
    sync(db)
    assert "DEV-1#c100011" in keys(db)
    items[:] = [i for i in items if i["item_key"] != "DEV-1#c100011"]
    result = sync(db)
    assert "DEV-1#c100011" not in keys(db) and "DEV-1" in keys(db)
    assert dev(result).removed_items == 1


def test_k5_a_comment_that_becomes_restricted_goes_too(db, items):
    sync(db)
    set_item(items, "DEV-2#c100012", visibility=VISIBILITY)
    sync(db)
    assert "DEV-2#c100012" not in keys(db) and "DEV-2" in keys(db)


def test_k5_comments_of_a_similar_key_are_untouched(db, items):
    items += [item("DEV-10"), item("DEV-10#c100101", kind="comment", text="Ten.")]
    sync(db)
    set_item(items, "DEV-1", security=SECURITY)  # DEV-1 and its comments are removed ...
    sync(db)
    assert not {"DEV-1", "DEV-1#c100011"} & keys(db)
    assert {"DEV-10", "DEV-10#c100101"} <= keys(db)  # ... but not the comment of DEV-10


# --- K6: restricted text never shows ------------------------------------------------------------------------------------

def test_k6_restricted_text_is_never_in_a_log_an_event_or_an_admin_screen(client_as, items, caplog, monkeypatch):
    set_item(items, "DEV-1#c100011", clean_text=SECRET_COMMENT, visibility=VISIBILITY)
    set_item(items, "DEV-2", clean_text=SECRET_ISSUE, security=SECURITY)
    lines = []
    with caplog.at_level(logging.DEBUG):
        code = jira_sync.run_command(
            [], base_url=fake_jira.BASE_URL, email=fake_jira.EMAIL, token=fake_jira.API_TOKEN,
            client_factory=lambda *a: client_for(fake_jira.FakeJira()), database_path=settings.DATABASE_PATH,
            allowed_projects=fake_jira.TEST_ALLOWED_JIRA_PROJECTS,
            blocked_projects=fake_jira.TEST_BLOCKED_JIRA_PROJECTS, now=lambda: NOW, write=lines.append,
        )
    assert code == 0
    admin = client_as("admin")
    answers = [admin.get(path) for path in (
        "/api/admin/events?limit=100", "/api/admin/sources", "/api/admin/flagged", "/api/admin/masked-texts",
    )]
    assert [r.status_code for r in answers] == [200, 200, 200, 200]
    screens = [r.text for r in answers]
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        cells = json.dumps([connection.execute(f"SELECT * FROM {t}").fetchall()
                            for t in ("jira_items", "audit_events", "sync_runs")])
    finally:
        connection.close()
    seen = "\n".join(lines) + caplog.text + cells + "".join(screens)
    for secret in ("EXAMPLE acquisition price", "EXAMPLE layoffs plan", "Only HR leads"):
        assert secret not in seen


# --- K8: the 7-day sentence ---------------------------------------------------------------------------------------------

def test_k8_the_contract_no_longer_promises_deletion_after_7_days():
    contract = (settings.ROOT / "docs" / "api-contract.md").read_text(encoding="utf-8")
    assert "its rows are deleted after 7 days" not in contract
    # S7-04: the deletion exists now (was: "its rows are not deleted yet (future work, S5-K40)")
    assert "Like `masked_texts`, its rows are deleted after `TEXT_RETENTION_DAYS` days" in contract
