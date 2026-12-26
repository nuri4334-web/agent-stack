import sqlite3

import pytest

from app import gateway
from app.accounts.rules import new_session_token
from app.database.schema import SCHEMA_VERSION, connect, create_tables
from tests.auth_clients import TEST_PASSWORD

TABLES = {
    "people", "linked_accounts", "slack_users", "channels",
    "channel_memberships", "messages", "audit_events", "ai_calls", "sessions", "masked_texts", "suspicious_messages",
    "invitations", "oauth_states", "jira_projects", "jira_users", "jira_project_access", "jira_items",
    "sync_runs", "detector_scores", "detector_measurements",
    "actions",  # schema 10 (S6-15)
    # schema 12 (S6-01)
    "github_users", "github_repos", "github_collaborators", "github_files", "repo_map", "repo_map_updates",
    "assistant_notifications", "assistant_seen",
}
TOKEN_HASH = "ab" * 32
TIME = "2026-10-22T14:05:00+03:00"
TS = "1729500000.000100"


@pytest.fixture
def db():
    connection = connect(":memory:")
    create_tables(connection)
    yield connection
    connection.close()


def _columns(db, table):
    return {row[1] for row in db.execute(f"PRAGMA table_info({table})")}


def _insert(db, table, row):
    columns = ", ".join(row)
    placeholders = ", ".join("?" * len(row))
    return db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(row.values()))


def _add_channel(db, slack_id="C1", name="dev", is_private=0, **fields):
    _insert(db, "channels", {"slack_id": slack_id, "name": name, "is_private": is_private} | fields)


def _add_user(db, slack_id="U1"):
    _insert(db, "slack_users", {"slack_id": slack_id, "display_name": "Deniz"})


def _add_message(db, channel_id="C1", ts=TS, author_id="U1"):
    _insert(db, "messages", {
        "channel_id": channel_id, "ts": ts, "author_id": author_id,
        "sent_at": TIME, "clean_text": "you take the login page",
    })


def _add_person(db, name="Ali", **fields):
    row = {"username": name.lower(), "display_name": name, "created_at": TIME}
    return _insert(db, "people", row | fields).lastrowid


def _add_session(db, person_id, token_hash=TOKEN_HASH):
    _insert(db, "sessions", {
        "person_id": person_id, "token_hash": token_hash,
        "created_at": TIME, "expires_at": TIME, "last_seen_at": TIME,
    })


def _link_account(db, person_id, source_account_id, source="slack", link_method="admin"):
    _insert(db, "linked_accounts", {
        "person_id": person_id, "source": source, "source_account_id": source_account_id,
        "link_method": link_method, "linked_at": TIME,
    })


def _add_event(db, **fields):
    row = {
        "created_at": TIME, "request_id": "3f9c2a1b7d4e", "step": "authorization",
        "decision": "passed", "duration_ms": 1.5,
    } | fields
    return _insert(db, "audit_events", row).lastrowid


def _add_ai_call(db, **fields):
    row = {
        "created_at": TIME, "request_id": "3f9c2a1b7d4e", "model": "gemini-2.0-flash",
        "result": "ok", "messages_sent": 12, "duration_ms": 850.25,
        "input_tokens": 1200, "output_tokens": 300,
    } | fields
    _insert(db, "ai_calls", row)


def test_tables_created_when_empty(db):
    names = {s[0] for s in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    )}
    assert names == TABLES
    for table in TABLES:
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
    # Sprint 6: every merged card adds one to the version (01-ORTAK-KURALLAR §3), so only "at least 9" is fixed here.
    assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION >= 9


def test_creating_twice_causes_no_problem(db):
    _add_channel(db)
    db.commit()
    create_tables(db)
    assert db.execute("SELECT count(*) FROM channels").fetchone()[0] == 1
    assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION


def test_newer_version_database_is_rejected():
    connection = connect(":memory:")
    connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    with pytest.raises(RuntimeError):
        create_tables(connection)
    connection.close()


@pytest.mark.parametrize("old_version", [1, 2, 3, 4, 5, 6])
def test_older_schema_version_is_rejected(old_version):
    connection = connect(":memory:")
    connection.execute(f"PRAGMA user_version = {old_version}")
    with pytest.raises(RuntimeError, match="older than the code"):
        create_tables(connection)
    assert connection.execute(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table'"
    ).fetchone()[0] == 0
    assert connection.execute("PRAGMA user_version").fetchone()[0] == old_version
    connection.close()


def test_foreign_keys_on(db):
    assert db.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    _add_user(db)
    with pytest.raises(sqlite3.IntegrityError):
        _add_message(db, channel_id="C_MISSING")


def test_messages_have_no_raw_text_column(db):
    columns = _columns(db, "messages")
    assert columns == {
        "id", "channel_id", "ts", "author_id", "sent_at", "clean_text", "is_suspicious", "secret_counts",
        "detector_score", "detector_rule_hit", "detector_version",  # S6-11: the verdict of sync time, no text
        "from_slack",  # S7-04: 0 or 1, no text
    }
    assert not any("ham" in s or "raw" in s for s in columns)


def test_audit_events_have_no_text_column(db):
    assert _columns(db, "audit_events") == {
        "id", "created_at", "request_id", "person_id", "step", "decision", "reason_code", "channel_id",
        "message_count", "channel_count", "user_count", "membership_count",
        "blocked_count", "masked_count", "suspicious_count", "masked_kinds", "alarm", "duration_ms",
        "output_cleaned",  # S6-18: a number (links + images removed from the answer), not a text
        "caution_count",  # S6-26: a number (messages sent with the caution note), not a text
    }


def test_event_masked_kinds_must_be_json_object(db):
    _add_event(db)
    _add_event(db, masked_kinds='{"slack_token":1}', masked_count=1)
    for value in ["[]", "x", "1", '"text"']:
        with pytest.raises(sqlite3.IntegrityError):
            _add_event(db, masked_kinds=value)
    assert db.execute("SELECT masked_kinds, alarm FROM audit_events ORDER BY id").fetchall() == [
        ("{}", 0), ('{"slack_token":1}', 0),
    ]


def test_event_alarm_only_on_sanitization(db):
    _add_event(db, step="sanitization", alarm=1)
    for step, alarm in [("sanitization", 2), ("sanitization", -1), ("ask_ai", 1), ("login", 1)]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_event(db, step=step, alarm=alarm)


def test_event_reason_rejects_free_text(db):
    _add_event(db, decision="stopped", reason_code="NOT_CHANNEL_MEMBER")
    for reason in ["Ali: password 1234", "not_channel_member", "", "A" * 41]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_event(db, decision="stopped", reason_code=reason)


def test_event_steps_same_as_gateway(db):
    for name in [name for name, _ in gateway.STEPS] + ["slack_sync"]:
        _add_event(db, step=name)
    with pytest.raises(sqlite3.IntegrityError):
        _add_event(db, step="other_step")


def test_event_decision_limited(db):
    for decision in ["passed", "stopped", "ok", "error"]:
        _add_event(db, decision=decision)
    with pytest.raises(sqlite3.IntegrityError):
        _add_event(db, decision="success")


def test_slack_sync_summary_can_be_written(db):
    row_id = _add_event(
        db, step="slack_sync", decision="ok", request_id="a1b2c3d4e5f6",
        channel_count=3, user_count=5, membership_count=9, message_count=42,
    )
    row = db.execute(
        "SELECT person_id, channel_count, user_count, membership_count, message_count "
        "FROM audit_events WHERE id = ?", (row_id,)
    ).fetchone()
    assert row == (None, 3, 5, 9, 42)
    with pytest.raises(sqlite3.IntegrityError):
        _add_event(db, step="slack_sync", decision="ok", channel_count=-1)


def test_failed_channel_record_can_be_written(db):
    _add_channel(db)
    _add_event(db, step="slack_sync", decision="error", reason_code="CHANNEL_FETCH_FAILED", channel_id="C1")
    with pytest.raises(sqlite3.IntegrityError):
        _add_event(db, step="slack_sync", decision="error", reason_code="CHANNEL_FETCH_FAILED",
                   channel_id="C_MISSING")


def test_ai_call_has_no_text_column(db):
    assert _columns(db, "ai_calls") == {
        "id", "created_at", "request_id", "model", "result", "messages_sent",
        "duration_ms", "input_tokens", "output_tokens",
    }
    _add_ai_call(db)
    with pytest.raises(sqlite3.IntegrityError):
        _add_ai_call(db, model="gemini 2.0 flash")
    with pytest.raises(sqlite3.IntegrityError):
        _add_ai_call(db, input_tokens=-1)


def test_ai_result_limited(db):
    _add_ai_call(db, result="provider_error", input_tokens=None, output_tokens=None)
    _add_ai_call(db, result="timeout", input_tokens=None, output_tokens=None)
    for result in ["PROVIDER_ERROR", "failed", ""]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_ai_call(db, result=result)


def _add_masked_text(db, **fields):
    row = {"created_at": TIME, "request_id": "3f9c2a1b7d4e", "masked_text": "User question: PERSON_1"} | fields
    _insert(db, "masked_texts", row)


def test_masked_texts_table_is_strict_with_checks(db):
    """S3-14: only the request id, the time and the masked text; STRICT; the checks reject bad rows."""
    assert _columns(db, "masked_texts") == {"id", "request_id", "created_at", "masked_text"}
    assert db.execute("SELECT strict FROM pragma_table_list WHERE name = 'masked_texts'").fetchone() == (1,)
    _add_masked_text(db)
    with pytest.raises(sqlite3.IntegrityError):
        _add_masked_text(db)  # one row per request
    for fields in [
        {"request_id": "3F9C2A1B7D4F"}, {"request_id": ""}, {"request_id": "a" * 65}, {"request_id": "req 1"},
        {"request_id": "a2", "masked_text": ""}, {"request_id": "a3", "masked_text": None},
        {"request_id": "a4", "created_at": None},
    ]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_masked_text(db, **fields)
    with pytest.raises(sqlite3.IntegrityError):
        _add_masked_text(db, request_id="a5", masked_text=b"\x01\x02")  # STRICT: bytes are not text
    assert db.execute("SELECT count(*) FROM masked_texts").fetchone() == (1,)


def test_new_channel_default_excluded(db):
    _add_channel(db, "C1", "dev", is_private=0)
    _add_channel(db, "C2", "yonetim", is_private=1)
    statuses = [s[0] for s in db.execute("SELECT status FROM channels")]
    assert statuses == ["excluded", "excluded"]


def test_channel_status_only_allowed_excluded_or_blocked(db):
    for status in ["public", "private", "exclude", "BLOCKED", ""]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_channel(db, "C1", "dev", status=status)


def test_blocked_status_accepted(db):
    _add_channel(db, "C1", "dev", status="blocked")
    _add_channel(db, "C2", "genel")
    statuses = [s[0] for s in db.execute("SELECT status FROM channels ORDER BY slack_id")]
    assert statuses == ["blocked", "excluded"]


def test_channel_name_has_no_rule_in_table(db):
    # MIG-B: the table does not look at the name; the blocked list (by id, in .env) is applied in sync, seed load
    # and at question time (see test_blocked_id_no_access_even_if_table_says_allowed).
    _add_channel(db, "C9", "ik", is_private=1, status="allowed")
    assert db.execute("SELECT status FROM channels WHERE slack_id = 'C9'").fetchone() == ("allowed",)


def test_channel_and_ts_cannot_be_written_twice(db):
    _add_channel(db, "C1", "dev")
    _add_channel(db, "C2", "genel")
    _add_user(db)
    _add_message(db, "C1")
    with pytest.raises(sqlite3.IntegrityError):
        _add_message(db, "C1")
    _add_message(db, "C2")


def test_ts_stored_as_text(db):
    _add_channel(db)
    _add_user(db)
    _add_message(db)
    assert db.execute("SELECT ts, typeof(ts) FROM messages").fetchone() == (TS, "text")


def test_ts_cannot_be_written_as_decimal_number(db):
    _add_channel(db)
    _add_user(db)
    for ts in [1729500000.0001, 1729500000, "1729500000.0001"]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_message(db, ts=ts)


def test_is_suspicious_default_empty(db):
    _add_channel(db)
    _add_user(db)
    _add_message(db)
    assert db.execute("SELECT is_suspicious FROM messages").fetchone()[0] is None


def test_role_default_user(db):
    person_id = _add_person(db)
    assert db.execute("SELECT role FROM people WHERE id = ?", (person_id,)).fetchone()[0] == "user"
    _add_person(db, "Nuri", role="admin")
    with pytest.raises(sqlite3.IntegrityError):
        _add_person(db, "Musa", role="superadmin")


def test_same_slack_account_cannot_link_to_two_people(db):
    ali = _add_person(db, "Ali")
    deniz = _add_person(db, "Deniz")
    _link_account(db, ali, "U123")
    with pytest.raises(sqlite3.IntegrityError):
        _link_account(db, deniz, "U123")
    _link_account(db, deniz, "U123", source="github")


def test_person_cannot_link_two_accounts_in_same_source(db):
    ali = _add_person(db)
    _link_account(db, ali, "U1")
    with pytest.raises(sqlite3.IntegrityError):
        _link_account(db, ali, "U2")


def test_source_and_link_method_limited(db):
    ali = _add_person(db)
    with pytest.raises(sqlite3.IntegrityError):
        _link_account(db, ali, "U1", source="gitlab")
    with pytest.raises(sqlite3.IntegrityError):
        _link_account(db, ali, "U1", link_method="automatic")


def test_people_defaults(db):
    person_id = _add_person(db)
    assert db.execute(
        "SELECT role, is_active, password_hash FROM people WHERE id = ?", (person_id,)
    ).fetchone() == ("user", 1, None)
    with pytest.raises(sqlite3.IntegrityError):
        _add_person(db, "Deniz", is_active=2)


def test_username_unique_and_lower_case_in_table(db):
    _add_person(db, "Ali")
    with pytest.raises(sqlite3.IntegrityError):
        _add_person(db, "Ali")
    for username in ["Ali2", "_ali", "ab", "a" * 33, "ali kaya", "ayşe"]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_person(db, "Deniz", username=username)
    _add_person(db, "Deniz", username="admin_linked")


def test_password_hash_column_rejects_plain_text(db):
    with pytest.raises(sqlite3.IntegrityError):
        _add_person(db, password_hash=TEST_PASSWORD)
    _add_person(db, password_hash="scrypt$16384$8$5$" + "00" * 16 + "$" + "00" * 32)


def test_sessions_have_no_token_column(db):
    assert _columns(db, "sessions") == {
        "id", "person_id", "token_hash", "created_at", "expires_at", "last_seen_at",
    }


def test_session_token_hash_format_checked(db):
    ali = _add_person(db)
    _add_session(db, ali)
    with pytest.raises(sqlite3.IntegrityError):
        _add_session(db, ali)  # same hash twice
    for bad in [new_session_token(), "CD" * 32, "ab" * 31 + "a", "g" * 64]:
        with pytest.raises(sqlite3.IntegrityError):
            _add_session(db, ali, token_hash=bad)
    with pytest.raises(sqlite3.IntegrityError):
        _add_session(db, 999, token_hash="cd" * 32)


def test_login_and_logout_steps_accepted(db):
    _add_event(db, step="login", decision="passed")
    _add_event(db, step="login", decision="stopped", reason_code="INVALID_CREDENTIALS")
    _add_event(db, step="login", decision="stopped", reason_code="TOO_MANY_ATTEMPTS")
    _add_event(db, step="logout", decision="passed")
    assert db.execute("SELECT count(*) FROM audit_events").fetchone()[0] == 4


def test_membership_cannot_be_written_with_unknown_user(db):
    _add_channel(db)
    with pytest.raises(sqlite3.IntegrityError):
        _insert(db, "channel_memberships", {
            "channel_id": "C1", "slack_user_id": "U_MISSING", "updated_at": TIME,
        })
