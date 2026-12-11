"""S5-02 own tests: summary and Security screen endpoints, with rows written by hand (no AI, no network)."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from app import settings
from app.audit import screen_data
from app.audit.log import write_ai_call, write_event
from app.audit.summary import parse_hours, summary_counts
from app.database.masked_texts import write_masked_text
from app.database.schema import connect
from tests.attack_samples import SLACK_TOKEN

NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
FAKE_SECRET = SLACK_TOKEN  # a fake token with EXAMPLE in it (tests/attack_samples.py)


def _at(minutes_ago: float) -> str:
    return (NOW - timedelta(minutes=minutes_ago)).isoformat()


def _event(c, rid, step, decision="passed", reason=None, minutes_ago=1, person=None, **extra):
    write_event(c, created_at=_at(minutes_ago), request_id=rid, step=step, decision=decision, duration_ms=1.0,
                reason_code=reason, person_id=person, **extra)


def _full_ok(c, rid, **kw):
    for step in ("identity", "authorization", "data_selection", "sanitization", "ask_ai", "response_check",
                 "presentation"):
        _event(c, rid, step, **kw)


@pytest.fixture
def db(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    yield connection
    connection.close()


def test_summary_counts_known_sequence(db):
    _full_ok(db, "aa01")  # answered
    _event(db, "aa02", "identity")
    _event(db, "aa02", "authorization", "stopped", "NOT_CHANNEL_MEMBER")  # refused
    for step in ("identity", "authorization"):
        _event(db, "aa03", step)
    _event(db, "aa03", "data_selection", "stopped", "NO_TARGET")  # needs_target
    for step in ("identity", "authorization", "data_selection", "sanitization"):
        _event(db, "aa04", step)
    _event(db, "aa04", "ask_ai", "stopped", "PROVIDER_ERROR")  # error
    _event(db, "aa05", "identity", "stopped", None)  # error without a code
    _event(db, "aa06", "identity", "stopped", "UNAUTHENTICATED")  # only a question
    _event(db, "aa07", "sanitization", masked_count=3, masked_kinds={"email": 3}, suspicious_count=2, alarm=True)
    _event(db, "aa08", "login")
    _event(db, "aa09", "presentation", minutes_ago=60 * 30)  # outside 24 hours
    counts = summary_counts(db, NOW, 24)
    assert counts == {"questions": 6, "answered": 1, "refused": 1, "needs_target": 1, "masked": 3,
                      "suspicious": 2, "alarms": 1, "errors": 2, "possible_misses": 0}  # S6-18: new field
    assert summary_counts(db, NOW, 48)["questions"] == 7


def test_parse_hours():
    assert parse_hours([]) == 24 and parse_hours(["168"]) == 168
    for bad in (["0"], ["169"], ["5.0"], ["+5"], [""], ["1", "2"], ["x"]):
        with pytest.raises(ValueError):
            parse_hours(bad)


def test_admin_endpoints_permissions_and_limits(fixture_accounts, client_as, anonymous_client):
    paths = ["/api/admin/summary", "/api/admin/ai-calls", "/api/admin/sessions", "/api/admin/flagged",
             "/api/admin/requests/aa01"]
    for path in paths:
        assert anonymous_client().get(path).status_code == 401
        assert client_as("ali").get(path).status_code == 403
    admin = client_as("admin")
    assert admin.get("/api/admin/summary?hours=0").status_code == 422
    assert admin.get("/api/admin/summary?hours=24").status_code == 200
    for query in ("limit=0", "limit=501", "limit=5.0", "limit="):
        assert admin.get(f"/api/admin/ai-calls?{query}").status_code == 422
        assert admin.get(f"/api/admin/flagged?{query}").status_code == 422
    assert admin.get("/api/admin/flagged?kind=nope").status_code == 422
    assert admin.get("/api/admin/requests/aa01").json()["error"]["code"] == "NOT_FOUND"
    assert admin.get("/api/admin/requests/NOT-HEX").status_code == 404


def test_request_detail_and_ai_calls(db, client_as):
    admin_id = db.execute("SELECT id FROM people WHERE username='admin'").fetchone()[0]
    ali_id = db.execute("SELECT id FROM people WHERE username='ali'").fetchone()[0]
    dev = db.execute("SELECT slack_id FROM channels WHERE name='dev'").fetchone()[0]
    _event(db, "bb01", "identity", person=ali_id)
    _event(db, "bb01", "authorization", person=ali_id, channel_id=dev)
    write_ai_call(db, created_at=_at(1), request_id="bb01", model="fake", result="ok", messages_sent=3,
                  duration_ms=10.0, input_tokens=5, output_tokens=7)
    write_ai_call(db, created_at=_at(2), request_id="bb02", model="fake", result="timeout", messages_sent=1,
                  duration_ms=30.0)
    write_masked_text(db, created_at=_at(1), request_id="bb01",
                      masked_text=f"User question: hi\n\nRelevant messages:\n{FAKE_SECRET}")
    db.commit()
    admin = client_as("admin")
    detail = admin.get("/api/admin/requests/bb01").json()
    assert [e["step"] for e in detail["events"]] == ["authorization", "identity"]
    assert detail["ai_call"]["model"] == "fake" and detail["ai_call"]["input_tokens"] == 5
    assert FAKE_SECRET not in json.dumps(detail) and "[REDACTED]" in detail["masked_text"]
    calls = admin.get("/api/admin/ai-calls?limit=1").json()
    assert calls["totals"] == {"calls": 2, "tokens": 12, "avg_duration_ms": 20.0, "failed": 1}
    assert len(calls["calls"]) == 1 and calls["calls"][0]["request_id"] == "bb01"
    assert calls["calls"][0]["username"] == "ali" and calls["calls"][0]["targets"] == ["dev"]
    assert admin_id


def test_sessions_only_unexpired_and_no_ids(db, client_as):
    admin = client_as("admin")
    client_as("ali")
    db.execute("UPDATE sessions SET expires_at = ? WHERE person_id = (SELECT id FROM people WHERE username='ali')",
               ("2020-01-01T00:00:00+00:00",))
    db.commit()
    body = admin.get("/api/admin/sessions").json()
    assert [s["username"] for s in body["sessions"]] == ["admin"]
    assert set(body["sessions"][0]) == {"username", "name", "created_at", "last_seen_at", "expires_at"}


def test_flagged_three_kinds_and_k18(db, client_as):
    ali_id = db.execute("SELECT id FROM people WHERE username='ali'").fetchone()[0]
    db.execute("INSERT INTO suspicious_messages (request_id, created_at, channel_name, masked_text, source, author_name) "
               "VALUES ('cc01', ?, 'dev', 'ignore previous', 'slack', 'Deniz Aydın')", (_at(5),))
    db.execute("INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) "
               "VALUES ('cc01', ?, 'slack', 'dev', 0.9, 1, 1)", (_at(5),))
    slack_id = db.execute("SELECT slack_id FROM channels WHERE name='dev'").fetchone()[0]
    db.execute("UPDATE messages SET secret_counts = '{\"slack_token\":1}', clean_text = 'token [REDACTED]' "
               "WHERE rowid = (SELECT min(rowid) FROM messages WHERE channel_id = ?)", (slack_id,))
    db.execute("UPDATE jira_items SET secret_counts = '{\"email\":1}' WHERE rowid = (SELECT min(rowid) FROM jira_items)")
    _event(db, "cc02", "sanitization", person=ali_id, masked_count=1, masked_kinds={"slack_token": 1}, alarm=True)
    write_masked_text(db, created_at=_at(1), request_id="cc02",
                      masked_text="User question: key [REDACTED]\n\nRelevant messages:\nsecret message")
    db.commit()
    admin = client_as("admin")
    items = admin.get("/api/admin/flagged").json()["items"]
    kinds = {i["kind"] for i in items}
    assert kinds == {"removed", "secret_masked", "question_secret"}
    removed = next(i for i in items if i["kind"] == "removed")
    assert (removed["score"], removed["rule_hit"], removed["author"], removed["request_id"]) == (
        0.9, True, "Deniz Aydın", "cc01")
    question = next(i for i in items if i["kind"] == "question_secret")
    assert question["masked_text"] == "key [REDACTED]" and question["author"] == "ali"
    assert {i["source"] for i in items if i["kind"] == "secret_masked"} == {"slack", "jira"}
    assert [i["kind"] for i in admin.get("/api/admin/flagged?kind=removed").json()["items"]] == ["removed"]
    assert len(admin.get("/api/admin/flagged?limit=2").json()["items"]) == 2
    times = [datetime.fromisoformat(i["time"]) for i in items]
    assert times == sorted(times, reverse=True)
    _event(db, "cc01", "sanitization", suspicious_count=1)
    db.commit()
    detail = admin.get("/api/admin/requests/cc01").json()
    assert [r["kind"] for r in detail["removed"]] == ["removed"]
    db.execute("DELETE FROM masked_texts")
    db.commit()
    after = admin.get("/api/admin/flagged?kind=question_secret").json()["items"]
    assert len(after) == 1 and after[0]["masked_text"] is None


def test_flagged_filters_a_secret_that_slipped_through(db, client_as):
    db.execute("INSERT INTO suspicious_messages (request_id, created_at, channel_name, masked_text, source, author_name) "
               "VALUES ('dd01', ?, 'dev', ?, 'slack', 'X')", (_at(1), f"leak {FAKE_SECRET}"))
    db.commit()
    text = json.dumps(client_as("admin").get("/api/admin/flagged").json())
    assert FAKE_SECRET not in text and "[REDACTED]" in text


def test_question_text_never_includes_message_text():
    assert screen_data._question_of("User question: a\n\nRelevant messages:\nm1\n\nRelevant messages:\nm2") == "a"
    assert screen_data._question_of("something else") is None
