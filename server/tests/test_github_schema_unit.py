"""S6-01: schema 12 (implementer's own tests)."""
import sqlite3

import pytest

from app.database import schema

NEW_TABLES = [
    "github_users", "github_repos", "github_collaborators", "github_files", "repo_map", "repo_map_updates",
    "assistant_notifications", "assistant_seen",
]


@pytest.fixture()
def db():
    connection = schema.connect(":memory:")
    schema.create_tables(connection)
    yield connection
    connection.close()


def test_version_and_tables(db):
    assert schema.SCHEMA_VERSION == 18  # S7-04 18; S6-10 17; S6-18 made it 14, S6-04 15, S6-26 16 (01-ORTAK-KURALLAR §3)
    assert db.execute("PRAGMA user_version").fetchone()[0] == schema.SCHEMA_VERSION
    names = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(NEW_TABLES) <= names
    assert {"actions", "jira_items", "people", "audit_events"} <= names


def test_ids_must_be_digits_and_status_values_are_fixed(db):
    db.execute("INSERT INTO github_repos (repo_id, full_name, name, status) VALUES ('5001', 'o/payments', 'payments', 'allowed')")
    for bad in ("50a1", "x"):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO github_repos (repo_id, full_name, name, status) VALUES (?, 'o/x', 'x', 'allowed')", (bad,))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO github_repos (repo_id, full_name, name, status) VALUES ('5002', 'o/x', 'x', 'open')")
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO github_users (github_id, login) VALUES ('1x', 'a')")
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO github_collaborators (repo_id, github_id, permission) VALUES ('5001', '1', 'owner')")


def test_repo_map_line_length_and_defaults(db):
    db.execute("INSERT INTO github_repos (repo_id, full_name, name, status) VALUES ('5001', 'o/p', 'p', 'excluded')")
    assert db.execute("SELECT map_status FROM github_repos").fetchone()[0] == "none"
    for line in ("", "x" * 301):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO repo_map (repo_id, path, line, updated_at) VALUES ('5001', '', ?, 't')", (line,))
    db.execute("INSERT INTO repo_map (repo_id, path, line, updated_at) VALUES ('5001', '', 'x', 't')")
    assert db.execute("SELECT file_changed, edited_by FROM repo_map").fetchone() == (0, None)


def test_audit_steps_added_old_kept(db):
    for step in ("github_sync", "repo_map", "assistant", "slack_sync", "action", "identity"):
        db.execute(
            "INSERT INTO audit_events (created_at, request_id, step, decision, duration_ms) VALUES ('t', 'ab', ?, 'ok', 0)", (step,))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO audit_events (created_at, request_id, step, decision, duration_ms) VALUES ('t', 'ab', 'github', 'ok', 0)")


def test_linked_accounts_accepts_github(db):
    db.execute("INSERT INTO people (username, display_name, created_at) VALUES ('ali', 'Ali', 't')")
    db.execute("INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) VALUES (1, 'github', '7001', 'self', 't')")


def test_empty_ids_are_refused(db):
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO github_users (github_id, login) VALUES ('', 'x')")
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("INSERT INTO github_repos (repo_id, full_name, name, status) VALUES ('', 'o/x', 'x', 'allowed')")
