"""S6-07 own tests: the repo map keeps its last good lines on an error; the ready questions; reason codes have texts."""
import re
from pathlib import Path

from app import settings
from app.assistant import code_fix, notifications
from app.database.schema import connect
from app.repo_map import admin as map_admin
from app.actions import github_pr

REPO = "9001"


def test_map_error_status_keeps_the_last_good_lines():
    conn = connect(settings.DATABASE_PATH)
    try:
        with conn:
            conn.execute(
                "INSERT INTO github_repos (repo_id, full_name, name, status, map_status) "
                "VALUES (?, 'org/demo', 'demo', 'allowed', 'error')", (REPO,))
            conn.execute(
                "INSERT INTO repo_map (repo_id, path, line, updated_at) VALUES (?, 'src/', 'Source code.', "
                "'2026-12-01T09:00:00+00:00')", (REPO,))
        body = map_admin.get_map(conn, REPO)
    finally:
        conn.close()
    assert body["map_status"] == "error"
    assert [line["path"] for line in body["lines"]] == ["src/"]


def test_ready_questions_use_the_new_sentences():
    assert notifications.notification_question(
        "mentioned", channel_name="dev", author="Deniz") == "#dev What did Deniz write to me?"
    assert notifications.notification_question(
        "task_assigned", project_key="DEV", item_key="DEV-7") == "@DEV Summarize DEV-7 and tell me what I need to do."


def test_every_github_reason_code_has_a_text_in_the_activity_log():
    explain = (Path(__file__).resolve().parents[2] / "web" / "src" / "explain.js").read_text(encoding="utf-8")
    codes = {code_fix.DAILY_LIMIT, code_fix.SAME_FILE_RECENT, code_fix.AI_ERROR, code_fix.BAD_AI_OUTPUT,
             code_fix.PATCH_NOT_APPLICABLE, code_fix.RISKY_CHANGE, github_pr.NO_GITHUB_ACCOUNT,
             github_pr.REPO_NOT_ALLOWED, github_pr.NO_WRITE_PERMISSION, github_pr.FILE_CHANGED,
             "MAP_LINE_REFUSED", "GITHUB_ERROR", "SOME_REPOS_FAILED"}
    for code in codes:
        assert re.search(rf"^  {code}: \{{", explain, re.MULTILINE), code


# --- S6-K30: the mention carries the message -----------------------------------------------------------------

from datetime import datetime, timedelta, timezone  # noqa: E402

import pytest  # noqa: E402

from tests.s6_06_impl_helpers import ALI_SLACK, DENIZ_SLACK, DEV, execute, person_id  # noqa: E402

_NOW = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def _jira(monkeypatch, fixture_accounts):
    monkeypatch.setattr(settings, "ALLOWED_JIRA_PROJECTS", ["10001"])


def _feed_items(text):
    execute(
        "INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text, is_suspicious, detector_score, "
        "detector_rule_hit, detector_version) VALUES (?, '1712345678.000100', ?, ?, ?, 0, 0.1, NULL, NULL)",
        (DEV, DENIZ_SLACK, (_NOW - timedelta(minutes=5)).isoformat(), text),
    )
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, assignee_id) "
        "VALUES ('10001', 'DEV-101', 'issue', 'acc-mert', ?, 'Fix it', 'acc-ali')", (_NOW.isoformat(),))
    conn = connect(settings.DATABASE_PATH)
    try:
        notifications.generate_notifications(conn, _NOW)
        return {n["kind"]: n for n in notifications.feed_for(conn, person_id("ali"), _NOW)["notifications"]}
    finally:
        conn.close()


def test_mention_text_is_resolved_stripped_and_task_text_is_null(_jira):
    items = _feed_items(f"  <@{ALI_SLACK}> please look at the plan [REDACTED]  ")
    text = items["mentioned"]["text"]
    assert text.startswith("@") and "<@" not in text and text.endswith("please look at the plan [REDACTED]")
    assert items["task_assigned"]["text"] is None
    assert items["mentioned"]["label"] == "Deniz Aydın mentioned you in #dev"


def test_mention_text_is_cut_at_the_maximum(_jira):
    items = _feed_items(f"<@{ALI_SLACK}> " + "x" * 3000)
    text = items["mentioned"]["text"]
    assert len(text) == notifications.NOTIFICATION_TEXT_MAX + 1 and text.endswith("…")
