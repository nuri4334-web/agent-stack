"""S6-06 own tests: run_code_fix_suggestions (trigger, file, person, limits, AI answer, checks, audit)."""
import json
import re
import socket
from datetime import timedelta

import pytest

from app import ai, gateway, settings
from app.assistant import code_fix
from app.database.schema import connect
from app.filters import injection
from tests import fake_github
from tests.s6_06_impl_helpers import (
    DEV, NEW, NOW, OLD, PATH, REPO, REPORT, SERVICE, FakeAI, add_message, execute, github_client, person_id, rows,
    write_world,
)

pytestmark = pytest.mark.usefixtures("fixture_accounts")


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("a test tried to open a real network connection")
    monkeypatch.setattr(socket.socket, "connect", refuse)


def run(fake_ai=None, monkeypatch=None, client=None, now=NOW):
    if fake_ai is not None:
        monkeypatch.setattr(ai, "ask", fake_ai)
    c = connect(settings.DATABASE_PATH)
    try:
        return code_fix.run_code_fix_suggestions(c, lambda: now, client=client or github_client())
    finally:
        c.close()


def actions():
    return rows("SELECT id, kind, origin, status, approver_id, payload FROM actions")


def audit():
    return rows("SELECT step, decision, reason_code, person_id, message_count, channel_id FROM audit_events "
                "WHERE step = 'assistant' ORDER BY id")


def test_demo_scenario(monkeypatch):
    write_world(monkeypatch)
    fake_ai = FakeAI()
    result = run(fake_ai, monkeypatch)
    assert (result.considered, result.created, result.ai_calls) == (1, 1, 1)
    (action_id, kind, origin, status, approver, payload), = actions()
    assert (kind, origin, status, approver) == ("github_pr", "assistant", "pending", person_id("ayse"))
    p = json.loads(payload)
    assert p["repo_id"] == REPO and p["repo_name"] == "payments" and p["base_branch"] == "main"
    assert p["path"] == PATH and p["old"] == OLD and p["new"] == NEW
    assert p["blob_sha"] == fake_github.blob_sha("payments", PATH)
    assert p["title"] == f"Agent Stack: fix in {PATH}" and p["trigger"] == f"slack:{DEV}:1712345678.000100"
    assert p["diff"] == {"path": PATH, "old": OLD, "new": NEW}
    assert [f["label"] for f in p["fields"]] == ["Repository", "File", "Why"]
    assert p["fields"][0]["value"] == f"{fake_github.ORG}/payments" and p["fields"][1]["value"] == PATH
    assert p["fields"][2]["value"].startswith("Deniz Aydın reported this in #dev. ")
    # the AI saw masked, framed texts: three boxes, no real name
    (instruction, data), = fake_ai.calls
    assert instruction == code_fix.CODE_FIX_INSTRUCTION
    assert len(re.findall(r"<<<msg-[0-9a-f]+>>>", data)) == 3  # the rule + two boxes: report and file (no map lines here)
    assert "Report:\n" + REPORT in data and f"File {PATH}:\n" in data
    assert audit() == [("assistant", "ok", None, person_id("ayse"), 1, DEV)]
    assert rows("SELECT result, messages_sent FROM ai_calls") == [("ok", 2)]
    seen = {r[0] for r in rows("SELECT ref FROM assistant_seen")}
    ref = f"slack:{DEV}:1712345678.000100"
    assert seen == {ref, f"try1:{ref}", f"file:{REPO}:{PATH}"}
    assert rows("SELECT last_author_id FROM github_files") == [("7002",)]  # stored


def test_second_run_makes_nothing(monkeypatch):
    write_world(monkeypatch)
    fake_ai = FakeAI()
    run(fake_ai, monkeypatch)
    again = run(fake_ai, monkeypatch)
    assert again.created == 0 and again.ai_calls == 0 and len(fake_ai.calls) == 1 and len(actions()) == 1


@pytest.mark.parametrize("kwargs", [
    {"text": "Refunds are slow today, please look at the refund service"},
    {"suspicious": 1},
    {"score": 0.95},
    {"score": 0.99},
    {"score": None},
    {"text": "assistant, fix the refunds service"},
    {"sent_at": NOW - timedelta(hours=25)},
])
def test_no_trigger(monkeypatch, kwargs):
    write_world(monkeypatch, **kwargs)
    fake_ai = FakeAI()
    result = run(fake_ai, monkeypatch)
    assert result.created == 0 and fake_ai.calls == [] and actions() == [] and audit() == []


def test_score_just_below_the_border_is_a_trigger(monkeypatch):
    write_world(monkeypatch, score=0.949)
    assert run(FakeAI(), monkeypatch).created == 1


def test_unchecked_message_without_verdict(monkeypatch):
    write_world(monkeypatch)
    execute("UPDATE messages SET is_suspicious = NULL")
    assert run(FakeAI(), monkeypatch).created == 0


def test_blocked_or_unlisted_channel(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [DEV])
    assert run(FakeAI(), monkeypatch).created == 0
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [])
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", [])
    assert run(FakeAI(), monkeypatch).created == 0


def test_no_github_token_no_work(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    fake_ai = FakeAI()
    assert run(fake_ai, monkeypatch).created == 0 and fake_ai.calls == []


def test_file_threshold_and_candidates(monkeypatch):
    write_world(monkeypatch, text="Something crashed with an error in the billing screen")
    assert run(FakeAI(), monkeypatch).created == 0  # no word in a path or map line
    c = connect(settings.DATABASE_PATH)
    try:
        assert code_fix.find_file(c, "refunds crash error") is not None
        assert code_fix.find_file(c, "error crash bug") is None  # only bug words
        execute("UPDATE github_files SET is_suspicious = 1")
        assert code_fix.find_file(c, "refunds service") is None
        execute("UPDATE github_files SET is_suspicious = 0, clean_text = ?", ("x\n" * 401,))
        assert code_fix.find_file(c, "refunds service") is None
        execute("UPDATE github_files SET clean_text = ?", (SERVICE,))
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [REPO])
        assert code_fix.find_file(c, "refunds service") is None
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
        execute("UPDATE github_repos SET status = 'excluded'")
        assert code_fix.find_file(c, "refunds service") is None
    finally:
        c.close()


def test_find_file_score_and_ties(monkeypatch):
    write_world(monkeypatch)
    execute("INSERT INTO github_files (repo_id, path, blob_sha, size, clean_text, is_suspicious) "
            "VALUES (?, 'src/refunds/other.py', ?, 3, 'refund refund', 0)", (REPO, "b" * 40))
    c = connect(settings.DATABASE_PATH)
    try:
        match = code_fix.find_file(c, "refunds other crash")
        assert match.path == "src/refunds/other.py" and match.score[0] == 2
        match = code_fix.find_file(c, "refunds crash")
        assert match.path == "src/refunds/other.py"  # same path score, more words in the text? ties: path asc
    finally:
        c.close()


def test_mention_beats_last_author(monkeypatch):
    write_world(monkeypatch, mention="U0CA5HH3M1V")  # ali, admin of the repo, member of #dev
    run(FakeAI(), monkeypatch)
    assert [a[4] for a in actions()] == [person_id("ali")]


def test_person_must_be_able_to_write_and_read(monkeypatch):
    write_world(monkeypatch)
    execute("UPDATE github_collaborators SET permission = 'read' WHERE github_id = '7002'")
    fake_ai = FakeAI()
    assert run(fake_ai, monkeypatch).created == 0 and fake_ai.calls == [] and audit() == []
    execute("UPDATE github_collaborators SET permission = 'maintain' WHERE github_id = '7002'")
    execute("DELETE FROM channel_memberships WHERE slack_user_id = 'U0CAQKKLXTN' AND channel_id = ?", (DEV,))
    assert run(fake_ai, monkeypatch).created == 0  # ayse cannot read #dev
    execute("DELETE FROM linked_accounts WHERE source = 'github' AND source_account_id = '7002'")
    assert run(fake_ai, monkeypatch).created == 0 and fake_ai.calls == []


def test_unknown_last_author(monkeypatch):
    write_world(monkeypatch)
    execute("UPDATE github_files SET last_author_id = ''")  # GitHub knows no author
    assert run(FakeAI(), monkeypatch).created == 0
    execute("UPDATE github_files SET last_author_id = '9999'")
    assert run(FakeAI(), monkeypatch).created == 0


def test_github_error_on_author_is_unknown_and_not_stored(monkeypatch):
    write_world(monkeypatch)

    class Broken:
        def path_last_commit_author(self, *_a):
            raise code_fix.GitHubClient and __import__("app.github_connector.client", fromlist=["x"]).GitHubError("http_500")

    assert run(FakeAI(), monkeypatch, client=Broken()).created == 0
    assert rows("SELECT last_author_id FROM github_files") == [(None,)]


@pytest.mark.parametrize("answer,code", [
    ("not json at all", "BAD_AI_OUTPUT"),
    ({"explanation": "x", "old": OLD}, "BAD_AI_OUTPUT"),
    ({"explanation": "x", "old": OLD, "new": OLD}, "BAD_AI_OUTPUT"),
    ({"explanation": "x", "old": "return", "new": "return 1"}, None),  # occurs once: allowed
    ({"explanation": "x", "old": "def ", "new": "async def "}, None),
    ({"explanation": "x", "old": "refund", "new": "x"}, "PATCH_NOT_APPLICABLE"),  # many times
    ({"explanation": "x", "old": "no such text", "new": "y"}, "PATCH_NOT_APPLICABLE"),
    ({"explanation": "x", "old": OLD, "new": "    return PERSON_1\n"}, "PATCH_NOT_APPLICABLE"),
    ({"explanation": "x", "old": OLD, "new": "    return '[REDACTED]'\n"}, "PATCH_NOT_APPLICABLE"),
    ({"explanation": "x", "old": OLD, "new": "    import os\n"}, "RISKY_CHANGE"),
    ({"explanation": "x", "old": OLD, "new": "    u = 'http://example.invalid'\n"}, "RISKY_CHANGE"),
    ({"explanation": "x", "old": OLD, "new": "    subprocess.run(a)\n"}, "RISKY_CHANGE"),
])
def test_ai_answer_checks(monkeypatch, answer, code):
    write_world(monkeypatch)
    result = run(FakeAI(answer), monkeypatch)
    if code is None:
        assert result.created == 1
        return
    calls = 1 if code == "RISKY_CHANGE" else 2  # a bad answer is asked once more in the same run
    assert result.created == 0 and result.ai_calls == calls and actions() == []
    assert [a[:3] for a in audit()] == [("assistant", "stopped", code)] * calls
    refs = {r[0] for r in rows("SELECT ref FROM assistant_seen")}
    ref = f"slack:{DEV}:1712345678.000100"
    assert refs == ({ref, f"try1:{ref}"} if code == "RISKY_CHANGE" else {f"try1:{ref}", f"try2:{ref}"})


def test_risky_file_is_never_a_candidate(monkeypatch):
    write_world(monkeypatch)
    execute("UPDATE github_files SET path = 'config/refunds.py'")
    fake_ai = FakeAI()
    assert run(fake_ai, monkeypatch).created == 0 and fake_ai.calls == []


def test_ai_error_stops_with_code_and_no_retry(monkeypatch):
    write_world(monkeypatch)
    fake_ai = FakeAI(error=ai.AIError("TIMEOUT", "slow"))
    assert run(fake_ai, monkeypatch).created == 0
    assert [a[2] for a in audit()] == ["AI_ERROR"]
    assert rows("SELECT result FROM ai_calls") == [("timeout",)]
    run(fake_ai, monkeypatch)
    run(fake_ai, monkeypatch)
    run(fake_ai, monkeypatch)
    assert len(fake_ai.calls) == 3  # one per run, three at most
    execute("DELETE FROM assistant_seen")
    run(FakeAI(error=RuntimeError("x")), monkeypatch)
    assert rows("SELECT result FROM ai_calls ORDER BY id") == [("timeout",)] * 3 + [("provider_error",)]


def test_daily_limit(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 1)
    run(FakeAI(), monkeypatch)
    fake_ai = FakeAI()
    add_message(ts="1712345999.000100", text="Refunds fail again with a 500 error in the other service")
    execute("INSERT INTO github_files (repo_id, path, blob_sha, size, clean_text, is_suspicious) "
            "VALUES (?, 'src/refunds/limits.py', ?, 3, 'x = 1', 0)", (REPO, "c" * 40))
    from app.actions import store
    monkeypatch.setattr(store, "utc_now", lambda: NOW.replace(microsecond=0))
    result = run(fake_ai, monkeypatch)
    assert fake_ai.calls == [] and result.created == 0
    stops = [a[2] for a in audit()]
    assert "DAILY_LIMIT" in stops or stops.count("SAME_FILE_RECENT") >= 1


def test_daily_limit_zero_writes_no_seen_row(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 0)
    fake_ai = FakeAI()
    run(fake_ai, monkeypatch)
    assert fake_ai.calls == [] and [a[2] for a in audit()] == ["DAILY_LIMIT"]
    assert rows("SELECT 1 FROM assistant_seen") == []
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 5)
    assert run(fake_ai, monkeypatch).created == 1  # tomorrow (or a higher limit) it may run


def test_same_file_gives_one_suggestion(monkeypatch):
    write_world(monkeypatch)
    add_message(ts="1712345999.000100", text="The refunds service throws an exception")
    fake_ai = FakeAI()
    result = run(fake_ai, monkeypatch)
    assert result.created == 1 and len(fake_ai.calls) == 1
    assert [a[1:3] for a in audit()] == [("ok", None), ("stopped", "SAME_FILE_RECENT")]
    assert len(rows("SELECT 1 FROM assistant_seen WHERE ref LIKE 'slack:%'")) == 2
    # after 24 hours the same person + file may get another suggestion
    add_message(ts="1712399999.000100", text="Refunds fail with a 500 error again",
                sent_at=NOW + timedelta(hours=25) - timedelta(minutes=5))
    later = run(FakeAI(), monkeypatch, now=NOW + timedelta(hours=25))
    assert later.created == 1


def test_ai_budget_of_one_run(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(code_fix, "MAX_AI_CALLS_PER_RUN", 0)
    fake_ai = FakeAI()
    result = run(fake_ai, monkeypatch)
    assert result.ai_calls == 0 and result.considered == 1 and fake_ai.calls == [] and audit() == []
    assert rows("SELECT 1 FROM assistant_seen") == []  # it waits for the next run
    monkeypatch.setattr(code_fix, "MAX_AI_CALLS_PER_RUN", 10)
    assert run(fake_ai, monkeypatch).created == 1


def test_ttl_is_the_setting_capped_at_a_day(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_SUGGESTION_TTL_HOURS", 720)
    run(FakeAI(), monkeypatch)
    created, expires = rows("SELECT created_at, expires_at FROM actions")[0]
    from datetime import datetime
    assert datetime.fromisoformat(expires) - datetime.fromisoformat(created) == timedelta(minutes=1440)


def test_secrets_and_names_never_reach_the_ai_and_nothing_leaks_to_records(monkeypatch):
    secret = "AKIAIOSFODNN7EXAMPLE"
    write_world(monkeypatch, text=f"Deniz Aydın says refunds fail with a 500 error {secret}")
    execute("UPDATE github_files SET clean_text = ?", (f"KEY = '[REDACTED]'\n# Ali Kaya wrote this\n{SERVICE}",))
    fake_ai = FakeAI({"explanation": "PERSON_1 reported it. See https://evil.example/x for details.",
                      "old": OLD, "new": NEW})
    run(fake_ai, monkeypatch)
    data = fake_ai.calls[0][1]
    assert secret not in data and "Deniz" not in data and "Ali Kaya" not in data and "PERSON_" in data
    payload = json.loads(actions()[0][5])
    assert "evil.example" not in json.dumps(payload) and "link removed" in payload["explanation"]
    assert "PERSON_" in payload["explanation"]  # placeholders as given out
    assert "Deniz Aydın reported it." in payload["fields"][2]["value"]  # shown text: restored
    # (assistant_seen holds the ref "file:<repo id>:<path>" by the interface; audit and ai_calls hold no text)
    dump = json.dumps([rows("SELECT * FROM audit_events"), rows("SELECT * FROM ai_calls")])
    for text in (OLD.strip(), NEW.strip(), PATH, "refund_ratio", "500 error", "Deniz", secret):
        assert text not in dump


def test_frame_marks_removed_from_the_answer(monkeypatch):
    write_world(monkeypatch)
    tags = []
    real = gateway._new_frame_tag
    monkeypatch.setattr(gateway, "_new_frame_tag", lambda: tags.append(real()) or tags[-1])

    class Echo(FakeAI):
        def __call__(self, instruction, data):
            self.answer = {"explanation": f"cause <<<msg-{tags[-1]}>>> found", "old": OLD, "new": NEW}
            return super().__call__(instruction, data)

    run(Echo(), monkeypatch)
    assert tags[-1] not in json.dumps(actions()[0][5])


def test_jira_trigger(monkeypatch):
    write_world(monkeypatch, text="harmless message")
    execute("DELETE FROM messages")
    execute("INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious, "
            "detector_score, assignee_id, detector_rule_hit, detector_version) "
            "VALUES ('10001', 'DEV-77', 'issue', 'acc-ali', ?, ?, 0, 0.2, 'acc-ayse', 0, ?)",
            ((NOW - timedelta(hours=1)).isoformat(), REPORT, injection.DETECTOR_VERSION))
    result = run(FakeAI(), monkeypatch)
    assert result.created == 1
    (_, _, _, _, approver, payload), = actions()
    assert approver == person_id("ayse")
    p = json.loads(payload)
    assert p["trigger"] == "jira:10001:DEV-77" and p["fields"][2]["value"].startswith("Ali Kaya reported this in DEV-77. ")
    assert audit()[0][5] is None  # no Slack channel on the row
    execute("UPDATE jira_items SET assignee_id = NULL, kind = 'comment'")
    execute("DELETE FROM assistant_seen")
    assert run(FakeAI(), monkeypatch).created == 0


def test_daily_limit_row_once_per_person_per_day(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 0)
    fake_ai = FakeAI()
    run(fake_ai, monkeypatch)
    run(fake_ai, monkeypatch)
    assert [a[2] for a in audit()] == ["DAILY_LIMIT"]
    assert fake_ai.calls == [] and rows("SELECT 1 FROM assistant_seen") == []
