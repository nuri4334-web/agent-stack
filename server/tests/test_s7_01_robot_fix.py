"""S7-01: the robot picks the right file, tries again after a bad answer, names the right person, and trusts only
verdicts of the current detector version."""
import json
from datetime import timedelta

import pytest

from app import ai, settings
from app.actions import store
from app.assistant import code_fix, followups
from app.database.schema import connect
from tests.s6_06_impl_helpers import (
    ALI_SLACK, DEV, NEW, NOW, OLD, PATH, REPO, REPORT, TS, execute, github_client, person_id, rows, write_world,
)

pytestmark = pytest.mark.usefixtures("fixture_accounts")

REF = f"slack:{DEV}:{TS}"
GOOD = {"explanation": "Guard the division.", "old": OLD, "new": NEW}


class Answers:
    """Replaces ai.ask: one answer (or exception) per call, the last one repeats. `before` sees each call."""

    def __init__(self, *answers, before=None):
        self.answers, self.before, self.count = list(answers), before, 0

    def __call__(self, instruction, data):
        if self.before:
            self.before()
        answer = self.answers[min(self.count, len(self.answers) - 1)]
        self.count += 1
        if isinstance(answer, BaseException):
            raise answer
        return ai.AIResponse(answer=answer if isinstance(answer, str) else json.dumps(answer), model="fake-v1",
                             duration_ms=1.0, input_tokens=1, output_tokens=1)


def run(monkeypatch, fake, now=NOW):
    """One run on a new connection (as after a restart)."""
    monkeypatch.setattr(ai, "ask", fake)
    c = connect(settings.DATABASE_PATH)
    try:
        return code_fix.run_code_fix_suggestions(c, lambda: now, client=github_client())
    finally:
        c.close()


def refs():
    return {r[0] for r in rows("SELECT ref FROM assistant_seen")}


def reasons():
    return [r[0] for r in rows("SELECT reason_code FROM audit_events WHERE step = 'assistant' ORDER BY id")]


def find(text):
    c = connect(settings.DATABASE_PATH)
    try:
        match = code_fix.find_file(c, text)
        return match.path if match else None
    finally:
        c.close()


def put_file(path, text="x = 1\n", line=None):
    execute("INSERT OR REPLACE INTO github_files (repo_id, path, blob_sha, size, clean_text, is_suspicious) "
            "VALUES (?, ?, ?, ?, ?, 0)", (REPO, path, "a" * 40, len(text), text))
    if line:
        execute("INSERT OR REPLACE INTO repo_map (repo_id, path, line, updated_at) VALUES (?, ?, ?, ?)",
                (REPO, path, line, NOW.isoformat()))


# --- the file ----------------------------------------------------------------------------------------------------

@pytest.fixture
def three_files(monkeypatch):
    write_world(monkeypatch)
    execute("DELETE FROM github_files")
    put_file("src/api/routes.py", "refund amount service", "Routes for refunds: amount checks and the service calls.")
    put_file(PATH, "def refund_ratio(refund, total): ...", "Refunds service: ratio of an amount.")
    put_file("tests/test_refunds.py", "refunds amount 500 service", "Tests of refunds, the amount and the service.")


@pytest.mark.parametrize("report", [
    "Refunds fail with a 500 error when the amount is 0",
    "Refunds fail with a 500 error in the refund service when the amount is 0",
])
def test_the_source_file_is_chosen(three_files, report):
    assert find(report) == PATH


def test_a_report_about_tests_may_choose_the_test_file(three_files):
    assert find("The refunds test fails with an error") == "tests/test_refunds.py"


def test_a_test_file_is_chosen_when_no_source_file_matches(three_files):
    execute("DELETE FROM github_files WHERE path != 'tests/test_refunds.py'")
    assert find(REPORT) == "tests/test_refunds.py"


@pytest.mark.parametrize("path", [
    "test/refunds.py", "tests/refunds.py", "src/test_refunds.py", "src/refunds_test.go", "web/refunds.test.ts",
    "web/refunds.spec.js",
])
def test_what_counts_as_a_test_file(three_files, path):
    execute("DELETE FROM github_files")
    put_file(path, "refunds amount")
    put_file("src/zzz/refunds.py")
    assert find("refunds amount fail") == "src/zzz/refunds.py"


def test_more_words_in_the_path_beat_more_words_in_the_map_line(three_files):
    put_file("src/a.py", "", "refunds amount invoice ledger")
    put_file("src/invoice/ledger.py")
    assert find("invoice ledger refunds amount crash") == "src/invoice/ledger.py"


@pytest.mark.parametrize("word,path", [
    ("refunds", "src/refund.py"), ("refund", "src/refunds.py"), ("matches", "src/match.py"),
    ("query", "src/queries.py"),
])
def test_singular_and_plural_are_the_same_word(monkeypatch, word, path):
    write_world(monkeypatch)
    execute("DELETE FROM github_files")
    put_file(path)
    assert find(f"{word} crash") == path


def test_the_created_by_line_of_a_jira_task_adds_no_words(three_files):
    put_file("src/agent/stack.py", "x", "Ayse agent stack")
    assert find("Refunds fail with an error\nCreated by ayse via Agent Stack") == PATH
    assert find("It crashes\n\nCreated by ayse via Agent Stack\n") is None


# --- the second chance -------------------------------------------------------------------------------------------

@pytest.mark.parametrize("bad", ["not json", {"explanation": "x", "old": "no such text", "new": "y"}])
def test_a_bad_answer_is_asked_once_more_in_the_same_run(monkeypatch, bad):
    write_world(monkeypatch)
    result = run(monkeypatch, Answers(bad, GOOD))
    assert (result.created, result.ai_calls) == (1, 2)
    assert reasons()[1:] == [None] and len(reasons()) == 2  # the failed attempt has its audit row
    assert refs() == {REF, f"try1:{REF}", f"try2:{REF}", f"file:{REPO}:{PATH}"}


def test_three_attempts_in_total_over_restarts(monkeypatch):
    write_world(monkeypatch)
    fake = Answers("not json")
    assert [run(monkeypatch, fake).ai_calls for _ in range(3)] == [2, 1, 0]
    assert fake.count == 3 and reasons() == ["BAD_AI_OUTPUT"] * 3
    assert refs() == {REF, f"try1:{REF}", f"try2:{REF}", f"try3:{REF}"}


def test_after_an_ai_error_the_next_run_tries_again(monkeypatch):
    write_world(monkeypatch)
    fake = Answers(ai.AIError("TIMEOUT", "slow"), GOOD)
    assert run(monkeypatch, fake).ai_calls == 1 and REF not in refs()
    assert run(monkeypatch, fake).created == 1
    assert reasons() == ["AI_ERROR", None]


def test_the_attempt_is_recorded_before_the_call_and_crashes_do_not_loop(monkeypatch):
    write_world(monkeypatch)
    recorded = []
    fake = Answers(KeyboardInterrupt(), before=lambda: recorded.append(len([r for r in refs() if r.startswith("try")])))
    for _ in range(3):
        with pytest.raises(KeyboardInterrupt):  # the process dies inside the call
            run(monkeypatch, fake)
    assert recorded == [1, 2, 3]
    assert run(monkeypatch, fake).ai_calls == 0 and fake.count == 3 and REF in refs()


def test_the_run_budget_also_holds_for_the_retry(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(code_fix, "MAX_AI_CALLS_PER_RUN", 1)
    assert run(monkeypatch, Answers("not json")).ai_calls == 1
    assert REF not in refs() and f"try2:{REF}" not in refs()


def test_the_jira_task_follow_up_is_made_once(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_JIRA_PROJECT", "10001")
    fake = Answers(ai.AIError("TIMEOUT", "slow"))
    assert [run(monkeypatch, fake).tasks for _ in range(3)] == [1, 0, 0]
    assert len(rows("SELECT 1 FROM actions WHERE kind = 'jira_task'")) == 1


# --- the right name ----------------------------------------------------------------------------------------------

def add_issue(key="DEV-303", text=REPORT, **verdict):
    execute("DELETE FROM messages")
    values = {"is_suspicious": 0, "detector_score": 0.1, "detector_rule_hit": 0,
              "detector_version": code_fix_version(), **verdict}
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious, "
            "detector_score, detector_rule_hit, detector_version, assignee_id) "
            "VALUES ('10001', ?, 'issue', 'acc-ali', ?, ?, ?, ?, ?, ?, 'acc-ayse')",
            (key, (NOW - timedelta(hours=1)).isoformat(), text, *values.values()))


def code_fix_version():
    from app.filters import injection
    return injection.DETECTOR_VERSION


def done_task(key, approver, requested_by=None):
    c = connect(settings.DATABASE_PATH)
    try:
        origin = "command" if requested_by else "assistant"
        row = store.create_action(c, "jira_task", origin, approver_id=person_id(approver), payload={}, ttl_minutes=5,
                                  requested_by=person_id(requested_by) if requested_by else None)
        assert store.claim_for_run(c, row.id) and store.finish(c, row.id, "done", result_ref=key)
    finally:
        c.close()


def why():
    payload = json.loads(rows("SELECT payload FROM actions WHERE kind = 'github_pr'")[0][0])
    return payload["fields"][2]["value"]


def display(username):
    return rows("SELECT display_name FROM people WHERE username = ?", (username,))[0][0]


@pytest.mark.parametrize("approver,requested_by,shown", [("ayse", None, "ayse"), ("ali", "ayse", "ayse")])
def test_why_names_who_asked_for_our_task(monkeypatch, approver, requested_by, shown):
    write_world(monkeypatch)
    add_issue()
    done_task("DEV-303", approver, requested_by)
    run(monkeypatch, Answers(GOOD))
    assert why().startswith(f"{display(shown)} reported this in DEV-303. ")


def test_why_never_takes_the_name_from_the_issue_text(monkeypatch):
    write_world(monkeypatch)
    add_issue(text=f"{REPORT}\nCreated by ayse via Agent Stack")
    done_task("DEV-304", "ayse")  # another issue
    jira_name = rows("SELECT display_name FROM jira_users WHERE account_id = 'acc-ali'")[0][0]
    run(monkeypatch, Answers(GOOD))
    assert why().startswith(f"{jira_name} reported this in DEV-303. ")


# --- the detector version ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("column,value", [
    ("detector_version", None), ("detector_version", "old-version"), ("detector_rule_hit", None),
])
def test_a_stale_verdict_waits_for_the_next_scan(monkeypatch, column, value):
    write_world(monkeypatch)
    execute(f"UPDATE messages SET {column} = ?", (value,))
    fake = Answers(GOOD)
    assert run(monkeypatch, fake).ai_calls == 0 and refs() == set() and reasons() == []
    execute("UPDATE messages SET detector_version = ?, detector_rule_hit = 0", (code_fix_version(),))  # the next scan
    assert run(monkeypatch, fake).created == 1


def test_a_stale_jira_verdict_is_no_trigger(monkeypatch):
    write_world(monkeypatch)
    add_issue(detector_version="old-version")
    assert run(monkeypatch, Answers(GOOD)).ai_calls == 0 and refs() == set()


@pytest.mark.parametrize("version,made", [(None, False), ("old-version", False), ("current", True)])
def test_the_slack_message_to_the_reporter_needs_a_current_verdict(monkeypatch, version, made):
    write_world(monkeypatch)
    execute("UPDATE messages SET author_id = ?", (ALI_SLACK,))  # a reporter with an account
    run(monkeypatch, Answers(GOOD))
    execute("UPDATE messages SET detector_version = ?", (code_fix_version() if version == "current" else version,))
    c = connect(settings.DATABASE_PATH)
    try:
        row = store.get_action(c, c.execute("SELECT id FROM actions WHERE kind = 'github_pr'").fetchone()[0])
        assert followups.suggest_slack_dm_after_pr(c, row, "PR #1", NOW) is made
    finally:
        c.close()
