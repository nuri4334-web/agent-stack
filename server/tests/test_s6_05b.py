"""S6-05b tests: the assistant suggests a Jira task for a bug report and a Slack message after its pull request.

K0 grey zone: no chain · K1 Jira task (and "a similar task exists") · K2 setting empty / project not allowed ·
K3 Slack message after the PR is done · K4 no AI call, no masked content · K5 the approval flow (recheck included).
Never a real service: GitHub, Jira and Slack are fakes; the AI is replaced by a function that records its calls.
"""
import json
import socket
from datetime import timedelta

import httpx
import pytest

from app import ai, settings
from app.actions import github_pr, registry, store
from app.actions.jira_task import JiraTaskExecutor
from app.actions.slack_dm import SlackDmExecutor
from app.assistant import code_fix, followups
from app.database.schema import connect
from app.filters import injection
from app.jira_connector.client import HttpxJiraClient
from app.slack_connector.client import HttpxSlackClient
from tests import fake_github, fake_jira
from tests.s6_06_impl_helpers import (
    DEV, NEW, NOW, OLD, PATH, REPORT, SERVICE, TS, FakeAI, add_message, execute, github_client, person_id, rows,
    write_world, writer,
)

pytestmark = pytest.mark.usefixtures("fixture_accounts")
TRIGGER = f"slack:{DEV}:{TS}"
SLACK_TOKEN = "xo" + "xb-0000-EXAMPLE-not-a-real-bot-token"


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("a test tried to open a real network connection")
    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture
def world(monkeypatch):
    """The S6-06 world (ayse gets the code fix) + ASSISTANT_JIRA_PROJECT = DEV; every outside service is a fake."""
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_JIRA_PROJECT", "10001")
    monkeypatch.setattr(settings, "JIRA_BASE_URL", fake_jira.BASE_URL)
    fake = fake_github.FakeGitHub()
    monkeypatch.setattr(github_pr, "make_client", lambda: writer(fake))
    jira = fake_jira.FakeJira()
    slack = FakeSlackApi()
    registry.register(JiraTaskExecutor(client_factory=lambda: HttpxJiraClient(
        fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None, transport=jira.transport())))
    registry.register(SlackDmExecutor(client_factory=slack.client))
    monkeypatch.setattr(store, "utc_now", lambda: NOW)  # the clock of the actions table is the clock of the run
    ai_calls = FakeAI()
    monkeypatch.setattr(ai, "ask", ai_calls)
    return type("World", (), {"github": fake, "jira": jira, "slack": slack, "ai": ai_calls})


class FakeSlackApi:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        endpoint = request.url.path.rsplit("/", 1)[-1]
        body = json.loads(request.content or b"{}")
        self.calls.append((endpoint, body))
        if endpoint == "conversations.open":
            return httpx.Response(200, json={"ok": True, "channel": {"id": "D0EXAMPLE01"}})
        return httpx.Response(200, json={"ok": True, "channel": body["channel"], "ts": "1790000000.000200"})

    def client(self) -> HttpxSlackClient:
        return HttpxSlackClient(SLACK_TOKEN, lambda s: None, transport=httpx.MockTransport(self.handler))


def run(now=NOW):
    c = connect(settings.DATABASE_PATH)
    try:
        return code_fix.run_code_fix_suggestions(c, lambda: now, client=github_client())
    finally:
        c.close()


def actions(kind=None):
    sql = "SELECT id, kind, origin, status, approver_id, payload FROM actions"
    found = rows(sql + (" WHERE kind = ?" if kind else ""), (kind,) if kind else ())
    return [(a, k, o, s, p, json.loads(pl)) for a, k, o, s, p, pl in found]


def jira_tasks():
    return actions("jira_task")


def approve(client_as, action_id, who="ayse"):
    return client_as(who).post(f"/api/actions/{action_id}/approve")


def feed_cards(person="ayse"):
    from app.assistant import notifications
    c = connect(settings.DATABASE_PATH)
    try:
        return notifications.feed_for(c, person_id(person), NOW)["suggestions"]
    finally:
        c.close()


def writes(fake):
    return [c for c in fake.calls if c[0] != "GET"]


def open_pr(client_as, world):
    """Runs the assistant, approves the pull request as ayse. Returns the response."""
    run()
    (pr,) = actions("github_pr")
    return approve(client_as, pr[0])


# --- K1: the Jira task ---------------------------------------------------------------------------------------

def test_k1_bug_report_without_a_task_gets_a_jira_suggestion(world):
    result = run()
    assert (result.created, result.tasks) == (1, 1)
    (action_id, kind, origin, status, approver, payload), = jira_tasks()
    assert (kind, origin, status, approver) == ("jira_task", "assistant", "pending", person_id("ayse"))
    # exactly the payload keys the jira_task executor and its recheck read (no description)
    assert payload == {
        "project_id": "10001", "project_key": "DEV", "title": REPORT, "assignee_id": person_id("ayse"),
        "assignee_username": "ayse", "assignee_account_id": "acc-ayse",
    }
    assert (f"task:{TRIGGER}",) in rows("SELECT ref FROM assistant_seen")


def test_k1_the_card_shows_project_assignee_title(client_as, world):
    run()
    cards = feed_cards()
    task = next(c for c in cards if c["kind"] == "jira_task")
    assert task["title"] == "Create a Jira task for this bug and assign it to you?" and task["origin"] == "assistant" and task["can_approve"] is True
    assert task["fields"] == [
        {"label": "Project", "value": "DEV"}, {"label": "Assignee", "value": "ayse"},
        {"label": "Title", "value": REPORT},
    ]


def test_k1_title_is_the_first_sentence_at_most_80_characters(world):
    long_first = "Refunds fail with a 500 error when the amount is zero and the customer has a loyalty discount applied"
    assert len(long_first) > 80
    title = followups.task_title(f"{long_first}. Second sentence is not used.")
    assert title is not None and len(title) <= 80 and long_first.startswith(title) and not title.endswith(" ")
    assert followups.task_title("Refunds fail with a 500 error. Please look.") == "Refunds fail with a 500 error"
    assert followups.task_title("Refunds fail!\nSecond line") == "Refunds fail"


def test_k1_second_run_and_a_dismissed_suggestion_make_no_new_one(client_as, world):
    run()
    assert len(jira_tasks()) == 1
    run()
    assert len(jira_tasks()) == 1
    client_as("ayse").post(f"/api/actions/{jira_tasks()[0][0]}/cancel", json={"reason": "dismiss"})
    run()
    assert len(jira_tasks()) == 1


def test_k1_a_similar_task_of_the_last_7_days_stops_it(world):
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) VALUES "
            "('10001', 'DEV-40', 'issue', 'acc-ali', ?, ?)",
            ((NOW - timedelta(days=2)).isoformat(), "Refunds fail with a 500 error\nwhen the amount is 0"))
    assert run().tasks == 0 and jira_tasks() == []
    assert len(actions("github_pr")) == 1  # the code fix suggestion is not affected


def test_k1_an_old_or_different_task_does_not_stop_it(world):
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) VALUES "
            "('10001', 'DEV-40', 'issue', 'acc-ali', ?, 'Refunds fail with a 500 error when the amount is 0'), "
            "('10001', 'DEV-41', 'issue', 'acc-ali', ?, 'Update the onboarding checklist for new hires')",
            ((NOW - timedelta(days=9)).isoformat(), (NOW - timedelta(days=1)).isoformat()))
    assert run().tasks == 1


def test_k1_a_similar_task_in_another_project_does_not_count(world):
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) VALUES "
            "('10002', 'OPS-40', 'issue', 'acc-ali', ?, ?)", ((NOW - timedelta(days=1)).isoformat(), REPORT))
    assert run().tasks == 1


def test_k1_a_jira_issue_as_trigger_makes_no_task(world):
    execute("DELETE FROM messages")
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious, "
            "detector_score, assignee_id, detector_rule_hit, detector_version) "
            "VALUES ('10001', 'DEV-50', 'issue', 'acc-mert', ?, ?, 0, 0.1, 'acc-ayse', 0, ?)",
            ((NOW - timedelta(minutes=5)).isoformat(), REPORT, injection.DETECTOR_VERSION))
    result = run()
    assert result.tasks == 0 and jira_tasks() == []


# --- K2: setting empty / project not allowed / person -----------------------------------------------------------

@pytest.mark.parametrize("value", ["", "10003", "10004", "99999"])
def test_k2_setting_empty_or_project_not_allowed(world, monkeypatch, value):
    # empty; HR (blocked); OLD (excluded); an id the table does not have
    monkeypatch.setattr(settings, "ASSISTANT_JIRA_PROJECT", value)
    result = run()
    assert result.tasks == 0 and jira_tasks() == []
    assert result.created == 1  # the code fix suggestion still comes


def test_k2_the_blocked_list_wins_over_the_allowed_one(world, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10001"])
    assert run().tasks == 0 and jira_tasks() == []


def test_k2_the_person_cannot_browse_the_project(world, monkeypatch):
    execute("DELETE FROM jira_project_access WHERE account_id = 'acc-ayse' AND project_id = '10001'")
    assert run().tasks == 0 and jira_tasks() == []


def test_k2_the_person_has_no_jira_account(world):
    execute("DELETE FROM linked_accounts WHERE source = 'jira' AND person_id = ?", (person_id("ayse"),))
    assert run().tasks == 0 and jira_tasks() == []


# --- K0: the grey zone and other triggers ---------------------------------------------------------------------

@pytest.mark.parametrize("score,suspicious", [(0.95, 0), (0.97, 0), (0.99, 1), (None, None)])
def test_k0_grey_zone_suspicious_or_unchecked_starts_no_chain(world, score, suspicious):
    execute("UPDATE messages SET detector_score = ?, is_suspicious = ?", (score, suspicious))
    result = run()
    assert (result.created, result.tasks, result.ai_calls) == (0, 0, 0)
    assert actions() == []


def test_k0_just_below_the_grey_zone_still_runs(world):
    execute("UPDATE messages SET detector_score = 0.949")
    assert run().tasks == 1


def test_k0_the_dm_is_not_suggested_when_the_stored_score_is_grey_at_that_time(client_as, world):
    run()
    execute("UPDATE messages SET detector_score = 0.96")  # the message was scored again, now grey
    assert approve(client_as, actions("github_pr")[0][0]).status_code == 200
    assert actions("slack_dm") == []


# --- K3: the Slack message after the PR is done -----------------------------------------------------------------

def test_k3_pr_done_suggests_a_slack_message_to_the_report_author(client_as, world):
    r = open_pr(client_as, world)
    assert r.status_code == 200, r.text
    assert r.json()["action"]["result"]["ref"] == "PR #12"
    (action_id, kind, origin, status, approver, payload), = actions("slack_dm")
    assert (kind, origin, status, approver) == ("slack_dm", "assistant", "pending", person_id("ayse"))
    assert payload == {
        "recipient_id": person_id("admin_linked"), "recipient_username": "admin_linked",
        "recipient_slack_id": "U0CAKNQPNKD",
        "text": "Message from ayse via Agent Stack: PR #12 for the payments fix is open.",
    }
    card = next(c for c in feed_cards() if c["kind"] == "slack_dm")
    assert card["title"] == "Send this Slack message?" and card["fields"] == [
        {"label": "To", "value": "admin_linked"},
        {"label": "Message", "value": "Message from ayse via Agent Stack: PR #12 for the payments fix is open."},
    ]
    assert world.slack.calls == []  # nothing is sent before the approval


def test_k3_author_is_not_a_person(client_as, world):
    execute("INSERT INTO slack_users (slack_id, real_name, display_name) VALUES ('U0UNKNOWN01', 'Zed Nobody', 'zed')")
    execute("UPDATE messages SET author_id = 'U0UNKNOWN01'")
    assert open_pr(client_as, world).status_code == 200
    assert actions("slack_dm") == []


def test_k3_author_has_no_slack_link(client_as, world):
    execute("DELETE FROM linked_accounts WHERE source = 'slack' AND person_id = ?", (person_id("admin_linked"),))
    assert open_pr(client_as, world).status_code == 200
    assert actions("slack_dm") == []


def test_k3_author_is_not_active(client_as, world):
    execute("UPDATE people SET is_active = 0 WHERE username = 'admin_linked'")
    assert open_pr(client_as, world).status_code == 200
    assert actions("slack_dm") == []


def test_k3_author_is_the_approver(client_as, world):
    execute("UPDATE messages SET author_id = 'U0CAQKKLXTN'")  # ayse wrote the report herself
    assert open_pr(client_as, world).status_code == 200
    assert actions("slack_dm") == []


def test_k3_approver_has_no_slack_account(client_as, world):
    run()
    execute("DELETE FROM linked_accounts WHERE source = 'slack' AND person_id = ?", (person_id("ayse"),))
    (pr,) = actions("github_pr")
    # a Slack-less approver cannot even sign in the fixture way: call the follow-up on the claimed row directly
    c = connect(settings.DATABASE_PATH)
    try:
        assert followups.suggest_slack_dm_after_pr(c, store.get_action(c, pr[0]), "PR #12", NOW) is False
    finally:
        c.close()
    assert actions("slack_dm") == []


def test_k3_only_assistant_pull_requests_start_the_chain(world):
    run()
    c = connect(settings.DATABASE_PATH)
    try:
        row = store.get_action(c, actions("github_pr")[0][0])
        from dataclasses import replace
        assert followups.suggest_slack_dm_after_pr(c, replace(row, origin="command"), "PR #12", NOW) is False
        assert followups.suggest_slack_dm_after_pr(c, replace(row, kind="jira_task"), "PR #12", NOW) is False
        assert followups.suggest_slack_dm_after_pr(c, row, "PR 12", NOW) is False  # not our PR reference format
        assert followups.suggest_slack_dm_after_pr(
            c, replace(row, payload={**row.payload, "trigger": "jira:10001:DEV-1"}), "PR #12", NOW) is False
    finally:
        c.close()
    assert actions("slack_dm") == []


def test_k3_a_failed_pull_request_suggests_nothing(client_as, world):
    run()
    execute("UPDATE github_files SET blob_sha = 'changed' WHERE path = ?", (PATH,))
    world.github.files = None  # not used: the recheck stops at FILE_CHANGED only if the live file changed
    c = client_as("ayse")
    # the live file differs from the stored blob: the executor refuses
    execute("UPDATE actions SET payload = json_set(payload, '$.blob_sha', 'deadbeef')")
    r = c.post(f"/api/actions/{actions('github_pr')[0][0]}/approve")
    assert r.status_code == 409 and actions("slack_dm") == []


# --- limits -----------------------------------------------------------------------------------------------------

def test_both_proposals_count_toward_the_daily_limit(client_as, world, monkeypatch):
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 2)
    result = run()
    assert (result.created, result.tasks) == (1, 1)  # the fix + the task = 2
    assert len(actions()) == 2
    execute("DELETE FROM assistant_seen WHERE ref LIKE 'file:%'")
    assert approve(client_as, actions("github_pr")[0][0]).status_code == 200
    assert actions("slack_dm") == []  # 2 of 2 today: no third suggestion


def test_daily_limit_reached_by_the_fix_leaves_no_jira_suggestion(world, monkeypatch):
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 1)
    result = run()
    assert (result.created, result.tasks) == (1, 0)


def test_dm_suggestion_counts_toward_the_daily_limit(client_as, world, monkeypatch):
    monkeypatch.setattr(settings, "ASSISTANT_JIRA_PROJECT", "")
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 2)
    assert open_pr(client_as, world).status_code == 200
    assert len(actions("slack_dm")) == 1  # the fix (done) + the message = 2
    assert len(actions()) == 2


# --- K4: no AI, no masked content ---------------------------------------------------------------------------------

def test_k4_the_followups_never_call_the_ai(client_as, world, monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("the AI was called by an assistant follow-up")
    run()  # (the code fix itself uses the fake AI once)
    execute("DELETE FROM actions WHERE kind = 'jira_task'")
    execute("DELETE FROM assistant_seen WHERE ref LIKE 'task:%'")
    monkeypatch.setattr(ai, "ask", refuse)
    c = connect(settings.DATABASE_PATH)
    try:
        assert followups.suggest_jira_task(c, trigger_ref=TRIGGER, report_text=REPORT, person_id=person_id("ayse"),
                                           now=NOW) is True
        assert followups.suggest_slack_dm_after_pr(
            c, store.get_action(c, actions("github_pr")[0][0]), "PR #12", NOW) is True
    finally:
        c.close()
    assert rows("SELECT count(*) FROM ai_calls") == [(1,)]  # only the one of the code fix


def test_k4_the_task_run_counts_exactly_one_ai_call(world):
    assert run().ai_calls == 1 and len(world.ai.calls) == 1


@pytest.mark.parametrize("text", [
    "Refunds fail with [REDACTED] when the amount is 0",
    "PERSON_1 reports that refunds fail with a 500 error",
    "Mail EMAIL_1 about the failing refunds",
    "<@U0CAKNQPNKD> refunds fail",
    "",
    "   \n  ",
    ". . .",
])
def test_k4_masked_or_unusable_text_makes_no_title(text):
    assert followups.task_title(text) is None


def test_k4_secret_in_the_first_sentence_makes_no_title():
    assert followups.task_title("Refunds fail, key " + "AK" + "IA" + "IOSFODNN7EXAMPLE is set") is None


def test_k4_a_masked_report_gets_no_jira_task_but_the_rest_is_unchanged(world):
    execute("UPDATE messages SET clean_text = 'Refunds fail with a 500 error, token [REDACTED] used. Please look'")
    result = run()
    assert result.tasks == 0 and jira_tasks() == []


def test_k4_the_dm_text_has_no_masked_content(client_as, world):
    execute("UPDATE github_repos SET name = 'pay[REDACTED]'")
    assert open_pr(client_as, world).status_code == 200
    # the repository name comes from the stored suggestion; a masked name makes no message
    assert all("REDACTED" not in a[5]["text"] for a in actions("slack_dm"))


# --- K5: the approval flow ------------------------------------------------------------------------------------------

def test_k5_nothing_is_written_without_approval(world):
    run()
    assert actions("jira_task") and writes(world.jira) == [] and world.slack.calls == []
    assert world.github.writes == []


def test_k5_approving_the_task_creates_the_issue_for_the_person(client_as, world):
    run()
    (action_id, *_), = jira_tasks()
    r = approve(client_as, action_id)
    assert r.status_code == 200, r.text
    assert r.json()["action"]["status"] == "done" and r.json()["action"]["result"]["ref"].startswith("DEV-")
    assert len(world.jira.created) == 1
    fields = world.jira.created[0]
    assert fields["project"] == {"id": "10001"} and fields["summary"] == REPORT
    assert fields["assignee"] == {"accountId": "acc-ayse"}


def test_k5_the_recheck_refuses_when_the_project_became_blocked(client_as, world, monkeypatch):
    run()
    (action_id, *_), = jira_tasks()
    monkeypatch.setattr(settings, "BLOCKED_JIRA_PROJECTS", ["10001"])
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["code"] == "ACTION_STALE"
    assert world.jira.created == [] and writes(world.jira) == []
    assert rows("SELECT status, error_code FROM actions WHERE kind = 'jira_task'") == [("failed", r.json()["error"]["reason"])]


def test_k5_the_recheck_refuses_when_the_person_lost_the_project(client_as, world):
    run()
    (action_id, *_), = jira_tasks()
    execute("DELETE FROM jira_project_access WHERE account_id = 'acc-ayse' AND project_id = '10001'")
    r = approve(client_as, action_id)
    assert r.status_code == 409 and world.jira.created == []


def test_k5_only_the_person_can_approve_and_not_twice(client_as, world):
    run()
    (action_id, *_), = jira_tasks()
    assert approve(client_as, action_id, who="ali").status_code == 404
    assert approve(client_as, action_id).status_code == 200
    assert approve(client_as, action_id).status_code == 409
    assert len(world.jira.created) == 1


def test_k5_snooze_and_dismiss_work_like_any_assistant_action(client_as, world):
    run()
    (action_id, *_), = jira_tasks()
    assert client_as("ayse").post(f"/api/actions/{action_id}/cancel", json={"reason": "not_now"}).status_code == 204
    assert rows("SELECT status FROM actions WHERE kind = 'jira_task'") == [("snoozed",)]
    assert world.jira.created == []


def test_k5_approving_the_message_sends_the_dm_through_the_recheck(client_as, world):
    assert open_pr(client_as, world).status_code == 200
    (action_id, *_), = actions("slack_dm")
    r = approve(client_as, action_id)
    assert r.status_code == 200, r.text
    assert [(e, b.get("users") or b.get("text")) for e, b in world.slack.calls] == [
        ("conversations.open", "U0CAKNQPNKD"),
        ("chat.postMessage", "Message from ayse via Agent Stack: PR #12 for the payments fix is open."),
    ]


def test_k5_the_message_recheck_refuses_when_the_recipient_is_unlinked(client_as, world):
    assert open_pr(client_as, world).status_code == 200
    (action_id, *_), = actions("slack_dm")
    execute("DELETE FROM linked_accounts WHERE source = 'slack' AND person_id = ?", (person_id("admin_linked"),))
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["reason"] == "RECIPIENT_NOT_LINKED"
    assert world.slack.calls == []


def test_k5_the_message_recheck_refuses_when_the_text_holds_a_secret(client_as, world):
    assert open_pr(client_as, world).status_code == 200
    (action_id, *_), = actions("slack_dm")
    execute("UPDATE actions SET payload = json_set(payload, '$.text', ?)", ("Message from ayse via Agent Stack: " + "AK" + "IA" + "IOSFODNN7EXAMPLE",))
    r = approve(client_as, action_id)
    assert r.status_code == 409 and world.slack.calls == []


def test_k5_a_failure_of_the_followup_never_changes_the_approval(client_as, world, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("secret detail")
    monkeypatch.setattr(followups, "suggest_slack_dm_after_pr", boom)
    assert open_pr(client_as, world).status_code == 200
    assert rows("SELECT status FROM actions WHERE kind = 'github_pr'") == [("done",)]


def test_no_text_in_the_audit_log_or_the_server_log(world, caplog):
    run()
    blob = json.dumps(rows("SELECT * FROM audit_events"), default=str) + caplog.text
    assert REPORT not in blob


def test_card_title_of_an_assistant_jira_task_differs_from_a_command_one(client_as, world):
    from app.actions import checks
    assert checks.card_title("jira_task", "assistant") == "Create a Jira task for this bug and assign it to you?"
    assert checks.card_title("jira_task", "command") == "Add this task to Jira?"
    assert checks.card_title("slack_dm", "assistant") == "Send this Slack message?"
    run()
    (action_id, *_), = jira_tasks()
    listed = client_as("ayse").get("/api/actions?status=all").json()["actions"]
    # the list endpoint (GET /api/actions) uses the same title (expiry uses the real clock: read through the view)
    from app.actions import api as action_api
    c = connect(settings.DATABASE_PATH)
    try:
        view = action_api.action_view(store.get_action(c, action_id))
    finally:
        c.close()
    assert view.title == "Create a Jira task for this bug and assign it to you?"
    assert isinstance(listed, list)
