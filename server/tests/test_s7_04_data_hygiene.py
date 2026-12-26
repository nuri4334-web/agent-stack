"""S7-04: Stripe-style keys, messages deleted in Slack, 7 day text retention."""
import logging
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from app import settings, sync_scheduler
from app.database import retention, schema
from app.database.schema import connect, create_tables
from app.filters.api import mask_secrets
from app.slack_connector.sync import print_summary, sync_slack
from tests.fake_slack import ALLOWED_IDS, BLOCKED_IDS, NOW, message, sample_slack, ts

# --- Stripe-style keys (built from pieces, so no scanner takes the test file for a leak) ---

BODY = "EXAMPLE" + "0" * 17


@pytest.mark.parametrize("prefix", [
    "sk" + "-live-", "sk" + "_live_", "sk" + "_test_", "sk" + "-test-", "rk" + "_live_", "rk" + "_test_", "wh" + "sec_",
])
def test_a_stripe_key_alone_in_a_sentence_is_redacted_with_the_alarm(prefix):
    result = mask_secrets(f"please check {prefix}{BODY} today")
    assert result.text == "please check [REDACTED] today"
    assert dict(result.counts) == {"stripe_key": 1}
    assert result.alarm is True


@pytest.mark.parametrize("prefix", ["sk" + "_live_", "wh" + "sec_"])
def test_sixteen_characters_are_enough_and_fifteen_are_not(prefix):
    assert dict(mask_secrets(prefix + "a1" * 8).counts) == {"stripe_key": 1}
    assert dict(mask_secrets(prefix + "a1" * 7 + "a").counts) == {}


@pytest.mark.parametrize("text", [
    "sk" + "-live-demo", "task" + "_live_" + BODY, "pk" + "_live_" + BODY, "pk" + "_test_" + BODY,
    "risk" + "-test-" + BODY, "the sk_live_ prefix",
])
def test_harmless_look_alikes_stay(text):
    result = mask_secrets(text)
    assert (result.text, dict(result.counts), result.alarm) == (text, {}, False)


# --- a message deleted in Slack ---

@pytest.fixture
def db():
    connection = connect(":memory:")
    yield connection
    connection.close()


def _sync(db, slack):
    return sync_slack(db, slack, ALLOWED_IDS, blocked_channels=BLOCKED_IDS, days=30, now=lambda: NOW, run_id="ab12")


def _stored(db, channel_id="C_DEV"):
    return {t for (t,) in db.execute("SELECT ts FROM messages WHERE channel_id = ?", (channel_id,))}


def _insert(db, message_ts, channel_id="C_DEV", from_slack=0):
    with db:
        db.execute("INSERT OR IGNORE INTO slack_users (slack_id) VALUES ('U_X')")
        db.execute(
            "INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text, from_slack) "
            "VALUES (?, ?, 'U_X', '2026-10-23T00:00:00+00:00', 'seed text', ?)", (channel_id, message_ts, from_slack))


def _dev(*messages):
    slack = sample_slack()
    slack.messages["C_DEV"] = list(messages)
    return slack


FIRST = message("U_A", "first", 5, seq=1)
SECOND = message("U_A", "second", 4, seq=2)


def test_a_deleted_message_disappears_and_seed_messages_stay(db):
    slack = _dev(FIRST, SECOND)
    _sync(db, slack)
    _insert(db, ts(3, 7))  # as seed load writes it: never in Slack
    slack.messages["C_DEV"] = [FIRST]
    summary = _sync(db, slack)
    assert _stored(db) == {FIRST["ts"], ts(3, 7)}
    dev = next(c for c in summary.channels if c.name == "dev")
    assert dev.deleted_messages == 1
    lines = []
    print_summary(summary, lines.append)
    assert [line for line in lines if line.startswith("#dev")][0].endswith("· 1 deleted")


def test_an_already_stored_row_that_slack_returns_becomes_a_slack_message(db):
    _sync(db, _dev())
    _insert(db, FIRST["ts"])
    _sync(db, _dev(FIRST))
    assert db.execute("SELECT from_slack FROM messages WHERE ts = ?", (FIRST["ts"],)).fetchone() == (1,)
    _sync(db, _dev())
    assert _stored(db) == set()


@pytest.mark.parametrize("left", [{"subtype": "tombstone"}, {"text": ""}])
def test_a_tombstone_or_an_emptied_message_is_deleted(db, left):
    _sync(db, _dev(FIRST, SECOND))
    _sync(db, _dev(FIRST, SECOND | left))
    assert _stored(db) == {FIRST["ts"]}


def test_an_empty_history_deletes_only_inside_the_window(db):
    _sync(db, _dev(FIRST))
    oldest = f"{int((NOW - timedelta(days=30)).timestamp())}.000000"
    older = ts(31 * 24)
    _insert(db, oldest, from_slack=1)  # "oldest" itself is not asked for
    _insert(db, older, from_slack=1)
    _sync(db, _dev())
    assert _stored(db) == {oldest, older}


@pytest.mark.parametrize("failure", ["second_page", "has_more_without_cursor", "filter"])
def test_a_failed_or_incomplete_fetch_deletes_nothing(db, monkeypatch, failure):
    _sync(db, _dev(FIRST, SECOND))
    slack = _dev(FIRST)
    if failure == "second_page":
        slack = _dev(FIRST, message("U_A", "third", 2, seq=3))
        slack.page_size = 1
        real = slack.call

        def call(endpoint, params):
            if endpoint == "conversations.history" and params.get("cursor"):
                from app.slack_connector.client import SlackError
                raise SlackError("internal_error")
            return real(endpoint, params)

        slack.call = call
    elif failure == "has_more_without_cursor":
        real = slack.call
        slack.call = lambda endpoint, params: real(endpoint, params) | (
            {"has_more": True} if endpoint == "conversations.history" else {})
    else:
        def broken(text):
            raise RuntimeError("no")

        monkeypatch.setattr("app.slack_connector.sanitize.sanitize", broken)
    summary = _sync(db, slack)
    assert next(c for c in summary.channels if c.name == "dev").status == "error"
    assert _stored(db) == {FIRST["ts"], SECOND["ts"]}


def test_a_schema_17_database_moves_in_place_and_looks_like_a_new_one(tmp_path):
    old_sql = schema.SCHEMA_SQL.replace(
        "    from_slack     INTEGER NOT NULL DEFAULT 0 CHECK (from_slack IN (0, 1)),\n", "")
    assert old_sql != schema.SCHEMA_SQL
    old = sqlite3.connect(tmp_path / "old.db")
    old.executescript(old_sql + "PRAGMA user_version = 17;")
    with old:
        old.execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C1', 'dev', 0, 'allowed')")
        old.execute("INSERT INTO slack_users (slack_id) VALUES ('U1')")
        old.execute("INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text) "
                    "VALUES ('C1', '1700000000.000100', 'U1', '2026-10-01T00:00:00+00:00', 'kept')")
    old.close()
    moved, new = connect(tmp_path / "old.db"), connect(":memory:")
    create_tables(moved)
    create_tables(new)
    info = "PRAGMA table_info(messages)"
    assert moved.execute(info).fetchall() == new.execute(info).fetchall()
    assert moved.execute("PRAGMA user_version").fetchone() == (18,)
    assert moved.execute("SELECT clean_text, from_slack FROM messages").fetchall() == [("kept", 0)]
    moved.close()
    new.close()


# --- 7 days ---

MOMENT = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def _texts(connection, *created):
    with connection:
        for number, created_at in enumerate(created):
            request_id = f"{number:x}" * 8
            connection.execute("INSERT INTO masked_texts (request_id, created_at, masked_text) VALUES (?, ?, 't')",
                               (request_id, created_at))
            connection.execute(
                "INSERT INTO suspicious_messages (request_id, created_at, channel_name, masked_text) "
                "VALUES (?, ?, 'dev', 't')", (request_id, created_at))


def _left(connection):
    return [[r[0] for r in connection.execute(f"SELECT created_at FROM {table} ORDER BY id")]
            for table in ("masked_texts", "suspicious_messages")]


def test_only_older_rows_are_deleted_compared_as_moments(db):
    create_tables(db)
    old = "2026-12-13T14:00:00+03:00"  # 11:00 UTC: older than 7 days, although "later" as a string
    young = "2026-12-13T11:00:00-02:00"  # 13:00 UTC: younger, although "earlier" as a string
    _texts(db, old, young)
    with db:
        db.execute("INSERT INTO audit_events (created_at, request_id, step, decision, duration_ms) "
                   "VALUES (?, '00000000', 'ask_ai', 'passed', 1)", (old,))
    assert retention.delete_old_texts(db, MOMENT, 7) == 2
    assert _left(db) == [[young], [young]]
    assert db.execute("SELECT count(*) FROM audit_events").fetchone() == (1,)


@pytest.fixture
def text_database(tmp_path, monkeypatch):
    path = tmp_path / "texts.db"
    monkeypatch.setattr(settings, "DATABASE_PATH", path)
    connection = connect(path)
    create_tables(connection)
    _texts(connection, "2000-01-01T00:00:00+00:00", datetime.now(timezone.utc).isoformat())
    yield connection
    connection.close()


def test_a_sync_without_any_source_purges(text_database, monkeypatch):
    for name in ("SLACK_BOT_TOKEN", "JIRA_BASE_URL", "GITHUB_TOKEN"):
        monkeypatch.setattr(settings, name, "")
    assert sync_scheduler.tick("auto") is True
    assert [len(rows) for rows in _left(text_database)] == [1, 1]


def test_the_server_start_purges_with_the_configured_days(text_database, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    monkeypatch.setattr(settings, "SYNC_INTERVAL_MINUTES", 0)
    with TestClient(app):
        pass
    assert [len(rows) for rows in _left(text_database)] == [1, 1]


def test_a_failed_purge_is_logged_by_type_and_the_sync_goes_on(text_database, monkeypatch, caplog):
    def broken(*args):
        raise sqlite3.OperationalError("secret detail")

    steps = []
    monkeypatch.setattr(retention, "delete_old_texts", broken)
    monkeypatch.setattr(sync_scheduler, "slack_step", lambda *a, **k: steps.append("slack"))
    with caplog.at_level(logging.ERROR, logger="agentstack"):
        assert sync_scheduler.tick("auto") is True
    assert steps == ["slack"]
    assert "Deleting old texts failed: OperationalError" in caplog.text
    assert "secret detail" not in caplog.text


def test_the_retention_setting_has_the_bounds_of_the_others():
    assert settings.TEXT_RETENTION_DAYS >= 1
    for bad in ("0", "366", "7.5", "-1"):
        with pytest.raises(ValueError):
            settings.parse_int_setting("TEXT_RETENTION_DAYS", bad, 1, 365)


def test_no_database_file_is_created_by_the_purge(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DATABASE_PATH", tmp_path / "none.db")
    retention.purge_old_texts()
    assert not (tmp_path / "none.db").exists()
