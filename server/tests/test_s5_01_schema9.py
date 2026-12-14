"""S5-01: schema 9 (the new tables, their rules, the new columns) and the Jira test data."""
import sqlite3

import pytest

from app import settings
from app.database import check_db
from app.database.schema import SCHEMA_VERSION, connect, create_tables
from tests import attack_samples as s
from tests import fake_jira

NEW_TABLES = {
    "invitations", "oauth_states", "jira_projects", "jira_users", "jira_project_access", "jira_items",
    "sync_runs", "detector_scores", "detector_measurements",
}


@pytest.fixture
def db():
    connection = connect(":memory:")
    create_tables(connection)
    yield connection
    connection.close()


def _columns(db, table):
    return [row[1] for row in db.execute(f"PRAGMA table_info({table})")]


def test_version_is_9_and_new_tables_exist(db):
    assert SCHEMA_VERSION >= 9  # Sprint 6 cards add to it (01-ORTAK-KURALLAR §3)
    assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    names = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert NEW_TABLES <= names


def test_new_tables_have_the_contract_columns(db):
    assert _columns(db, "invitations") == ["id", "person_id", "token_hash", "created_by", "created_at", "expires_at", "used_at"]
    assert _columns(db, "oauth_states") == ["id", "person_id", "provider", "state_hash", "created_at", "expires_at", "used_at"]
    assert _columns(db, "jira_projects") == ["jira_id", "project_key", "name", "status"]
    assert _columns(db, "jira_users") == ["account_id", "display_name", "is_active"]
    assert _columns(db, "jira_project_access") == ["project_id", "account_id", "updated_at"]
    assert _columns(db, "jira_items") == [
        "id", "project_id", "item_key", "kind", "author_id", "sent_at", "clean_text", "is_suspicious", "secret_counts",
        "assignee_id",  # S6-16
        "detector_score", "detector_rule_hit", "detector_version",  # S6-11
        "status",  # S6-10
    ]
    assert _columns(db, "sync_runs") == [
        "id", "source", "trigger", "started_at", "finished_at", "result", "error_kind", "ok_count", "failed_count",
    ]
    assert _columns(db, "detector_scores") == [
        "id", "request_id", "created_at", "source", "channel_name", "score", "rule_hit", "removed",
    ]
    assert _columns(db, "detector_measurements") == [
        "id", "measured_at", "threshold", "total", "injections", "caught", "normal_count", "false_alarms",
    ]
    assert "raw_text" not in _columns(db, "jira_items")


def test_suspicious_messages_has_source_and_author_name_with_defaults(db):
    assert _columns(db, "suspicious_messages")[-2:] == ["source", "author_name"]
    db.execute("INSERT INTO suspicious_messages (request_id, created_at, channel_name, masked_text) VALUES ('a1', 't', 'dev', 'x')")
    assert db.execute("SELECT source, author_name FROM suspicious_messages").fetchone() == ("slack", "")
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO suspicious_messages (request_id, created_at, channel_name, masked_text, source) VALUES ('a1', 't', 'dev', 'x', 'teams')")  # S6-04: 'github' became valid


@pytest.mark.parametrize("jira_id", ["DEV", "10a", "", "1 0", "١٢٣"])
def test_jira_project_id_must_be_digits(db, jira_id):
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO jira_projects (jira_id, project_key, name) VALUES (?, 'DEV', 'Dev')", (jira_id,))


def test_jira_project_status_defaults_to_excluded_and_is_checked(db):
    db.execute("INSERT INTO jira_projects (jira_id, project_key, name) VALUES ('10001', 'DEV', 'Dev')")
    assert db.execute("SELECT status FROM jira_projects").fetchone()[0] == "excluded"
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE jira_projects SET status = 'open'")


def _person(db):
    db.execute("INSERT INTO people (username, display_name, created_at) VALUES ('ali', 'Ali', 't')")
    return db.execute("SELECT id FROM people").fetchone()[0]


def test_oauth_state_provider_and_unique_hash(db):
    person = _person(db)
    row = (person, "slack", "h" * 64, "t", "t")
    db.execute("INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", row)
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", row)
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) VALUES (?, 'teams', 'x', 't', 't')", (person,))


def test_invitation_token_hash_is_unique(db):
    person = _person(db)
    sql = "INSERT INTO invitations (person_id, token_hash, created_by, created_at, expires_at) VALUES (?, 'abc', ?, 't', 't')"
    db.execute(sql, (person, person))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(sql, (person, person))


@pytest.mark.parametrize("sql", [
    "INSERT INTO sync_runs (source, trigger, started_at) VALUES ('teams', 'auto', 't')",
    "INSERT INTO sync_runs (source, trigger, started_at) VALUES ('jira', 'cron', 't')",
    "INSERT INTO sync_runs (source, trigger, started_at, result) VALUES ('jira', 'auto', 't', 'done')",
    "INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) VALUES ('a', 't', 'slack', 'dev', 1.5, 0, 0)",
    "INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) VALUES ('a', 't', 'slack', 'dev', 0.5, 2, 0)",
    "INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) VALUES ('a', 't', 'git', 'dev', 0.5, 0, 0)",
])
def test_invalid_rows_are_refused(db, sql):
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(sql)


def test_valid_rows_are_accepted(db):
    db.execute("INSERT INTO sync_runs (source, trigger, started_at) VALUES ('jira', 'admin', 't')")
    assert db.execute("SELECT ok_count, failed_count, result FROM sync_runs").fetchone() == (0, 0, None)
    db.execute("INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) VALUES ('a', 't', 'jira', 'DEV', NULL, 1, 1)")


def test_jira_item_secret_counts_must_be_a_json_object(db):
    db.execute("INSERT INTO jira_projects (jira_id, project_key, name) VALUES ('10001', 'DEV', 'Dev')")
    db.execute("INSERT INTO jira_users (account_id, display_name, is_active) VALUES ('acc-a', 'A', 1)")
    base = "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, secret_counts) VALUES ('10001', 'DEV-1', 'issue', 'acc-a', 't', 'x', ?)"
    for bad in ("[]", "not json"):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(base, (bad,))
    db.execute(base, ("{}",))
    with pytest.raises(sqlite3.IntegrityError):  # (project_id, item_key) is unique
        db.execute(base, ("{}",))


@pytest.mark.parametrize("old_version", [7, 8])
def test_database_of_an_older_schema_is_refused(old_version):
    connection = connect(":memory:")
    connection.execute(f"PRAGMA user_version = {old_version}")
    with pytest.raises(RuntimeError, match="older than the code"):
        create_tables(connection)
    connection.close()


# --- the Jira test data and check_db

def _query(sql, params=()):
    connection = connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def test_no_jira_data_without_accounts_fixture():
    assert _query("SELECT count(*) FROM jira_projects") == [(0,)]


def test_jira_test_data_shape(fixture_accounts):
    assert _query("SELECT jira_id, project_key, status FROM jira_projects ORDER BY jira_id") == [
        ("10001", "DEV", "allowed"), ("10002", "OPS", "allowed"), ("10003", "HR", "blocked"), ("10004", "OLD", "excluded"),
    ]
    assert [r[0] for r in _query("SELECT account_id FROM jira_users ORDER BY account_id")] == ["acc-ali", "acc-ayse", "acc-mert"]
    access = {(p, a) for p, a in _query("SELECT project_id, account_id FROM jira_project_access")}
    assert access == {("10001", "acc-ali"), ("10001", "acc-ayse"), ("10002", "acc-ayse"), ("10003", "acc-ayse")}
    for project_id in ("10001", "10002", "10003", "10004"):
        kinds = [k for (k,) in _query("SELECT kind FROM jira_items WHERE project_id = ?", (project_id,))]
        assert sorted(kinds) == ["comment", "comment", "issue", "issue", "issue"]
    assert _query("SELECT count(*) FROM jira_items WHERE clean_text LIKE '%[REDACTED]%' AND secret_counts != '{}'") == [(4,)]


def test_jira_links_ali_and_ayse_only(fixture_accounts):
    assert _query(
        "SELECT p.username, a.source_account_id FROM linked_accounts a JOIN people p ON p.id = a.person_id "
        "WHERE a.source = 'jira' ORDER BY p.username"
    ) == [("ali", "acc-ali"), ("ayse", "acc-ayse")]


def test_the_hidden_instruction_item_is_flagged_by_the_fake_detector():
    from app.filters import injection
    assert injection.detect(fake_jira.HIDDEN_INSTRUCTION).suspicious
    assert not injection.detect(fake_jira.SECRET_TEXT).suspicious


def _run_check_db():
    lines = []
    code = check_db.run_command([], database_path=settings.DATABASE_PATH, write=lines.append)
    return code, lines


def test_check_db_is_clean_with_the_jira_test_data(fixture_accounts):
    code, lines = _run_check_db()
    assert code == 0
    assert "Checked 20 Jira items." in lines
    assert lines[-1] == "0 raw secrets."


def test_check_db_finds_a_raw_secret_in_jira_items_without_showing_it(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(
                "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) "
                "VALUES ('10001', 'DEV-99', 'issue', 'acc-ali', 't', ?)",
                (f"the key is {s.SLACK_TOKEN}",),
            )
    finally:
        connection.close()
    code, lines = _run_check_db()
    assert code == 1
    assert not any(s.SLACK_TOKEN in line or "the key" in line for line in lines)
    assert any(line.startswith("jira item ") and line.endswith(": slack_token") for line in lines)
    assert lines[-1] == "1 raw secret in 1 Jira item."
