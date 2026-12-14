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
