"""S5-11: automatic sync (Slack + Jira) and the admin sources/sync endpoints.

The loop itself never runs a sync in these tests: one tick is called directly with fake clients (tests/fake_slack.py,
tests/fake_jira.py). Never a real Slack, Jira or database.

K1 a Slack membership change of one tick reaches the database and changes Ali's #yonetim answer (ok <-> refused).
K2 the same tick brings a Jira access change (@OPS: the access row of Ali appears and disappears).
K3 of two triggers at the same time one runs; the other is "skipped" (automatic) or 409 (admin).
K4 Slack fails -> its row is "error" with an error type; Jira still runs; the next tick runs too.
K5 no setting -> that step is "skipped"; SYNC_INTERVAL_MINUTES = 0 -> the loop never starts.
K6 /api/admin/sources: admin 200 with the contract fields, user 403, no session 401; no channel or project id.
K7 POST /api/admin/sync -> 202 and a sync_runs row with trigger "admin".
K8 the loop stops with the server (no thread alive after the lifespan).
K9 no log line carries a token, a message text or an error body.
K10 excluded and blocked channels have empty member_names; blocked_count = ids in the setting; no id anywhere.
"""
import json
import logging
import threading
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app import settings, sync_scheduler
from app.database.schema import connect
from app.jira_connector.client import HttpxJiraClient
from app.main import app
from app.slack_connector.client import SlackError
from tests import fake_jira
from tests.auth_clients import FIXTURE_ACCOUNTS
from tests.conftest import TEST_BLOCKED_CHANNELS
from tests.fake_slack import FakeSlack, channel

NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
YONETIM = "C0CB44VUCF2"
ALI_SLACK = FIXTURE_ACCOUNTS["ali"].slack_user_id
BASE = "http://localhost"


def _now():
    return NOW


@pytest.fixture(autouse=True)
def _no_real_services(monkeypatch):
    """Whatever the developer's .env says: no real Slack token, no Jira site, and clients that fail loudly."""
    monkeypatch.setattr(settings, "SLACK_BOT_TOKEN", "")
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "")

    def no_real_client(*args, **kwargs):
        raise AssertionError("a test tried to build a real Slack or Jira client")

    monkeypatch.setattr(sync_scheduler, "make_slack_client", no_real_client)
    monkeypatch.setattr(sync_scheduler, "make_jira_client", no_real_client)
    yield
    sync_scheduler.wait_idle(10)


def rows(sql, params=()):
    connection = connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def runs():
    return rows("SELECT source, trigger, result, error_kind FROM sync_runs ORDER BY id")


def slack_like_database(extra_channels=(), members=None) -> FakeSlack:
    """A fake Slack with the channels, people and memberships the temporary database has now (no new messages)."""
    channels = [channel(c, n, private=bool(p)) for c, n, p in rows("SELECT slack_id, name, is_private FROM channels")]
    users = [
        {"id": i, "is_bot": bool(b), "profile": {"display_name": d or "", "real_name": r or ""}}
        for i, d, r, b in rows("SELECT slack_id, display_name, real_name, is_bot FROM slack_users")
    ]
    current = {}
    for channel_id, user_id in rows("SELECT channel_id, slack_user_id FROM channel_memberships"):
        current.setdefault(channel_id, []).append(user_id)
    current.update(members or {})
    return FakeSlack([*channels, *extra_channels], users, current, messages={})


def jira_client(fake):
    return HttpxJiraClient(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None,
                           transport=fake.transport())


def ask(client, question):
    return client.post("/api/ask", json={"question": question}).json()


# --- K1 ---------------------------------------------------------------------------------------------------------

def test_k1_a_tick_brings_a_slack_membership_change_to_the_answer(client_as, sent_to_ai):
    ali = client_as("ali")
    assert ask(ali, "#yonetim'i özetle")["status"] == "no_access"

    with_ali = slack_like_database()
    with_ali.members[YONETIM] = sorted(set(with_ali.members.get(YONETIM, [])) | {ALI_SLACK})
    assert sync_scheduler.tick("auto", now=_now, slack_client=with_ali) is True
    assert ask(ali, "#yonetim'i özetle")["status"] == "ok"

    without_ali = slack_like_database()
    without_ali.members[YONETIM] = [u for u in without_ali.members[YONETIM] if u != ALI_SLACK]
    sync_scheduler.tick("auto", now=_now, slack_client=without_ali)
    assert ask(ali, "#yonetim'i özetle")["status"] == "no_access"
    assert [r[:3] for r in runs() if r[0] == "slack"] == [("slack", "auto", "ok"), ("slack", "auto", "ok")]


# --- K2 ---------------------------------------------------------------------------------------------------------

def test_k2_the_same_tick_brings_a_jira_access_change(fixture_accounts, monkeypatch):
    fake = fake_jira.FakeJira()
    ali_on_ops = ("10002", "acc-ali")
    sync_scheduler.tick("auto", now=_now, slack_client=slack_like_database(), jira_client=jira_client(fake))
    assert ali_on_ops not in rows("SELECT project_id, account_id FROM jira_project_access")

    monkeypatch.setattr(fake_jira, "ACCESS", dict(fake_jira.ACCESS, **{"acc-ali": ["10001", "10002"]}))
    sync_scheduler.tick("auto", now=_now, slack_client=slack_like_database(), jira_client=jira_client(fake))
    assert ali_on_ops in rows("SELECT project_id, account_id FROM jira_project_access")

    monkeypatch.setattr(fake_jira, "ACCESS", dict(fake_jira.ACCESS, **{"acc-ali": ["10001"]}))
    sync_scheduler.tick("auto", now=_now, slack_client=slack_like_database(), jira_client=jira_client(fake))
    assert ali_on_ops not in rows("SELECT project_id, account_id FROM jira_project_access")
    assert [r[2] for r in runs() if r[0] == "jira"] == ["ok", "ok", "ok"]


# --- K3 ---------------------------------------------------------------------------------------------------------

def test_k3_a_busy_sync_makes_the_auto_trigger_skip_and_the_admin_wait(client_as):
    admin = client_as("admin")
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.tick("auto", now=_now) is False
        r = admin.post("/api/admin/sync", json={})
        assert r.status_code == 409
        assert r.json()["error"]["code"] == "SYNC_RUNNING"
    finally:
        sync_scheduler._lock.release()
    assert runs() == [("slack", "auto", "skipped", "SyncRunning"), ("jira", "auto", "skipped", "SyncRunning")]


def test_k3_two_real_triggers_at_once_only_one_runs():
    started, release = threading.Event(), threading.Event()

    class SlowSlack:
        def call(self, endpoint, params):
            started.set()
            release.wait(5)
            raise SlackError("internal_error")

    results = []
    worker = threading.Thread(target=lambda: results.append(
        sync_scheduler.tick("auto", now=_now, slack_client=SlowSlack())))
    worker.start()
    assert started.wait(5)
    try:
        assert sync_scheduler.tick("auto", now=_now) is False  # the second one while the first runs
    finally:
        release.set()
        worker.join(5)
    assert results == [True]
    skipped = [r for r in runs() if r[2] == "skipped" and r[3] == "SyncRunning"]
    assert len(skipped) == 2


# --- K4 ---------------------------------------------------------------------------------------------------------

def test_k4_a_failing_slack_does_not_stop_jira_or_the_next_tick(fixture_accounts):
    broken = slack_like_database()
    broken.errors[("conversations.list", None)] = "internal_error"
    sync_scheduler.tick("auto", now=_now, slack_client=broken, jira_client=jira_client(fake_jira.FakeJira()))
    assert runs() == [("slack", "auto", "error", "CHANNEL_LIST_FAILED"), ("jira", "auto", "ok", None)]

    sync_scheduler.tick("auto", now=_now, slack_client=slack_like_database(),
                        jira_client=jira_client(fake_jira.FakeJira()))
    assert runs()[-2:] == [("slack", "auto", "ok", None), ("jira", "auto", "ok", None)]


def test_k4_an_unexpected_error_is_recorded_with_its_type_only():
    class Exploding:
        def call(self, endpoint, params):
            raise RuntimeError("detail that must not be stored")

    sync_scheduler.tick("auto", now=_now, slack_client=Exploding())
    assert runs()[0] == ("slack", "auto", "error", "RuntimeError")
    assert "detail" not in json.dumps(rows("SELECT * FROM sync_runs"))


# --- K5 ---------------------------------------------------------------------------------------------------------

def test_k5_no_settings_means_skipped_steps():
    assert sync_scheduler.tick("auto", now=_now) is True
    assert runs() == [("slack", "auto", "skipped", "NotConfigured"), ("jira", "auto", "skipped", "NotConfigured")]


def test_k5_interval_0_never_starts_the_loop(monkeypatch):
    scheduler = sync_scheduler.Scheduler(0)
    scheduler.start()
    assert scheduler.running is False
    monkeypatch.setattr(settings, "SYNC_INTERVAL_MINUTES", 0)
    with TestClient(app, base_url=BASE):
        assert app.state.sync_scheduler.running is False


# --- K6 ---------------------------------------------------------------------------------------------------------

def test_k6_sources_for_admin_only(client_as):
    from fastapi.testclient import TestClient as Plain

    assert Plain(app, base_url=BASE).get("/api/admin/sources").status_code == 401
    assert client_as("ali").get("/api/admin/sources").status_code == 403
    r = client_as("admin").get("/api/admin/sources")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"slack", "jira"}
    assert set(body["slack"]) == {"last_sync", "channels", "blocked_count"}
    assert set(body["jira"]) == {"configured", "last_sync", "projects", "blocked_count"}
    assert set(body["slack"]["channels"][0]) == {"name", "status", "members", "messages", "private", "member_names"}
    assert {p["key"] for p in body["jira"]["projects"]} == {"DEV", "OPS", "HR", "OLD"}
    dev = next(p for p in body["jira"]["projects"] if p["key"] == "DEV")
    assert dev["member_names"] == ["Ali Kaya", "Ayşe Demir"] and dev["people"] == 2 and dev["items"] == 5
    assert body["jira"]["configured"] is False


def test_k6_sources_never_return_an_id(client_as):
    sync_scheduler.tick("auto", now=_now, slack_client=slack_like_database())
    text = client_as("admin").get("/api/admin/sources").text
    for value in ("C0C8ATRM073", "C0C83M051QD", YONETIM, "C_IK", ALI_SLACK, "10001", "10002", "10003",
                  "acc-ali", "acc-ayse"):
        assert value not in text, "an id is in the sources answer"
    last = json.loads(text)["slack"]["last_sync"]
    assert set(last) == {"trigger", "started_at", "finished_at", "result", "ok_count", "failed_count"}
    assert (last["trigger"], last["result"]) == ("auto", "ok")


# --- K7 ---------------------------------------------------------------------------------------------------------

def test_k7_admin_sync_answers_202_and_writes_an_admin_row(client_as):
    r = client_as("admin").post("/api/admin/sync", json={})
    assert r.status_code == 202
    assert r.json() == {"started": True}
    assert sync_scheduler.wait_idle(10)
    assert runs() == [("slack", "admin", "skipped", "NotConfigured"), ("jira", "admin", "skipped", "NotConfigured")]


def test_k7_admin_sync_needs_admin_and_a_json_body(client_as):
    from fastapi.testclient import TestClient as Plain

    assert Plain(app, base_url=BASE).post("/api/admin/sync", json={}).status_code == 401
    assert client_as("ali").post("/api/admin/sync", json={}).status_code == 403
    r = client_as("admin").post("/api/admin/sync", content="started=1",
                                headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 422
    assert runs() == []


# --- K8 ---------------------------------------------------------------------------------------------------------

def test_k8_the_loop_stops_with_the_server(monkeypatch):
    monkeypatch.setattr(settings, "SYNC_INTERVAL_MINUTES", 5)
    with TestClient(app, base_url=BASE):
        scheduler = app.state.sync_scheduler
        assert scheduler.running is True
    assert scheduler.running is False


def test_k8_the_loop_ticks_until_stopped():
    ticks = threading.Event()
    count = []

    def fake_tick():
        count.append(1)
        if len(count) >= 2:
            ticks.set()

    scheduler = sync_scheduler.Scheduler(1, tick_fn=fake_tick)
    scheduler.interval_seconds = 0.01
    scheduler.start()
    assert ticks.wait(5)
    scheduler.stop(5)
    assert scheduler.running is False
    after = len(count)
    ticks.clear()
    assert not ticks.wait(0.05) and len(count) == after


# --- K9 ---------------------------------------------------------------------------------------------------------

def test_k9_logs_carry_only_error_types(caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(settings, "SLACK_BOT_TOKEN", "xoxb-EXAMPLE-not-a-real-token")

    class Exploding:
        def call(self, endpoint, params):
            raise RuntimeError("message text: ask Deniz for the deploy password")

    monkeypatch.setattr(sync_scheduler, "make_slack_client", lambda token: Exploding())
    failing_jira = fake_jira.FakeJira()
    failing_jira.errors["/rest/api/3/project/search"] = 500
    sync_scheduler.tick("auto", now=_now, jira_client=jira_client(failing_jira))
    text = caplog.text
    assert "RuntimeError" in text
    for secret in ("xoxb-EXAMPLE-not-a-real-token", "deploy password", "EXAMPLE error", fake_jira.API_TOKEN,
                   fake_jira.EMAIL):
        assert secret not in text
    assert runs() == [("slack", "auto", "error", "RuntimeError"), ("jira", "auto", "error", "Http500")]


# --- K10 --------------------------------------------------------------------------------------------------------

def test_k10_excluded_and_blocked_channels_have_no_member_names(client_as):
    blocked_id = TEST_BLOCKED_CHANNELS[0]
    fake = slack_like_database(
        extra_channels=[channel(blocked_id, "ik", private=True), channel("C0EXCLUDED1", "random")],
        members={blocked_id: [ALI_SLACK], "C0EXCLUDED1": [ALI_SLACK]},
    )
    sync_scheduler.tick("auto", now=_now, slack_client=fake)
    assert not any(endpoint != "conversations.list" and params.get("channel") in (blocked_id, "C0EXCLUDED1")
                   for endpoint, params in fake.calls), "no request for a blocked or excluded channel"
    body = client_as("admin").get("/api/admin/sources").json()
    by_name = {c["name"]: c for c in body["slack"]["channels"]}
    assert (by_name["ik"]["status"], by_name["ik"]["member_names"], by_name["ik"]["members"]) == ("blocked", [], 0)
    assert (by_name["random"]["status"], by_name["random"]["member_names"]) == ("excluded", [])
    assert by_name["yonetim"]["member_names"], "allowed channels list their members"
    assert body["slack"]["blocked_count"] == len(TEST_BLOCKED_CHANNELS)
    assert body["jira"]["blocked_count"] == len(fake_jira.TEST_BLOCKED_JIRA_PROJECTS)
    hr = next(p for p in body["jira"]["projects"] if p["key"] == "HR")
    assert hr["member_names"] == []
