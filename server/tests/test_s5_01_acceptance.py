"""S5-01 acceptance tests (foundation: schema 9, settings, contract v6 plumbing, Slack/Jira split, oauth_state).

Written before the code from the card and the fixed interface (02-SABIT-ARAYUZ-v6.md) by the test chat.
Black-box where possible: HTTP API, the database schema, the settings module and the names the card fixes.
Never touches the real .env, Slack, Jira, Atlassian or AI (settings are checked in a temporary copy of the app).

K8 ("all old tests still pass") is proven by the whole test suite, not by a test here.
Note for S5-04: test_k4_no_target_question_unchanged pins today's behaviour; S5-04 changes it on purpose (decision K2)
and must update that test as a listed behaviour change (old -> new -> why).
Decision K3c (Nuri, 29 Nov): a Jira target is "@" + UPPER-CASE key (letter first, letters/digits, 2-10 characters),
not after a letter, digit or "<"; "@Ali", "@dev", e-mails and "<@U...>" are plain text.
Decisions taken at plan review (Nuri, 28 Nov): P1 Jira secret counts go into security.masked like Slack (select_jira_items
returns items + secret_counts); P2 a question whose only targets are @KEY skips the Slack account check (tests K3b).
"""
import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app import settings
from app.database import check_db
from app.database.schema import SCHEMA_VERSION, connect, create_tables
from tests import attack_samples as s

SERVER = Path(__file__).resolve().parents[1]
APP_DIR = SERVER / "app"
NOW = datetime(2026, 11, 29, 9, 0, tzinfo=timezone.utc)


# --- helpers -----------------------------------------------------------------------------------------------------

def run_settings(tmp_path, env: dict[str, str], code: str = "") -> subprocess.CompletedProcess:
    """Imports app.settings in a fresh process from a copy of the app with no .env next to it.

    The real .env of the developer is never read (settings looks for .env two folders above app/).
    """
    root = tmp_path / "copy"
    if not root.exists():
        shutil.copytree(APP_DIR, root / "server" / "app", ignore=shutil.ignore_patterns("__pycache__"))
    script = "import json\nfrom app import settings\n" + code
    base = {k: v for k, v in __import__("os").environ.items() if k in ("PATH", "SYSTEMROOT", "PYTHONPATH", "HOME")}
    return subprocess.run(
        [sys.executable, "-c", script], cwd=root / "server", env={**base, **env},
        capture_output=True, text=True, timeout=60,
    )


def columns(connection, table: str) -> set[str]:
    return {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}


def person_id(connection, username: str) -> int:
    return connection.execute("SELECT id FROM people WHERE username = ?", (username,)).fetchone()[0]


# --- K1 schema 9 -------------------------------------------------------------------------------------------------

NEW_TABLES = {
    "invitations": {"id", "person_id", "token_hash", "created_by", "created_at", "expires_at", "used_at"},
    "oauth_states": {"id", "person_id", "provider", "state_hash", "created_at", "expires_at", "used_at"},
    "jira_projects": {"jira_id", "project_key", "name", "status"},
    "jira_users": {"account_id", "display_name", "is_active"},
    "jira_project_access": {"project_id", "account_id", "updated_at"},
    "jira_items": {"id", "project_id", "item_key", "kind", "author_id", "sent_at", "clean_text", "is_suspicious",
                   "secret_counts", "assignee_id",  # assignee_id: S6-16
                   "detector_score", "detector_rule_hit", "detector_version",  # S6-11
                   "status"},  # S6-10
    "sync_runs": {"id", "source", "trigger", "started_at", "finished_at", "result", "error_kind", "ok_count",
                  "failed_count"},
    "detector_scores": {"id", "request_id", "created_at", "source", "channel_name", "score", "rule_hit", "removed"},
    "detector_measurements": {"id", "measured_at", "threshold", "total", "injections", "caught", "normal_count",
                              "false_alarms"},
}


def test_k1_schema_version_is_9(_temporary_database):
    assert SCHEMA_VERSION >= 9  # Sprint 6 cards add to it (01-ORTAK-KURALLAR §3)
    connection = connect(_temporary_database)
    try:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    finally:
        connection.close()


@pytest.mark.parametrize("table", sorted(NEW_TABLES))
def test_k1_new_tables_have_the_fixed_columns(_temporary_database, table):
    connection = connect(_temporary_database)
    try:
        assert columns(connection, table) == NEW_TABLES[table]
    finally:
        connection.close()


def test_k1_no_raw_text_columns_in_new_text_tables(_temporary_database):
    connection = connect(_temporary_database)
    try:
        assert not {"text", "raw_text", "body", "description"} & columns(connection, "jira_items")
        assert not {"token", "state"} & (columns(connection, "invitations") | columns(connection, "oauth_states"))
        assert not {"text", "masked_text", "clean_text"} & columns(connection, "detector_scores")
    finally:
        connection.close()


def test_k1_suspicious_messages_gets_source_and_author(_temporary_database):
    connection = connect(_temporary_database)
    try:
        assert {"source", "author_name", "channel_name", "masked_text"} <= columns(connection, "suspicious_messages")
    finally:
        connection.close()


@pytest.mark.parametrize("sql", [
    "INSERT INTO jira_projects (jira_id, project_key, name) VALUES ('DEV', 'DEV', 'x')",   # id must be digits
    "INSERT INTO jira_projects (jira_id, project_key, name, status) VALUES ('19999', 'ZZ', 'x', 'open')",
    "INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) "
    "VALUES (1, 'teams', 'h', 't', 't')",
    "INSERT INTO sync_runs (source, trigger, started_at) VALUES ('teams', 'auto', 't')",
    "INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) "
    "VALUES ('ab12', 't', 'slack', 'dev', 1.5, 0, 0)",
])
def test_k1_checks_reject_bad_values(_temporary_database, fixture_accounts, sql):
    connection = connect(_temporary_database)
    try:
        with pytest.raises(sqlite3.IntegrityError):
            with connection:
                connection.execute(sql)
    finally:
        connection.close()


def test_k1_old_schema_database_does_not_start(tmp_path):
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.execute("CREATE TABLE t (x)")
    old.execute("PRAGMA user_version = 8")
    old.commit()
    old.close()
    connection = connect(path)
    try:
        with pytest.raises(Exception) as caught:
            create_tables(connection)
    finally:
        connection.close()
    assert "older than the code" in str(caught.value)


# --- K2 settings ---------------------------------------------------------------------------------------------------

DEFAULTS = {
    "PUBLIC_BASE_URL": "http://localhost:5173",
    "INVITE_TTL_HOURS": 72,
    "SLACK_CLIENT_ID": "", "SLACK_CLIENT_SECRET": "", "SLACK_TEAM_ID": "",
    "SLACK_REDIRECT_URI": "http://localhost:8000/api/slack/callback",
    "JIRA_BASE_URL": "", "JIRA_EMAIL": "", "JIRA_API_TOKEN": "",
    "ALLOWED_JIRA_PROJECTS": [], "BLOCKED_JIRA_PROJECTS": [],
    "ATLASSIAN_CLIENT_ID": "", "ATLASSIAN_CLIENT_SECRET": "",
    "ATLASSIAN_REDIRECT_URI": "http://localhost:8000/api/jira/callback",
    "SYNC_INTERVAL_MINUTES": 5,
}


def test_k2_defaults(tmp_path):
    names = json.dumps(sorted(DEFAULTS))
    r = run_settings(tmp_path, {}, f"print(json.dumps({{n: getattr(settings, n) for n in {names}}}))")
    assert r.returncode == 0, r.stderr[-500:]
    assert json.loads(r.stdout.strip().splitlines()[-1]) == DEFAULTS


def test_k2_jira_project_lists_are_parsed(tmp_path):
    r = run_settings(
        tmp_path, {"ALLOWED_JIRA_PROJECTS": "10001, 10002", "BLOCKED_JIRA_PROJECTS": "10003"},
        "print(json.dumps([settings.ALLOWED_JIRA_PROJECTS, settings.BLOCKED_JIRA_PROJECTS]))",
    )
    assert r.returncode == 0, r.stderr[-500:]
    assert json.loads(r.stdout.strip().splitlines()[-1]) == [["10001", "10002"], ["10003"]]


@pytest.mark.parametrize("name,value", [
    ("INVITE_TTL_HOURS", "0"), ("INVITE_TTL_HOURS", "721"), ("INVITE_TTL_HOURS", "abc"), ("INVITE_TTL_HOURS", "1.5"),
    ("SYNC_INTERVAL_MINUTES", "-1"), ("SYNC_INTERVAL_MINUTES", "1441"), ("SYNC_INTERVAL_MINUTES", "often"),
])
def test_k2_invalid_number_settings_stop_the_start(tmp_path, name, value):
    r = run_settings(tmp_path, {name: value})
    assert r.returncode != 0


@pytest.mark.parametrize("name,value", [
    ("INVITE_TTL_HOURS", "1"), ("INVITE_TTL_HOURS", "720"),
    ("SYNC_INTERVAL_MINUTES", "0"), ("SYNC_INTERVAL_MINUTES", "1440"),
])
def test_k2_boundary_number_settings_are_accepted(tmp_path, name, value):
    r = run_settings(tmp_path, {name: value}, f"print(settings.{name})")
    assert r.returncode == 0, r.stderr[-500:]
    assert r.stdout.strip().splitlines()[-1] == value


def test_k2_invalid_jira_project_ids_helper():
    # Same as the Slack id check: blank values are skipped, duplicates reported once, order kept.
    assert settings.invalid_jira_project_ids(["10001", "DEV", "10x", " ", "42", "DEV"]) == ["DEV", "10x"]
    assert settings.invalid_jira_project_ids([]) == []


def test_k2_secret_settings_are_never_printed(tmp_path):
    values = {
        "JIRA_API_TOKEN": "ATATT-EXAMPLE-S501-TOKEN", "JIRA_EMAIL": "reader-s501@example.com",
        "SLACK_CLIENT_SECRET": "EXAMPLE-S501-SLACK-SECRET", "ATLASSIAN_CLIENT_SECRET": "EXAMPLE-S501-ATL-SECRET",
        "INVITE_TTL_HOURS": "0",  # also on the error path
    }
    r = run_settings(tmp_path, values)
    output = r.stdout + r.stderr
    for name, value in values.items():
        if name != "INVITE_TTL_HOURS":
            assert value not in output


def test_k2_env_example_lists_every_new_setting():
    text = (SERVER.parent / ".env.example").read_text(encoding="utf-8")
    for name in DEFAULTS:
        assert f"{name}=" in text, name
    for secret in ("SLACK_CLIENT_SECRET", "JIRA_API_TOKEN", "ATLASSIAN_CLIENT_SECRET"):
        line = next(line for line in text.splitlines() if line.startswith(f"{secret}="))
        value = line.split("=", 1)[1].strip()
        assert value == "" or "EXAMPLE" in value, f"{secret} in .env.example must be empty or contain EXAMPLE"


# --- K3 a Jira target is refused safely (S5-09: the real rule; ali may not browse OPS) ------------------------------------------------------

def test_k3_jira_target_is_refused_without_calling_the_ai(client_as, sent_to_ai):
    ali = client_as("ali")
    refused = s.ask(ali, "@OPS'u özetle")  # S5-09: was @DEV (refused by the S5-01 safe default)
    assert refused.status_code == 200
    body = refused.json()
    assert body["status"] == "no_access"
    assert body["sources"] == []
    assert sent_to_ai == []

    slack_refused = s.ask(ali, "#yonetim'i özetle").json()   # ali is not a member of #yonetim
    assert body["answer"] == slack_refused["answer"], "Jira and Slack refusals must look the same"

    row, _ = s.event_row(client_as("admin"), body["request_id"], "authorization")
    assert row is not None and row["decision"] == "stopped"
    assert row["reason_code"] == "NOT_PROJECT_MEMBER"


# S5-09: "#dev ve @DEV" is answered now for ali; "#dev ve @OPS" is the mixed question that must stop entirely.
@pytest.mark.parametrize("question", ["@OPS'u özetle", "#dev ve @OPS'ta ne oldu?", "@DEV2 neler oldu"])
def test_k3_any_jira_target_stops_the_whole_question(client_as, sent_to_ai, question):
    r = s.ask(client_as("ali"), question)
    assert r.json()["status"] == "no_access"
    assert sent_to_ai == []


# --- K3c decision (Nuri, 29 Nov): only UPPER-CASE @KEY is a Jira target; @Ali, @dev, e-mails, <@U…> are plain text ---

@pytest.mark.parametrize("question", [
    "#dev'de @Ali ne dedi?",               # a person mention, mixed case
    "#dev'de @dev ne yazmış?",              # lower case: plain text (the screen shows it red)
    "#dev'de ali@example.com kime yazmış?",  # e-mail
    "#dev'de <@U0CA5HH3M1V> ne dedi?",      # Slack mention format, upper case after <@
])
def test_k3c_non_upper_case_at_words_are_plain_text(client_as, question):
    body = s.ask(client_as("ali"), question).json()
    assert body["status"] == "ok", question
    assert body["sources"] and {src["channel"] for src in body["sources"]} == {"dev"}


# --- K3b decision P2 (Nuri, 28 Nov): a question with only Jira targets does not need a Slack account ----------------

def test_k3b_jira_only_question_skips_the_slack_account_check(client_as, sent_to_ai):
    """admin has no Slack account. '@DEV' alone must reach the Jira rule (S5-09: NO_JIRA_ACCOUNT, admin has no
    Jira account either), not stop at NO_SLACK_ACCOUNT."""
    admin = client_as("admin")
    body = s.ask(admin, "@DEV'i özetle").json()
    assert body["status"] == "no_access"
    assert sent_to_ai == []
    row, _ = s.event_row(admin, body["request_id"], "authorization")
    assert row is not None and row["reason_code"] == "NO_JIRA_ACCOUNT"


def test_k3b_mixed_question_still_needs_slack_first(client_as):
    """With a Slack target in the question, the Slack rule runs first as today."""
    admin = client_as("admin")
    body = s.ask(admin, "#dev ve @DEV'de ne oldu?").json()
    assert body["status"] == "no_access"
    row, _ = s.event_row(admin, body["request_id"], "authorization")
    assert row is not None and row["reason_code"] == "NO_SLACK_ACCOUNT"


# --- K4 Slack behaviour unchanged ---------------------------------------------------------------------------------

def test_k4_slack_channel_question_unchanged_and_sources_are_slack(client_as):
    r = s.ask(client_as("ali"), "#dev'i özetle")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["sources"], "the #dev question must still have sources"
    assert {src["channel"] for src in body["sources"]} == {"dev"}
    assert all(src["source"] == "slack" for src in body["sources"])


def test_k4_no_target_question_now_needs_target(client_as, sent_to_ai):
    """S5-04 changed this on purpose (decision K2): a question without a channel used to read every channel the person
    may read; now the answer asks which channel or project, and nothing is read or sent to the AI."""
    body = s.ask(client_as("ali"), "bu hafta ne konuşuldu?").json()
    assert body["status"] == "needs_target"
    assert body["answer"] == "Which channel, project or repository? Pick one with #, @ or repo:."
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}
    assert sent_to_ai == []


def test_k4_status_values_in_the_contract():
    from app.schemas import AskResponse
    status = AskResponse.model_fields["status"].annotation
    # v7 (S6-15) adds "action_proposed" (API contract C3).
    assert set(getattr(status, "__args__", ())) == {"ok", "no_access", "needs_target", "action_proposed"}


# --- K5 removed messages carry source and the real author -------------------------------------------------------

def test_k5_removed_message_has_source_and_real_author(client_as, _temporary_database):
    ask = s.ask(client_as("ali"), "#dev'i özetle").json()
    assert ask["security"]["suspicious"] >= 1, "the demo seed has rule-matching hidden instructions in #dev"

    items = client_as("admin").get("/api/admin/masked-texts").json()["items"]
    mine = [item for item in items if item["request_id"] == ask["request_id"]]
    removed = [item for item in mine if item["kind"] == "removed_suspicious"]
    sent = [item for item in mine if item["kind"] == "sent"]
    assert len(removed) == ask["security"]["suspicious"]
    for item in removed:
        assert item["source"] == "slack"
        assert item["author"] and not item["author"].startswith("PERSON_") and item["author"] != s.REDACTED
    for item in sent:
        assert item["source"] is None and item["author"] is None

    connection = connect(_temporary_database)
    try:
        rows = connection.execute(
            "SELECT source, author_name FROM suspicious_messages WHERE request_id = ?", (ask["request_id"],)
        ).fetchall()
    finally:
        connection.close()
    assert rows and all(source == "slack" and author for source, author in rows)


# --- K6 /api/auth/me jira_linked -----------------------------------------------------------------------------------

@pytest.mark.parametrize("name,linked", [("ali", True), ("ayse", True), ("admin", False)])
def test_k6_me_reports_jira_link(client_as, name, linked):
    body = client_as(name).get("/api/auth/me").json()
    assert body["jira_linked"] is linked
    assert "slack_linked" in body
    assert not any("acc-" in str(value) for value in body.values()), "no Jira account id in /me"


# --- K7 check_db scans jira_items --------------------------------------------------------------------------------

def _check_db():
    lines = []
    code = check_db.run_command([], database_path=settings.DATABASE_PATH, write=lines.append)
    return code, lines


def test_k7_check_db_finds_a_raw_secret_in_jira_items(_temporary_database, fixture_accounts):
    connection = connect(_temporary_database)
    try:
        project, author = connection.execute(
            "SELECT p.jira_id, a.account_id FROM jira_projects p JOIN jira_project_access a ON a.project_id = p.jira_id "
            "WHERE p.status = 'allowed' LIMIT 1"
        ).fetchone()
        with connection:
            connection.execute(
                "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) "
                "VALUES (?, 'DEV-999', 'issue', ?, '2026-11-20T09:00:00+00:00', ?)",
                (project, author, f"deploy key {s.SLACK_TOKEN}"),
            )
    finally:
        connection.close()
    code, lines = _check_db()
    assert code == 1
    assert not any(s.SLACK_TOKEN in line or s.MARK in line for line in lines)


def test_k7_check_db_is_clean_on_the_test_data(_temporary_database, fixture_accounts):
    code, lines = _check_db()
    assert code == 0
    assert lines[-1] == "0 raw secrets."


def test_k7_jira_test_data_is_stored_masked(_temporary_database, fixture_accounts):
    connection = connect(_temporary_database)
    try:
        texts = [row[0] for row in connection.execute("SELECT clean_text FROM jira_items")]
        statuses = dict(connection.execute("SELECT jira_id, status FROM jira_projects"))
    finally:
        connection.close()
    assert texts, "S5-01 writes a small Jira test data set together with the test accounts (fixture_accounts)"
    assert any(s.REDACTED in text for text in texts), "one test comment holds a masked secret"
    assert statuses == {"10001": "allowed", "10002": "allowed", "10003": "blocked", "10004": "excluded"}


# --- K9 oauth_state ------------------------------------------------------------------------------------------------

@pytest.fixture
def state_db(_temporary_database, fixture_accounts):
    connection = connect(_temporary_database)
    yield connection
    connection.close()


def test_k9_state_is_single_use(state_db):
    from app.accounts import oauth_state
    ali = person_id(state_db, "ali")
    state = oauth_state.new_state(state_db, ali, "slack", NOW)
    assert isinstance(state, str) and len(state) >= 40
    assert oauth_state.consume_state(state_db, state, "slack", ali, NOW + timedelta(minutes=1)) is True
    assert oauth_state.consume_state(state_db, state, "slack", ali, NOW + timedelta(minutes=2)) is False


def test_k9_state_expires_after_ten_minutes(state_db):
    from app.accounts import oauth_state
    ali = person_id(state_db, "ali")
    state = oauth_state.new_state(state_db, ali, "jira", NOW)
    assert oauth_state.consume_state(state_db, state, "jira", ali, NOW + timedelta(minutes=10, seconds=1)) is False


@pytest.mark.parametrize("wrong", ["person", "provider", "unknown"])
def test_k9_state_is_bound_to_person_and_provider(state_db, wrong):
    from app.accounts import oauth_state
    ali, ayse = person_id(state_db, "ali"), person_id(state_db, "ayse")
    state = oauth_state.new_state(state_db, ali, "slack", NOW)
    if wrong == "person":
        ok = oauth_state.consume_state(state_db, state, "slack", ayse, NOW)
    elif wrong == "provider":
        ok = oauth_state.consume_state(state_db, state, "jira", ali, NOW)
    else:
        ok = oauth_state.consume_state(state_db, state + "x", "slack", ali, NOW)
    assert ok is False
    # a failed try does not burn the state of the right person
    assert oauth_state.consume_state(state_db, state, "slack", ali, NOW) is True


def test_k9_state_is_stored_only_as_sha256(state_db):
    from app.accounts import oauth_state
    ali = person_id(state_db, "ali")
    state = oauth_state.new_state(state_db, ali, "slack", NOW)
    rows = state_db.execute("SELECT * FROM oauth_states").fetchall()
    assert not any(state in str(value) for row in rows for value in row)
    hashes = [row[0] for row in state_db.execute("SELECT state_hash FROM oauth_states")]
    assert hashlib.sha256(state.encode()).hexdigest() in hashes
