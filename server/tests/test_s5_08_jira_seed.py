"""S5-08 K5 and K11: secrets are masked before writing (sync and seed load), check_db stays clean, seed load/export.

K5  a description or comment with a secret is written with [REDACTED]; secret_counts is right; check_db: 0 raw secrets.
K11 seed load loads the demo data (only allowed projects); seed export writes only masked text.
Fake secrets come from tests/attack_samples.py (they contain EXAMPLE). Values never appear in assert messages.
"""
import json
from datetime import datetime, timezone

import pytest

from app import settings
from app.database import check_db
from app.database.schema import connect, create_tables
from app.jira_connector import seed as jira_seed
from app.jira_connector.client import HttpxJiraClient
from app.jira_connector.sync import run_jira_sync
from tests import attack_samples as s
from tests import fake_jira

NOW = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
ALLOWED = list(fake_jira.TEST_ALLOWED_JIRA_PROJECTS)
BLOCKED = list(fake_jira.TEST_BLOCKED_JIRA_PROJECTS)


@pytest.fixture
def db():
    connection = connect(settings.DATABASE_PATH)
    create_tables(connection)
    yield connection
    connection.close()


def _client(fake):
    return HttpxJiraClient(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda seconds: None,
                           transport=fake.transport())


def _check_db():
    lines = []
    code = check_db.run_command([], database_path=settings.DATABASE_PATH, write=lines.append)
    return code, lines


def _with_secrets(monkeypatch):
    """DEV-1's description and DEV-2's comment carry fake secrets."""
    items = []
    for item in fake_jira.ITEMS:
        if item["item_key"] == "DEV-1":
            item = dict(item, clean_text=f"Bot setup\nUse {s.SLACK_TOKEN} for the build bot.")
        elif item["item_key"] == "DEV-2#c100012":
            item = dict(item, clean_text=f"Staging: DATABASE_URL=postgres://app:{s.DB_PASSWORD}@db.staging.example:5432/app")
        items.append(item)
    monkeypatch.setattr(fake_jira, "ITEMS", items)


# --- K5 ---------------------------------------------------------------------------------------------------------

def test_k5_secrets_are_redacted_before_writing_with_counts(db, monkeypatch):
    _with_secrets(monkeypatch)
    run_jira_sync(db, lambda: NOW, "command", client=_client(fake_jira.FakeJira()), allowed=ALLOWED, blocked=BLOCKED)
    stored = dict(db.execute("SELECT item_key, clean_text FROM jira_items").fetchall())
    everything = "\n".join(stored.values())
    assert s.SLACK_TOKEN not in everything and s.DB_PASSWORD not in everything, "a raw secret was stored"
    assert "[REDACTED]" in stored["DEV-1"] and "[REDACTED]" in stored["DEV-2#c100012"]
    counts = dict(db.execute("SELECT item_key, secret_counts FROM jira_items WHERE secret_counts != '{}'").fetchall())
    assert json.loads(counts["DEV-1"]) == {"slack_token": 1}
    assert json.loads(counts["DEV-2#c100012"]) == {"db_password": 1}


def test_k5_check_db_is_clean_after_sync_and_after_seed_load(db, monkeypatch):
    _with_secrets(monkeypatch)
    run_jira_sync(db, lambda: NOW, "command", client=_client(fake_jira.FakeJira()), allowed=ALLOWED, blocked=BLOCKED)
    code, lines = _check_db()
    assert code == 0 and lines[-1] == "0 raw secrets."


def test_k5_check_db_finds_a_raw_secret_in_a_jira_item(db):
    """Control: check_db really scans jira_items (a row written around the sync)."""
    db.execute("INSERT INTO jira_projects (jira_id, project_key, name, status) VALUES ('10001', 'DEV', 'D', 'allowed')")
    db.execute("INSERT INTO jira_users (account_id, display_name, is_active) VALUES ('acc-x', 'X', 1)")
    db.execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) "
        "VALUES ('10001', 'DEV-9', 'issue', 'acc-x', 't', ?)", (f"token {s.SLACK_TOKEN}",),
    )
    db.commit()
    code, _ = _check_db()
    assert code == 1


# --- K11 --------------------------------------------------------------------------------------------------------

def _load(argv, allowed=("10001", "10002"), blocked=("10003",)):
    lines = []
    code = jira_seed.run_command(
        argv, database_path=settings.DATABASE_PATH, allowed_projects=list(allowed), blocked_projects=list(blocked),
        now=lambda: NOW, write=lines.append, token=fake_jira.API_TOKEN, email=fake_jira.EMAIL,
    )
    return code, lines


def test_k11_seed_load_loads_the_demo_data(db):
    code, lines = _load(["load"])
    assert code == 0
    assert lines[-1] == "Loaded: 2 projects (allowed 2, blocked 0), 5 users, 6 access rows, 42 items."
    assert db.execute("SELECT project_key FROM jira_projects ORDER BY 1").fetchall() == [("DEV",), ("OPS",)]
    access = db.execute("SELECT project_id, account_id FROM jira_project_access ORDER BY 1, 2").fetchall()
    assert ("10001", "acc-ali") in access and ("10002", "acc-ali") not in access
    assert {("10001", "acc-ayse"), ("10002", "acc-ayse")} <= set(access)
    code, check = _check_db()
    assert code == 0 and check[-1] == "0 raw secrets."
    assert db.execute("SELECT count(*) FROM jira_items WHERE secret_counts != '{}'").fetchone()[0] >= 4


def test_k11_seed_load_skips_projects_that_are_not_allowed(db):
    code, lines = _load(["load"], allowed=("10001",), blocked=("10002",))
    assert code == 0
    assert db.execute("SELECT DISTINCT project_id FROM jira_items").fetchall() == [("10001",)]
    assert db.execute("SELECT status FROM jira_projects WHERE jira_id = '10002'").fetchone() == ("blocked",)
    assert db.execute("SELECT count(*) FROM jira_project_access WHERE project_id = '10002'").fetchone()[0] == 0


def test_k11_seed_load_refuses_a_bad_blocked_list_and_a_full_database(db):
    code, lines = _load(["load"], blocked=("HR",))
    assert code == 2 and db.execute("SELECT count(*) FROM jira_projects").fetchone()[0] == 0
    assert _load(["load"])[0] == 0
    code, lines = _load(["load"])
    assert code == 1 and "not empty" in lines[-1]


def test_k11_seed_export_writes_only_masked_text(db, tmp_path, monkeypatch):
    _with_secrets(monkeypatch)
    run_jira_sync(db, lambda: NOW, "command", client=_client(fake_jira.FakeJira()), allowed=ALLOWED, blocked=BLOCKED)
    target = tmp_path / "jira-seed.json"
    code, lines = _load(["export", "--file", str(target)])
    assert code == 0
    content = target.read_text(encoding="utf-8")
    assert s.SLACK_TOKEN not in content and s.DB_PASSWORD not in content
    assert "[REDACTED]" in content
    data = json.loads(content)
    assert {p["key"] for p in data["jira_projects"]} == {"DEV", "OPS"}, "blocked and excluded projects stay out"
    assert all(i["project_id"] in ("10001", "10002") for i in data["jira_items"])
    assert "secret_counts" not in content


def test_k11_a_seed_with_the_read_account_token_or_a_real_looking_token_is_refused(tmp_path):
    data = jira_seed.read_seed(jira_seed.SEED_PATH)
    leaked = json.loads(json.dumps(data))
    leaked["jira_items"][0]["clean_text"] += " " + fake_jira.API_TOKEN
    with pytest.raises(jira_seed.SeedError, match="API token"):
        jira_seed.write_seed_file(leaked, tmp_path / "a.json", token=fake_jira.API_TOKEN)
    real_looking = json.loads(json.dumps(data))
    real_looking["jira_items"][0]["clean_text"] += " ATATT3xFfGF0" + "q7Rt3Kz9Lm2Wx5Vb8Np4"
    with pytest.raises(jira_seed.SeedError, match="atlassian_token"):
        jira_seed.write_seed_file(real_looking, tmp_path / "b.json")
    assert not (tmp_path / "a.json").exists() and not (tmp_path / "b.json").exists()


def test_k11_the_demo_seed_file_is_valid_and_has_no_blocked_project():
    data = jira_seed.read_seed(jira_seed.SEED_PATH)
    assert {p["key"] for p in data["jira_projects"]} == {"DEV", "OPS"}
    per_project = {}
    for item in data["jira_items"]:
        per_project.setdefault(item["project_id"], set()).add(item["kind"])
    assert per_project == {"10001": {"issue", "comment"}, "10002": {"issue", "comment"}}
    issues = [i for i in data["jira_items"] if i["kind"] == "issue"]
    assert len(issues) == 20
