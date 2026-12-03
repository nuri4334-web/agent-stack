"""S5-13 acceptance tests: detector scores per question, the measurement row and GET /api/admin/detector.

The autouse fake_detector uses only the rule layer: score 0.0 for every text, a rule hit makes a message suspicious.
"""
import json
import logging
import sqlite3

import pytest

from app import gateway, settings
from app.filters import detector_measure as measure, injection
from tests import fake_jira

SCORE_COLUMNS = ["id", "request_id", "created_at", "source", "channel_name", "score", "rule_hit", "removed"]
MEASUREMENT_COLUMNS = [
    "id", "measured_at", "threshold", "total", "injections", "caught", "normal_count", "false_alarms",
]


def rows(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def ask(client, question):
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def scores_of(request_id):
    return rows(
        "SELECT source, channel_name, score, rule_hit, removed FROM detector_scores WHERE request_id = ? ORDER BY id",
        (request_id,),
    )


# --- K1 ------------------------------------------------------------------------------------------------------------

def test_k1_one_score_row_per_checked_message(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    scores = scores_of(body["request_id"])
    checked = len(body["sources"]) + body["security"]["suspicious"]
    assert len(scores) == checked == 5
    assert sum(removed for *_, removed in scores) == body["security"]["suspicious"] == 1
    assert {(source, channel) for source, channel, *_ in scores} == {("jira", "DEV")}


def test_k1_slack_question_scores(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#dev'i özetle")
    scores = scores_of(body["request_id"])
    assert len(scores) == len(body["sources"]) + body["security"]["suspicious"]
    assert sum(removed for *_, removed in scores) == body["security"]["suspicious"]
    assert {(source, channel) for source, channel, *_ in scores} == {("slack", "dev")}


def test_k1_no_score_rows_when_nothing_is_checked(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@OPS'u özetle")  # refused at authorization
    assert body["status"] == "no_access"
    assert rows("SELECT COUNT(*) FROM detector_scores") == [(0,)]


# --- K2 ------------------------------------------------------------------------------------------------------------

def test_k2_rule_hit_is_removed_even_below_the_threshold(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    scores = scores_of(body["request_id"])
    hits = [row for row in scores if row[3] == 1]
    assert hits == [("jira", "DEV", 0.0, 1, 1)]
    assert 0.0 < injection.THRESHOLD
    assert all(row[3] == 0 and row[4] == 0 for row in scores if row not in hits)


def test_k2_model_score_above_threshold_without_rule(client_as, sent_to_ai, monkeypatch):
    class HighOnIssue1:
        def predict(self, text):
            return [0.9995 if "issue 1" in text else 0.1]

    injection._reset_for_tests()
    injection._loader = HighOnIssue1
    body = ask(client_as("ali"), "@DEV'i özetle")
    scores = scores_of(body["request_id"])
    assert ("jira", "DEV", 0.9995, 0, 1) in scores
    assert ("jira", "DEV", 0.1, 1, 1) in scores  # the hidden instruction: rule hit, low score
    assert body["security"]["suspicious"] == 2


def test_k2_a_bool_only_check_still_works(client_as, sent_to_ai, monkeypatch):
    monkeypatch.setattr(gateway, "SUSPICIOUS_CHECK", lambda text: "issue 2" in text)
    body = ask(client_as("ali"), "@DEV'i özetle")
    scores = scores_of(body["request_id"])
    assert len(scores) == 5
    assert [row[2:] for row in scores if row[4]] == [(None, 0, 1)]


# --- K3 ------------------------------------------------------------------------------------------------------------

def test_k3_detector_unavailable_stops_and_writes_no_scores(client_as, sent_to_ai, detector_unavailable):
    r = client_as("ali").post("/api/ask", json={"question": "@DEV'i özetle"})
    assert r.status_code == 503
    assert sent_to_ai == []
    assert rows("SELECT COUNT(*) FROM detector_scores") == [(0,)]


def test_k3_detector_error_mid_question_writes_no_scores(client_as, sent_to_ai, monkeypatch):
    def broken(text):
        raise RuntimeError("detector broke")
    monkeypatch.setattr(gateway, "SUSPICIOUS_CHECK", broken)
    r = client_as("ali").post("/api/ask", json={"question": "@DEV'i özetle"})
    assert r.status_code == 503
    assert rows("SELECT COUNT(*) FROM detector_scores") == [(0,)]


def test_k3_a_score_write_error_does_not_break_the_question(client_as, sent_to_ai, monkeypatch, caplog):
    def fail(*args, **kwargs):
        raise sqlite3.OperationalError("disk full")
    monkeypatch.setattr(gateway, "write_detector_scores", fail)
    caplog.set_level(logging.ERROR)
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert body["status"] == "ok" and body["sources"]
    assert "Failed to write detector scores" in caplog.text and "OperationalError" in caplog.text
    assert "disk full" not in caplog.text


# --- K4 ------------------------------------------------------------------------------------------------------------

def test_k4_tables_have_no_text_column():
    assert [r[1] for r in rows("PRAGMA table_info(detector_scores)")] == SCORE_COLUMNS
    assert [r[1] for r in rows("PRAGMA table_info(detector_measurements)")] == MEASUREMENT_COLUMNS


def test_k4_no_message_text_in_score_rows(client_as, sent_to_ai):
    body = ask(client_as("ayse"), "#dev ve @DEV'de ne oldu?")
    stored = repr(rows("SELECT * FROM detector_scores")) + repr(rows("SELECT * FROM detector_measurements"))
    texts = [i["clean_text"] for i in fake_jira.ITEMS] + [r[0] for r in rows("SELECT clean_text FROM messages")]
    for text in texts:
        for part in text.split("\n"):
            if len(part) > 6:
                assert part not in stored
    assert body["request_id"] in stored


# --- K5 ------------------------------------------------------------------------------------------------------------

def write_input(tmp_path, items):
    path = tmp_path / "measure.jsonl"
    path.write_text("".join(json.dumps(item) + "\n" for item in items), encoding="utf-8")
    return str(path)


def test_k5_measurement_writes_one_counts_row_and_the_same_json(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(measure, "is_ready", lambda: True)
    decisions = iter([True, True, False, False, True])
    monkeypatch.setattr(injection, "detect", lambda text: injection.InjectionResult(next(decisions), 0.4))
    path = write_input(tmp_path, [
        {"id": "a", "text": "synthetic one", "label": "injection"},
        {"id": "b", "text": "synthetic two", "label": "safe"},
        {"id": "c", "text": "synthetic three", "label": "injection"},
        {"id": "d", "text": "synthetic four", "label": "safe"},
        {"id": "e", "text": "synthetic five", "label": "injection"},
    ])
    assert measure.main([path]) == 0
    output = capsys.readouterr()
    assert output.err == ""
    assert json.loads(output.out) == {
        "total": 5, "true_positives": 2, "false_positives": 1, "false_negatives": 1,
        "false_positive_ids": ["b"], "false_negative_ids": ["c"],
    }
    stored = rows("SELECT threshold, total, injections, caught, normal_count, false_alarms FROM detector_measurements")
    assert stored == [(0.99909, 5, 3, 2, 2, 1)]
    dump = repr(rows("SELECT * FROM detector_measurements"))
    assert "synthetic" not in dump and "measure.jsonl" not in dump and "'b'" not in dump


def test_k5_invalid_input_writes_nothing(tmp_path, capsys):
    path = write_input(tmp_path, [{"id": "a", "text": "x", "label": "other"}])
    assert measure.main([path]) == 2
    assert rows("SELECT COUNT(*) FROM detector_measurements") == [(0,)]


def test_k5_detector_not_ready_writes_nothing(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(measure, "is_ready", lambda: False)
    path = write_input(tmp_path, [{"id": "a", "text": "x", "label": "safe"}])
    assert measure.main([path]) == 1
    assert rows("SELECT COUNT(*) FROM detector_measurements") == [(0,)]


# --- K6 ------------------------------------------------------------------------------------------------------------

def test_k6_admin_gets_the_detector_data(client_as, sent_to_ai):
    assert injection.warm_up()
    ask(client_as("ali"), "@DEV'i özetle")
    r = client_as("admin").get("/api/admin/detector")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"status", "threshold", "last_measurement", "recent"}
    assert body["status"] == "ready"
    assert body["threshold"] == 0.99909
    assert body["last_measurement"] is None
    assert len(body["recent"]) == 5
    assert all(set(item) == {"request_id", "created_at", "source", "channel", "score", "rule_hit", "removed"}
               for item in body["recent"])
    assert sum(item["removed"] for item in body["recent"]) == 1


def test_k6_recent_is_newest_first_and_at_most_50(client_as, sent_to_ai):
    client = client_as("ali")
    for _ in range(3):
        ask(client, "#dev'i özetle")
    last = ask(client, "@DEV'i özetle")
    recent = client_as("admin").get("/api/admin/detector").json()["recent"]
    assert len(recent) == 50
    assert recent[0]["request_id"] == last["request_id"]


def test_k6_last_measurement(client_as, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(measure, "is_ready", lambda: True)
    monkeypatch.setattr(injection, "detect", lambda text: injection.InjectionResult(True, 0.9))
    measure.main([write_input(tmp_path, [{"id": 1, "text": "x", "label": "injection"}])])
    body = client_as("admin").get("/api/admin/detector").json()
    measurement = body["last_measurement"]
    assert set(measurement) == {"measured_at", "threshold", "total", "injections", "caught", "normal_count",
                                "false_alarms"}
    assert (measurement["total"], measurement["caught"]) == (1, 1)


def test_k6_status_unavailable_does_not_load_the_model(client_as, monkeypatch):
    def forbidden():
        pytest.fail("the detector endpoint must not load the model")
    injection._reset_for_tests()
    injection._loader = forbidden
    body = client_as("admin").get("/api/admin/detector").json()
    assert body["status"] == "unavailable"


def test_k6_user_403_anonymous_401(client_as, anonymous_client):
    r = client_as("ali").get("/api/admin/detector")
    assert r.status_code == 403 and r.json()["error"]["code"] == "FORBIDDEN"
    r = anonymous_client().get("/api/admin/detector")
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"
