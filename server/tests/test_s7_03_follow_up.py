"""S7-03: after an approved write the source is synced at once, in the background. Fakes only, no network."""
import threading
import time

import pytest

from app import settings, sync_scheduler
from app.actions import checks, registry, store
from app.database.schema import connect


@pytest.fixture
def calls(monkeypatch):
    """The follow-up on, the sync steps replaced by recorders, no waiting between retries."""
    seen = []
    monkeypatch.setattr(sync_scheduler, "FOLLOW_UPS_ENABLED", True)
    monkeypatch.setattr(sync_scheduler, "FOLLOW_UP_RETRY_DELAYS", (0.01, 0.01, 0.01))
    for name in ("slack", "jira", "github", "assistant"):
        def step(trigger, now, *, client=None, name=name):
            seen.append((name, trigger))
            return "ok"
        monkeypatch.setattr(sync_scheduler, f"{name}_step", step)
    return seen


def done(kind, ref="x"):
    return {"action": {"kind": kind, "result": {"ref": ref, "url": None}}}


def store_issue(key):
    """What a Jira sync that found the issue leaves behind."""
    connection = connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute("PRAGMA foreign_keys = OFF")
            connection.execute(
                "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts) "
                "VALUES ('10000', ?, 'issue', 'acc-ali', '2026-10-24T00:00:00+00:00', 'x', '{}')", (key,),
            )
    finally:
        connection.close()


def names(seen):
    return [name for name, _ in seen]


@pytest.mark.parametrize("kind, expected", [
    ("jira_transition", ["jira", "assistant"]), ("jira_comment", ["jira", "assistant"]),
    ("slack_post", ["slack", "assistant"]), ("slack_dm", []), ("github_pr", []),
])
def test_each_kind_syncs_its_source_then_the_assistant(calls, kind, expected):
    sync_scheduler.follow_up_action(done(kind))
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls) == expected
    assert all(trigger == "command" for _, trigger in calls)


def test_a_busy_lock_keeps_the_requests_once_per_source(calls):
    assert sync_scheduler._lock.acquire(blocking=False)  # every kind of sync holds this one lock
    try:
        sync_scheduler.follow_up_action(done("jira_comment"))
        sync_scheduler.follow_up_action(done("jira_transition"))
        sync_scheduler.follow_up_action(done("slack_post"))
        time.sleep(0.3)
        assert calls == []
    finally:
        sync_scheduler._lock.release()
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls) == ["slack", "jira", "assistant"]  # once per source, in the usual order


def test_it_runs_right_after_a_real_running_sync(calls, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def slow_github(trigger, now, *, client=None):
        calls.append(("github", trigger))
        entered.set()
        release.wait(10)
        return "ok"

    monkeypatch.setattr(sync_scheduler, "github_step", slow_github)
    assert sync_scheduler.start_github_sync() is True
    assert entered.wait(10)
    sync_scheduler.follow_up_action(done("slack_post"))
    assert names(calls) == ["github"]
    release.set()
    assert sync_scheduler.wait_follow_ups(10) and sync_scheduler.wait_idle(10)
    assert names(calls) == ["github", "slack", "assistant"]


def test_an_issue_missing_twice_is_found_on_the_third_try(calls, monkeypatch):
    attempts = []

    def jira(trigger, now, *, client=None):
        attempts.append(trigger)
        calls.append(("jira", trigger))
        if len(attempts) == 3:
            store_issue("DEV-99")
        return "ok"

    monkeypatch.setattr(sync_scheduler, "jira_step", jira)
    sync_scheduler.follow_up_action(done("jira_task", "DEV-99"))
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls) == ["jira", "assistant", "jira", "jira", "assistant"]


def test_it_gives_up_after_three_retries(calls):
    sync_scheduler.follow_up_action(done("jira_task", "DEV-404"))
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls).count("jira") == 4 and names(calls).count("assistant") == 1


def test_no_retry_when_jira_is_not_configured(calls, monkeypatch):
    monkeypatch.setattr(sync_scheduler, "jira_step", lambda trigger, now: calls.append(("jira", trigger)) or "skipped")
    sync_scheduler.follow_up_action(done("jira_task", "DEV-1234"))
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls).count("jira") == 1


def test_the_lock_is_free_while_a_retry_waits(calls, monkeypatch):
    monkeypatch.setattr(sync_scheduler, "FOLLOW_UP_RETRY_DELAYS", (60, 60, 60))
    sync_scheduler.follow_up_action(done("jira_task", "DEV-77"))
    deadline = time.monotonic() + 10
    while "assistant" not in names(calls) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert sync_scheduler._lock.acquire(timeout=5)
    sync_scheduler._lock.release()
    # another approval does not wait for the retry
    sync_scheduler.follow_up_action(done("slack_post"))
    while "slack" not in names(calls) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert "slack" in names(calls)
    assert sync_scheduler.stop_follow_ups(5)  # shutdown does not wait for the 60 seconds


def test_stop_ends_a_thread_that_waits_for_the_lock(calls):
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        sync_scheduler.follow_up_action(done("slack_post"))
        assert sync_scheduler.stop_follow_ups(5)
    finally:
        sync_scheduler._lock.release()
    assert calls == []


class Executor:
    kind = "slack_post"

    def recheck(self, conn, action, approver):
        return None

    def execute(self, conn, action):
        return registry.ActionResult(ref="1.2", url=None)


def card(client_as, monkeypatch):
    """A pending slack_post action of ali, with an executor and checks that write nothing outside."""
    registry.register(Executor())
    monkeypatch.setattr(checks, "recheck", lambda *a: None)
    client = client_as("ali")
    connection = connect(settings.DATABASE_PATH)
    try:
        person_id = connection.execute("SELECT id FROM people WHERE username = 'ali'").fetchone()[0]
        with connection:
            row = store.create_action(
                connection, kind="slack_post", origin="command", requested_by=person_id, approver_id=person_id,
                payload={"channel_id": "C0C83M051QD", "channel": "dev", "text": "hi"}, ttl_minutes=30,
            )
    finally:
        connection.close()
    return client, row.id


def test_approve_answers_at_once_while_the_sync_runs(calls, client_as, monkeypatch):
    release = threading.Event()

    def slow_slack(trigger, now, *, client=None):
        release.wait(10)
        calls.append(("slack", trigger))
        return "ok"

    monkeypatch.setattr(sync_scheduler, "slack_step", slow_slack)
    client, action_id = card(client_as, monkeypatch)
    response = client.post(f"/api/actions/{action_id}/approve")
    assert response.status_code == 200 and response.json()["action"]["status"] == "done"
    assert calls == []  # answered before the sync finished
    release.set()
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls) == ["slack", "assistant"]


def test_a_failing_step_does_not_affect_the_approval(calls, client_as, monkeypatch):
    def broken(trigger, now, *, client=None):
        raise RuntimeError("boom")

    monkeypatch.setattr(sync_scheduler, "slack_step", broken)
    client, action_id = card(client_as, monkeypatch)
    assert client.post(f"/api/actions/{action_id}/approve").status_code == 200
    assert sync_scheduler.wait_follow_ups(10)
    assert sync_scheduler._lock.acquire(blocking=False)  # released after the failure
    sync_scheduler._lock.release()


def test_a_refused_approval_starts_nothing(calls, client_as, monkeypatch):
    client, action_id = card(client_as, monkeypatch)
    monkeypatch.setattr(checks, "recheck", lambda *a: "CHANNEL_NOT_ALLOWED")
    assert client.post(f"/api/actions/{action_id}/approve").status_code == 409
    assert sync_scheduler.wait_follow_ups(10) and calls == []


def test_two_quick_approvals_of_new_tasks_are_both_looked_for(calls, monkeypatch):
    def jira(trigger, now, *, client=None):
        calls.append(("jira", trigger))
        if names(calls).count("jira") == 2:
            store_issue("DEV-51")
            store_issue("DEV-52")
        return "ok"

    monkeypatch.setattr(sync_scheduler, "jira_step", jira)
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        sync_scheduler.follow_up_action(done("jira_task", "DEV-51"))
        sync_scheduler.follow_up_action(done("jira_task", "DEV-52"))
    finally:
        sync_scheduler._lock.release()
    assert sync_scheduler.wait_follow_ups(10)
    assert names(calls) == ["jira", "assistant", "jira", "assistant"]
