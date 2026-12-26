"""S6-02 acceptance tests: repo allow list, collaborator sync, Connect GitHub, `repo:` targets.

Written from the card and the fixed technical interface (S6-02-TEKNIK-ARAYUZ) before the code exists. Test data:
- the S6-01 fake GitHub (tests/fake_github.py: org acme-test, repos 5001 payments, 5002 infra, 5003 hr-tools,
  users 7001 ali-dev ... 7005 outside-guest) for the sync, and
- a small "world" written straight into the temporary database for the question-time tests: ali is linked to 7001, ayse
  to 7002; payments (5001) and infra (5002) are allowed, hr-tools (5003) is excluded, vault (5004) is blocked.

No test goes to a real GitHub, Slack, Jira or AI, and none depends on a developer's .env: every GitHub setting is set
here. New modules are imported lazily (inside helpers), so one missing module fails only the tests that need it.

K1 new repo excluded, blocked never allowed        K5 the repo list = the question-time decision; folders
K2 collaborator sync, Remove deletes               K6 #dev / @DEV questions unchanged
K3 Connect GitHub (all codes, no secret stored)    K7 admin endpoints, blocked only as a number
K4 `repo:` questions: three refusal codes, one body, the AI is never called
"""
import importlib
import json
import logging
import re
import socket
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

from app import ai, gateway, settings, sync_scheduler
from app.accounts.commands import run_command
from app.accounts.rules import hash_session_token
from app.database.schema import SCHEMA_VERSION, connect
from app.github_connector.client import GitHubError, HttpxGitHubClient
from app.main import app
from tests import fake_github
from tests.fake_github import FakeGitHub

ASK = "/api/ask"
NOW = datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc)
BASE = "http://localhost:5173"

NEW_NO_ACCESS_ANSWER = "There is no channel, project or repository you can ask about with this name."
NEW_NEEDS_TARGET_ANSWER = "Which channel, project or repository? Pick one with #, @ or repo:."
NEW_NO_FILES_ANSWER = "No files were found for this question."
NOT_FOUND_MESSAGE = "There is no such repository."
ZERO_SECURITY = {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}

ALI_GH, AYSE_GH, MERT_GH, DENIZ_GH, GUEST_GH = "7001", "7002", "7003", "7004", "7005"
PAYMENTS, INFRA, HR_TOOLS, VAULT = "5001", "5002", "5003", "5004"


def _now():
    return NOW


# --- lazy modules (a missing module fails only the tests that use it) --------------------------------------------------

def github_sync():
    return importlib.import_module("app.github_connector.sync")


def connect_github():
    return importlib.import_module("app.accounts.connect_github")


def targets():
    return importlib.import_module("app.data_selection.github")


def admin_module():
    return importlib.import_module("app.github_connector.admin")


# --- database helpers --------------------------------------------------------------------------------------------------

def rows(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def put_user(github_id, login):
    execute("INSERT OR REPLACE INTO github_users (github_id, login) VALUES (?, ?)", (github_id, login))


def put_repo(repo_id, name, status, full_name=None):
    execute(
        "INSERT OR REPLACE INTO github_repos (repo_id, full_name, name, status, default_branch) "
        "VALUES (?, ?, ?, ?, 'main')",
        (repo_id, full_name or f"{fake_github.ORG}/{name}", name, status),
    )


def put_collab(repo_id, github_id, permission="read"):
    execute("INSERT OR REPLACE INTO github_collaborators (repo_id, github_id, permission) VALUES (?, ?, ?)",
            (repo_id, github_id, permission))


def put_file(repo_id, path, skipped=None, text="x = 1\n"):
    execute(
        "INSERT OR REPLACE INTO github_files (repo_id, path, blob_sha, size, skipped, clean_text) VALUES (?, ?, ?, ?, ?, ?)",
        (repo_id, path, "a" * 40, len(text), skipped, None if skipped else text),
    )


def put_map_line(repo_id, path, line="a line"):
    execute("INSERT OR REPLACE INTO repo_map (repo_id, path, line, updated_at) VALUES (?, ?, ?, ?)",
            (repo_id, path, line, NOW.isoformat()))


def link_github(username, github_id, method="admin"):
    execute(
        "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
        "SELECT id, 'github', ?, ?, ? FROM people WHERE username = ?",
        (github_id, method, NOW.isoformat(), username),
    )


def github_links(username):
    return rows(
        "SELECT source_account_id, link_method FROM linked_accounts a JOIN people p ON p.id = a.person_id "
        "WHERE p.username = ? AND a.source = 'github'", (username,))


def links(username, source):
    return rows(
        "SELECT source_account_id, link_method FROM linked_accounts a JOIN people p ON p.id = a.person_id "
        "WHERE p.username = ? AND a.source = ?", (username, source))


def put_world(*, link=True):
    """The question-time world described in the module docstring. Needs fixture_accounts (client_as has it)."""
    for github_id, login in fake_github.USERS:
        put_user(str(github_id), login)
    put_repo(PAYMENTS, "payments", "allowed")
    put_repo(INFRA, "infra", "allowed")
    put_repo(HR_TOOLS, "hr-tools", "excluded")
    put_repo(VAULT, "vault", "blocked")
    for repo_id, github_id, permission in [
        (PAYMENTS, ALI_GH, "admin"), (PAYMENTS, AYSE_GH, "write"), (PAYMENTS, MERT_GH, "read"),
        (PAYMENTS, GUEST_GH, "triage"),
        (INFRA, AYSE_GH, "maintain"),
        (HR_TOOLS, ALI_GH, "read"), (HR_TOOLS, DENIZ_GH, "admin"),
        (VAULT, ALI_GH, "read"),
    ]:
        put_collab(repo_id, github_id, permission)
    if link:
        link_github("ali", ALI_GH)
        link_github("ayse", AYSE_GH)


def github_snapshot():
    return {
        table: rows(f"SELECT * FROM {table} ORDER BY 1, 2")
        for table in ("github_repos", "github_users", "github_collaborators", "github_files", "repo_map")
    }


def sync_rows(source="github"):
    return rows("SELECT source, trigger, result, error_kind FROM sync_runs WHERE source = ? ORDER BY id", (source,))


def audit_rows(step):
    return rows(
        "SELECT person_id, request_id, decision, reason_code, channel_count, user_count, membership_count, "
        "blocked_count, message_count FROM audit_events WHERE step = ? ORDER BY id", (step,))


# --- settings and fakes ------------------------------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def _github_settings_and_no_real_services(monkeypatch):
    """GitHub is off and every client fails loudly, whatever the developer's .env says."""
    for name, value in {
        "GITHUB_TOKEN": "", "GITHUB_ORG": "", "BLOCKED_GITHUB_REPOS": [], "GITHUB_CLIENT_ID": "",
        "GITHUB_CLIENT_SECRET": "", "GITHUB_REDIRECT_URI": "http://localhost:8000/api/github/callback",
        "SLACK_BOT_TOKEN": "", "JIRA_BASE_URL": "", "PUBLIC_BASE_URL": BASE,
    }.items():
        monkeypatch.setattr(settings, name, value)

    def no_real_client(*args, **kwargs):
        raise AssertionError("a test tried to build a real Slack, Jira or GitHub client")

    monkeypatch.setattr(sync_scheduler, "make_slack_client", no_real_client)
    monkeypatch.setattr(sync_scheduler, "make_jira_client", no_real_client)
    monkeypatch.setattr(sync_scheduler, "make_github_client", no_real_client, raising=False)
    real_connect = socket.socket.connect

    def refuse(self, address, *args, **kwargs):
        host = address[0] if isinstance(address, tuple) else address
        if host in ("127.0.0.1", "::1", "localhost"):
            return real_connect(self, address, *args, **kwargs)
        raise AssertionError("a test tried to open a real network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    yield
    sync_scheduler.wait_idle(10)


def github_on(monkeypatch, blocked=()):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    monkeypatch.setattr(settings, "GITHUB_ORG", fake_github.ORG)
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", list(blocked))


def gh_client(fake=None):
    fake = fake or FakeGitHub()
    return HttpxGitHubClient(fake_github.TOKEN, lambda seconds: None, transport=fake.transport())


def scheduler_uses(monkeypatch, fake):
    """sync_scheduler.make_github_client() gives a fresh client on the given fake (a started sync closes its client)."""
    monkeypatch.setattr(sync_scheduler, "make_github_client", lambda: gh_client(fake), raising=False)


def run_sync(client, trigger="auto", now=_now):
    connection = connect(settings.DATABASE_PATH)
    try:
        return github_sync().run_github_sync(connection, now, trigger, client=client)
    finally:
        connection.close()


class Wrapped:
    """A client that forwards to a real one but can fail on chosen calls."""

    def __init__(self, inner, fail_collaborators_of=(), org_error=None):
        self._inner = inner
        self._fail = set(fail_collaborators_of)
        self._org_error = org_error

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def org_repos(self, org):
        if self._org_error is not None:
            raise self._org_error
        return self._inner.org_repos(org)

    def collaborators(self, full_name):
        if full_name.split("/")[1] in self._fail:
            raise GitHubError("http_500")
        return self._inner.collaborators(full_name)


class Stub:
    """A client with fixed answers (for odd org lists)."""

    def __init__(self, repos, collaborators=None):
        self.repos = repos
        self.collab = collaborators or {}
        self.asked = []

    def org_repos(self, org):
        return self.repos

    def collaborators(self, full_name):
        self.asked.append(full_name)
        return self.collab.get(full_name, [])


def repo_item(repo_id, full_name, branch="main"):
    return {"id": repo_id, "name": full_name.split("/")[-1], "full_name": full_name, "default_branch": branch}


# --- request helpers ---------------------------------------------------------------------------------------------------

def ask(client, question):
    response = client.post(ASK, json={"question": question})
    assert response.status_code == 200, response.text
    return response.json()


def without_id(body):
    return {key: value for key, value in body.items() if key != "request_id"}


def events_of(request_id):
    return rows("SELECT step, decision, reason_code, channel_id FROM audit_events WHERE request_id = ? ORDER BY id",
                (request_id,))


def last_event(request_id):
    return events_of(request_id)[-1][:3]


def assert_no_access(body):
    assert body["status"] == "no_access", body
    assert body["answer"] == NEW_NO_ACCESS_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY


def plain_client():
    return TestClient(app, base_url="https://testserver")


# =====================================================================================================================
# Schema 13 (TEKNIK-ARAYUZ section 1)
# =====================================================================================================================

# The tables and their column counts at schema 12: schema 13 adds no table and no column.
SCHEMA_12_COLUMNS = {
    # S6-18 (schema 14) adds audit_events.output_cleaned: 18 -> 19.
    "actions": 14, "ai_calls": 9, "assistant_notifications": 7, "assistant_seen": 3, "audit_events": 20,  # S6-26: + caution_count
    "channel_memberships": 3, "channels": 4, "detector_measurements": 8, "detector_scores": 8,
    "github_collaborators": 3, "github_files": 9, "github_repos": 9, "github_users": 2, "invitations": 7,
    "jira_items": 14,  # S6-10: + status
     "jira_project_access": 3, "jira_projects": 4, "jira_users": 3, "linked_accounts": 6,
    "masked_texts": 4, "messages": 12, "oauth_states": 7, "people": 7, "repo_map": 6, "repo_map_updates": 9,
    "sessions": 6, "slack_users": 4, "suspicious_messages": 7, "sync_runs": 9,
}


def test_schema_version_is_13_and_the_database_carries_it():
    assert SCHEMA_VERSION == 18  # S7-04 18; S6-10 17; S6-18 made it 14, S6-04 15, S6-26 16 (01-ORTAK-KURALLAR §3)
    assert rows("PRAGMA user_version") == [(SCHEMA_VERSION,)]


def test_schema_adds_no_table_and_no_column():
    names = [r[0] for r in rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
    assert sorted(names) == sorted(SCHEMA_12_COLUMNS)
    for table, count in SCHEMA_12_COLUMNS.items():
        assert len(rows(f"PRAGMA table_info({table})")) == count, table


@pytest.mark.parametrize("provider, accepted", [
    ("slack", True), ("jira", True), ("github", True), ("gitlab", False), ("", False), ("GITHUB", False),
])
def test_schema_oauth_states_provider_check(fixture_accounts, provider, accepted):
    person_id = rows("SELECT id FROM people WHERE username = 'ali'")[0][0]
    sql = ("INSERT INTO oauth_states (person_id, provider, state_hash, created_at, expires_at) "
           "VALUES (?, ?, ?, 'x', 'y')")
    if accepted:
        execute(sql, (person_id, provider, "h-" + provider))
        assert rows("SELECT provider FROM oauth_states") == [(provider,)]
    else:
        with pytest.raises(sqlite3.IntegrityError):
            execute(sql, (person_id, provider, "h-bad"))


@pytest.mark.parametrize("source, accepted", [
    ("slack", True), ("jira", True), ("github", True), ("gitlab", False), ("", False), ("Github", False),
])
def test_schema_sync_runs_source_check(source, accepted):
    sql = "INSERT INTO sync_runs (source, trigger, started_at) VALUES (?, 'auto', 'x')"
    if accepted:
        execute(sql, (source,))
        assert rows("SELECT source FROM sync_runs") == [(source,)]
    else:
        with pytest.raises(sqlite3.IntegrityError):
            execute(sql, (source,))


# =====================================================================================================================
# Targets and the access rule (TEKNIK-ARAYUZ section 3), pure functions
# =====================================================================================================================

@pytest.mark.parametrize("question, expected", [
    ("repo:payments nedir?", [("payments", None)]),
    ("What is REPO:Payments?", [("payments", None)]),
    ("Repo:PAYMENTS", [("payments", None)]),
    ("repo:payments.", [("payments", None)]),
    ("repo:payments...", [("payments", None)]),
    ("(repo:payments)", [("payments", None)]),
    ('"repo:payments"', [("payments", None)]),
    ("repo:payments, ve infra", [("payments", None)]),
    ("repo:hr-tools", [("hr-tools", None)]),
    ("repo:my_repo.v2 ne yapar", [("my_repo.v2", None)]),
    ("myrepo:payments", []),
    ("2repo:payments", []),
    ("xrepo:payments", []),
    ("repo: payments", []),
    ("repo:", []),
    ("repo:.", []),
    ("repo:...", []),
    ("repo:payments/src", [("payments", None)]),
    ("repo:payments repo:infra", [("payments", None), ("infra", None)]),
    ("repo:payments repo:PAYMENTS repo:infra", [("payments", None), ("infra", None)]),
    ("repo:infra repo:payments", [("infra", None), ("payments", None)]),
    ("hiçbir hedef yok", []),
])
def test_targets_parser_names(question, expected):
    found = targets().repo_targets_in_question(question)
    assert [(t.name, t.folder) for t in found] == expected
    assert targets().repo_names_in_question(question) == [name for name, _ in expected]


@pytest.mark.parametrize("question, expected", [
    ("repo:payments /src/refunds", ("payments", "src/refunds/")),
    ("repo:payments /src/refunds/", ("payments", "src/refunds/")),
    ("repo:payments src/refunds", ("payments", None)),
    ("repo:payments /", ("payments", None)),
    ("repo:payments //", ("payments", None)),
    ("repo:payments   /src", ("payments", "src/")),
    ("repo:payments\t/src", ("payments", "src/")),
    ("repo:payments\n/src", ("payments", None)),
    ("repo:payments what /src/refunds", ("payments", None)),
    ("repo:payments /a//b", ("payments", "a//b/")),
    ("repo:payments /a/b/c.py", ("payments", "a/b/c.py/")),
])
def test_targets_parser_folder(question, expected):
    found = targets().repo_targets_in_question(question)
    assert [(t.name, t.folder) for t in found] == [expected]


def test_targets_parser_folder_with_dotdot_is_kept_as_written_not_an_error():
    found = targets().repo_targets_in_question("repo:payments /src/../x")
    assert [(t.name, t.folder) for t in found] == [("payments", "src/../x/")]


def test_targets_the_first_occurrence_of_a_name_wins_its_folder():
    found = targets().repo_targets_in_question("repo:payments /src repo:payments /docs repo:infra /deploy")
    assert [(t.name, t.folder) for t in found] == [("payments", "src/"), ("infra", "deploy/")]


def test_targets_repo_target_is_a_frozen_dataclass():
    target = targets().RepoTarget(name="payments", folder=None)
    with pytest.raises(Exception):
        target.name = "x"


REPOS = [("5001", "payments", "allowed"), ("5002", "infra", "allowed"), ("5003", "hr-tools", "excluded"),
         ("5004", "vault", "blocked")]


def decide(names, repos=REPOS, collab=("5001",), github_id="7001"):
    return targets().decide_repo_access(names, repos, collab, github_id)


def test_targets_rule_no_names_passes_even_without_an_account():
    decision = targets().decide_repo_access([], REPOS, (), None)
    assert decision.reason_code is None and decision.channel_ids == ()


@pytest.mark.parametrize("github_id", [None, ""])
def test_targets_rule_no_account_is_first(github_id):
    # NO_GITHUB_ACCOUNT beats REPO_NOT_ALLOWED: the person is not told whether the name exists
    assert targets().decide_repo_access(["nothere"], REPOS, (), github_id).reason_code == "NO_GITHUB_ACCOUNT"
    assert targets().decide_repo_access(["payments"], REPOS, ("5001",), github_id).reason_code == "NO_GITHUB_ACCOUNT"


@pytest.mark.parametrize("names", [["nothere"], ["hr-tools"], ["vault"], ["payments", "hr-tools"], ["hr-tools", "infra"]])
def test_targets_rule_repo_not_allowed(names):
    assert decide(names, collab=("5001", "5002", "5003", "5004")).reason_code == "REPO_NOT_ALLOWED"


def test_targets_rule_two_rows_with_one_name_are_refused():
    repos = REPOS + [("5009", "payments", "allowed")]
    assert decide(["payments"], repos, collab=("5001", "5009")).reason_code == "REPO_NOT_ALLOWED"


def test_targets_rule_not_a_collaborator():
    assert decide(["infra"], collab=("5001",)).reason_code == "NOT_REPO_COLLABORATOR"
    assert decide(["payments", "infra"], collab=("5001",)).reason_code == "NOT_REPO_COLLABORATOR"


def test_targets_rule_passes_with_repo_ids_in_name_order():
    decision = decide(["infra", "payments"], collab=("5001", "5002"))
    assert decision.reason_code is None
    assert decision.channel_ids == ("5002", "5001")


def test_targets_rule_a_collaborator_of_an_excluded_repo_still_gets_nothing():
    assert decide(["hr-tools"], collab=("5003",)).reason_code == "REPO_NOT_ALLOWED"


def test_targets_rule_an_empty_repo_table_is_repo_not_allowed():
    assert targets().decide_repo_access(["payments"], [], ("5001",), "7001").reason_code == "REPO_NOT_ALLOWED"


def test_targets_question_time_repos_follow_table_settings_and_configuration(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    connection = connect(settings.DATABASE_PATH)
    try:
        found = targets().question_time_repos(connection)
        assert [(r[0], r[1]) for r in found] == [(PAYMENTS, "payments"), (INFRA, "infra"), (HR_TOOLS, "hr-tools"),
                                                  (VAULT, "vault")]
        status = {r[1]: r[2] for r in found}
        assert status == {"payments": "allowed", "infra": "allowed", "hr-tools": "excluded", "vault": "blocked"}
        # a blocked id given by the caller overrides the setting
        status = {r[1]: r[2] for r in targets().question_time_repos(connection, blocked_repos=[INFRA])}
        assert status["infra"] != "allowed" and status["payments"] == "allowed"
        # the setting is read at call time and wins over the table
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [PAYMENTS])
        status = {r[1]: r[2] for r in targets().question_time_repos(connection)}
        assert status["payments"] != "allowed" and status["infra"] == "allowed"
        # a blocked list that is not digits makes every row blocked (fail-closed)
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["payments"])
        assert {r[2] for r in targets().question_time_repos(connection)} == {"blocked"}
        # GitHub off: no row reads allowed
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
        monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
        assert "allowed" not in {r[2] for r in targets().question_time_repos(connection)}
    finally:
        connection.close()


def test_targets_collaborator_repo_ids_and_listing(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    connection = connect(settings.DATABASE_PATH)
    try:
        assert targets().collaborator_repo_ids(connection, ALI_GH) == frozenset({PAYMENTS, HR_TOOLS, VAULT})
        assert targets().collaborator_repo_ids(connection, "9999") == frozenset()
        assert targets().listable_repo_names(connection, ALI_GH) == ["payments"]
        assert targets().listable_repo_names(connection, AYSE_GH) == ["infra", "payments"]
        assert targets().listable_repo_names(connection, None) == []
        assert targets().listable_repo_names(connection, "") == []
        assert targets().repo_folders(connection, PAYMENTS) == []
    finally:
        connection.close()


def test_targets_a_repo_whose_name_cannot_be_written_as_a_target_is_not_listed(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    put_repo("5010", "bad name", "allowed")
    put_collab("5010", ALI_GH)
    connection = connect(settings.DATABASE_PATH)
    try:
        assert targets().listable_repo_names(connection, ALI_GH) == ["payments"]
    finally:
        connection.close()


def test_targets_decide_github_access_reads_the_database_each_time(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    connection = connect(settings.DATABASE_PATH)
    try:
        question = "What is in repo:payments?"
        assert targets().decide_github_access(connection, question, ALI_GH).channel_ids == (PAYMENTS,)
        assert targets().decide_github_access(connection, "no repo here", None).reason_code is None
        execute("DELETE FROM github_collaborators WHERE repo_id = ? AND github_id = ?", (PAYMENTS, ALI_GH))
        assert targets().decide_github_access(connection, question, ALI_GH).reason_code == "NOT_REPO_COLLABORATOR"
        assert targets().decide_github_access(connection, question, None).reason_code == "NO_GITHUB_ACCOUNT"
    finally:
        connection.close()


def test_targets_repo_folders_are_every_directory_prefix_of_unskipped_files(fixture_accounts):
    put_world()
    put_file(PAYMENTS, "README.md")
    put_file(PAYMENTS, "src/refunds/service.py")
    put_file(PAYMENTS, "src/payments/charge.py")
    put_file(PAYMENTS, "src/payments/deep/er/x.py")
    put_file(PAYMENTS, "secrets/prod.env", skipped="secret_file")
    put_file(PAYMENTS, "assets/logo.png", skipped="binary")
    put_file(PAYMENTS, "src/big/blob.txt", skipped="too_large")
    put_file(INFRA, "deploy/deploy.sh")
    connection = connect(settings.DATABASE_PATH)
    try:
        assert targets().repo_folders(connection, PAYMENTS) == [
            "src/", "src/payments/", "src/payments/deep/", "src/payments/deep/er/", "src/refunds/"]
        assert targets().repo_folders(connection, INFRA) == ["deploy/"]
        assert targets().repo_folders(connection, "no-such") == []
    finally:
        connection.close()


# =====================================================================================================================
# Gateway constants, person and login (sections 4 and 5)
# =====================================================================================================================

def test_gateway_constants_are_the_new_sentences():
    assert gateway.NO_ACCESS_ANSWER == NEW_NO_ACCESS_ANSWER
    assert gateway.NEEDS_TARGET_ANSWER == NEW_NEEDS_TARGET_ANSWER
    assert gateway.NO_FILES_ANSWER == NEW_NO_FILES_ANSWER


def test_gateway_request_context_has_readable_repo_ids_defaulting_to_none():
    context = gateway.RequestContext(question="x", person=None)
    assert context.readable_repo_ids is None


def test_person_has_a_github_account_id_defaulting_to_none():
    from app.accounts.rules import SignedInPerson

    person = SignedInPerson(id=1, username="ali", display_name="Ali", role="user", slack_user_id=None)
    assert person.github_account_id is None


def test_login_and_me_carry_github_linked(client_as):
    assert client_as("ali").get("/api/auth/me").json()["github_linked"] is False
    link_github("ali", ALI_GH)
    client = client_as("ali")
    me = client.get("/api/auth/me").json()
    assert me == {"username": "ali", "name": "Ali Kaya", "role": "user", "slack_linked": True, "jira_linked": True,
                  "github_linked": True}
    # the login answer has the same shape
    anonymous = plain_client()
    login = anonymous.post("/api/auth/login", json={"username": "ayse", "password": "TEST-password-2026"})
    assert login.status_code == 200
    assert login.json()["github_linked"] is False
    assert set(login.json()) == {"username", "name", "role", "slack_linked", "jira_linked", "github_linked"}


def test_the_admin_people_list_does_not_change(client_as):
    link_github("ali", ALI_GH)
    body = client_as("admin").get("/api/admin/people").json()
    assert "github_linked" not in json.dumps(body)


# =====================================================================================================================
# K4: `repo:` questions through POST /api/ask
# =====================================================================================================================

def test_k4_ali_asks_payments_repo_only_gets_the_placeholder_answer_and_no_ai(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), "repo:payments nasıl çalışıyor?")
    assert body["status"] == "ok"
    assert body["answer"] == NEW_NO_FILES_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY
    assert sent_to_ai == [] and ai.fake_call_count() == 0
    events = events_of(body["request_id"])
    assert [e[:2] for e in events] == [("identity", "passed"), ("authorization", "passed"),
                                       ("data_selection", "stopped")]
    assert events[-1][2] == "NO_GITHUB_DATA"
    assert all(e[3] is None for e in events)  # channel_id stays the Slack one or NULL
    assert rows("SELECT COUNT(*) FROM ai_calls") == [(0,)]
    assert rows("SELECT COUNT(*) FROM masked_texts") == [(0,)]


@pytest.mark.parametrize("question", [
    "REPO:PAYMENTS what is it?", "Repo:Payments nedir", "repo:payments. nedir", "(repo:payments) nedir",
    "repo:payments /src/refunds nedir", "repo:payments /does/not/exist nedir",
])
def test_k4_spelling_variants_of_an_allowed_repo_pass(client_as, monkeypatch, sent_to_ai, question):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), question)
    assert body["status"] == "ok" and body["answer"] == NEW_NO_FILES_ANSWER
    assert sent_to_ai == []


@pytest.mark.parametrize("who, question, reason", [
    ("admin", "repo:payments nedir?", "NO_GITHUB_ACCOUNT"),
    ("admin", "repo:nothere nedir?", "NO_GITHUB_ACCOUNT"),
    ("admin", "repo:hr-tools nedir?", "NO_GITHUB_ACCOUNT"),
    ("unlinked", "repo:payments nedir?", "NO_GITHUB_ACCOUNT"),
    ("ali", "repo:nothere nedir?", "REPO_NOT_ALLOWED"),
    ("ali", "repo:hr-tools nedir?", "REPO_NOT_ALLOWED"),   # excluded, and ali is a collaborator
    ("ali", "repo:vault nedir?", "REPO_NOT_ALLOWED"),      # blocked row, and ali is a collaborator
    ("ayse", "repo:hr-tools nedir?", "REPO_NOT_ALLOWED"),
    ("ali", "repo:infra nedir?", "NOT_REPO_COLLABORATOR"),
    ("ali", "repo:payments repo:infra nedir?", "NOT_REPO_COLLABORATOR"),
    ("ali", "repo:payments repo:hr-tools nedir?", "REPO_NOT_ALLOWED"),
    ("ali", "repo:hr-tools repo:infra nedir?", "REPO_NOT_ALLOWED"),
])
def test_k4_refusals_have_a_reason_one_body_and_no_ai(client_as, monkeypatch, sent_to_ai, who, question, reason):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as(who), question)
    assert_no_access(body)
    assert sent_to_ai == [] and ai.fake_call_count() == 0
    assert last_event(body["request_id"]) == ("authorization", "stopped", reason)
    assert rows("SELECT COUNT(*) FROM ai_calls") == [(0,)] and rows("SELECT COUNT(*) FROM masked_texts") == [(0,)]


def test_k4_every_refusal_body_is_identical_except_the_request_id(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    ali, admin = client_as("ali"), client_as("admin")
    bodies = [
        without_id(ask(admin, "repo:payments nedir?")),    # NO_GITHUB_ACCOUNT
        without_id(ask(ali, "repo:nothere nedir?")),       # unknown
        without_id(ask(ali, "repo:hr-tools nedir?")),      # excluded
        without_id(ask(ali, "repo:vault nedir?")),         # blocked
        without_id(ask(ali, "repo:infra nedir?")),         # not a collaborator
    ]
    assert all(b == bodies[0] for b in bodies)
    assert bodies[0]["answer"] == NEW_NO_ACCESS_ANSWER
    assert sent_to_ai == []


def test_k4_the_blocked_setting_wins_at_question_time_without_a_database_change(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    client = client_as("ayse")
    assert ask(client, "repo:infra nedir?")["status"] == "ok"
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [INFRA])
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (INFRA,)) == [("allowed",)]
    body = ask(client, "repo:infra nedir?")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "REPO_NOT_ALLOWED"
    assert sent_to_ai == []


def test_k4_an_invalid_blocked_list_refuses_every_repo(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["payments"])
    body = ask(client_as("ali"), "repo:payments nedir?")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "REPO_NOT_ALLOWED"


def test_k4_an_empty_github_token_closes_every_repo(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    client = client_as("ali")
    assert ask(client, "repo:payments nedir?")["status"] == "ok"
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    body = ask(client, "repo:payments nedir?")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "REPO_NOT_ALLOWED"
    assert sent_to_ai == []


def test_k4_a_repo_name_on_two_rows_is_refused(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    put_repo("5009", "payments", "allowed", full_name="acme-test/Payments-Copy")
    put_collab("5009", ALI_GH)
    body = ask(client_as("ali"), "repo:payments nedir?")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "REPO_NOT_ALLOWED"


def test_k4_any_collaborator_permission_is_enough(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    link_github("unlinked", MERT_GH)  # mert: read
    assert ask(client_as("unlinked"), "repo:payments nedir?")["status"] == "ok"
    execute("UPDATE github_collaborators SET permission = 'triage' WHERE repo_id = ? AND github_id = ?",
            (PAYMENTS, MERT_GH))
    assert ask(client_as("unlinked"), "repo:payments nedir?")["status"] == "ok"


def test_k4_the_decision_is_made_again_on_every_question(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    client = client_as("ali")
    assert ask(client, "repo:payments nedir?")["status"] == "ok"
    execute("DELETE FROM github_collaborators WHERE repo_id = ? AND github_id = ?", (PAYMENTS, ALI_GH))
    body = ask(client, "repo:payments nedir?")
    assert last_event(body["request_id"])[2] == "NOT_REPO_COLLABORATOR"
    execute("DELETE FROM linked_accounts WHERE source = 'github' AND source_account_id = ?", (ALI_GH,))
    body = ask(client, "repo:payments nedir?")
    assert last_event(body["request_id"])[2] == "NO_GITHUB_ACCOUNT"


def test_k4_a_repo_question_needs_no_slack_account(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    link_github("unlinked", MERT_GH)
    body = ask(client_as("unlinked"), "repo:payments nedir?")  # unlinked has no Slack and no Jira account
    assert body["status"] == "ok" and body["answer"] == NEW_NO_FILES_ANSWER
    assert last_event(body["request_id"])[2] == "NO_GITHUB_DATA"


@pytest.mark.parametrize("question", ["bir şey özetle", "myrepo:payments nedir", "repo: payments nedir",
                                       "repo:  nedir", "2repo:payments", "ne var ne yok?"])
def test_k4_no_target_asks_which_one_with_the_new_sentence(client_as, monkeypatch, sent_to_ai, question):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), question)
    assert body["status"] == "needs_target"
    assert body["answer"] == NEW_NEEDS_TARGET_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == [] and body["security"] == ZERO_SECURITY
    assert last_event(body["request_id"]) == ("data_selection", "stopped", "NO_TARGET")
    assert sent_to_ai == []


def test_k4_the_old_sentences_are_gone():
    assert "or project you can ask" not in gateway.NO_ACCESS_ANSWER
    assert gateway.NO_ACCESS_ANSWER != "There is no channel or project you can ask about with this name."
    assert gateway.NEEDS_TARGET_ANSWER != "Which channel or project? Pick one with # or @."


def test_k4_the_slack_rules_come_first_then_jira_then_github(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    ali = client_as("ali")
    # Slack first: ali is not a member of #yonetim
    body = ask(ali, "repo:infra ve #yonetim'i özetle")
    assert last_event(body["request_id"])[2] == "NOT_CHANNEL_MEMBER"
    # Jira before GitHub: ali is not a member of OPS
    body = ask(ali, "repo:infra ve @OPS'u özetle")
    assert last_event(body["request_id"])[2] == "NOT_PROJECT_MEMBER"
    # a refused repo refuses a question whose Slack and Jira parts would pass
    body = ask(ali, "repo:infra ve #dev ile @DEV'i özetle")
    assert_no_access(body)
    assert last_event(body["request_id"])[2] == "NOT_REPO_COLLABORATOR"
    assert sent_to_ai == []


def test_k4_a_repo_next_to_a_slack_channel_runs_the_slack_part(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), "repo:payments ve #dev'i özetle")
    assert body["status"] == "ok"
    assert body["sources"] and {s["channel"] for s in body["sources"]} == {"dev"}
    assert body["answer"] != NEW_NO_FILES_ANSWER
    assert len(sent_to_ai) == 1


def test_k4_a_repo_next_to_a_jira_project_runs_the_jira_part(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), "repo:payments ve @DEV'i özetle")
    assert body["status"] == "ok"
    assert body["sources"] and {s["source"] for s in body["sources"]} == {"jira"}
    assert len(sent_to_ai) == 1


def test_k4_a_repo_question_with_a_secret_in_it_still_never_reaches_the_ai(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), "repo:payments password=EXAMPLE-hunter2-not-real nedir?")
    assert body["status"] == "ok" and body["answer"] == NEW_NO_FILES_ANSWER
    assert sent_to_ai == []


def test_k4_the_refusal_writes_no_repo_name_to_the_audit_log(client_as, monkeypatch, sent_to_ai):
    put_world()
    github_on(monkeypatch)
    body = ask(client_as("ali"), "repo:vault nedir?")
    assert_no_access(body)
    dump = json.dumps(rows("SELECT * FROM audit_events WHERE request_id = ?", (body["request_id"],)))
    assert "vault" not in dump and VAULT not in dump


# =====================================================================================================================
# K5: the repo list equals the question-time decision; folders
# =====================================================================================================================

REPO_NAMES = ["payments", "infra", "hr-tools", "vault", "nothere"]


def apply_scenario(scenario, monkeypatch):
    if scenario == "blocked_setting":
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [INFRA])
    elif scenario == "github_off":
        monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    elif scenario == "collaborator_removed":
        execute("DELETE FROM github_collaborators WHERE repo_id = ? AND github_id = ?", (PAYMENTS, ALI_GH))
    elif scenario == "broken_blocked_list":
        monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["payments"])
    elif scenario == "duplicate_name":
        put_repo("5009", "payments", "allowed", full_name="acme-test/Payments-Copy")
        put_collab("5009", ALI_GH)
        put_collab("5009", AYSE_GH)
    elif scenario == "excluded_now":
        execute("UPDATE github_repos SET status = 'excluded' WHERE repo_id = ?", (INFRA,))
    elif scenario == "link_removed":
        execute("DELETE FROM linked_accounts WHERE source = 'github' AND source_account_id = ?", (AYSE_GH,))
    else:
        assert scenario == "default"


@pytest.mark.parametrize("scenario", [
    "default", "blocked_setting", "github_off", "collaborator_removed", "broken_blocked_list", "duplicate_name",
    "excluded_now", "link_removed",
])
@pytest.mark.parametrize("who", ["ali", "ayse", "admin", "unlinked"])
def test_k5_the_list_is_exactly_what_the_question_time_decision_allows(
        client_as, monkeypatch, sent_to_ai, scenario, who):
    put_world()
    github_on(monkeypatch)
    link_github("unlinked", MERT_GH)
    apply_scenario(scenario, monkeypatch)
    client = client_as(who)
    response = client.get("/api/github/repos")
    assert response.status_code == 200
    listed = [r["name"] for r in response.json()["repos"]]
    assert all(set(r) == {"name"} for r in response.json()["repos"])
    assert listed == sorted(listed)
    decided = [name for name in REPO_NAMES if ask(client, f"repo:{name} nedir?")["status"] == "ok"]
    assert sorted(decided) == listed
    assert sent_to_ai == []


def test_k5_expected_lists_of_the_default_world(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    link_github("unlinked", MERT_GH)
    expected = {"ali": ["payments"], "ayse": ["infra", "payments"], "unlinked": ["payments"], "admin": []}
    for who, names in expected.items():
        assert client_as(who).get("/api/github/repos").json() == {"repos": [{"name": n} for n in names]}


def test_k5_listing_needs_a_session_and_writes_no_audit_row(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    response = plain_client().get("/api/github/repos")
    assert response.status_code == 401 and response.json()["error"]["code"] == "UNAUTHENTICATED"
    ali = client_as("ali")  # the login writes its own audit row: count after it
    before = rows("SELECT COUNT(*) FROM audit_events")
    ali.get("/api/github/repos")
    ali.get("/api/github/repos/payments/folders")
    assert rows("SELECT COUNT(*) FROM audit_events") == before


def test_k5_folders_of_an_allowed_repo_come_from_the_unskipped_files(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    put_file(PAYMENTS, "README.md")
    put_file(PAYMENTS, "src/refunds/service.py")
    put_file(PAYMENTS, "src/payments/charge.py")
    put_file(PAYMENTS, "secrets/prod.env", skipped="secret_file")
    put_file(PAYMENTS, "assets/img/logo.png", skipped="binary")
    client = client_as("ali")
    response = client.get("/api/github/repos/payments/folders")
    assert response.status_code == 200
    assert response.json() == {"folders": ["src/", "src/payments/", "src/refunds/"]}
    assert client.get("/api/github/repos/Payments/folders").json() == response.json()  # name is case-insensitive
    assert client.get("/api/github/repos/PAYMENTS/folders").status_code == 200


def test_k5_an_allowed_repo_without_files_has_no_folders(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    response = client_as("ali").get("/api/github/repos/payments/folders")
    assert response.status_code == 200 and response.json() == {"folders": []}


def test_k5_folders_without_a_session_is_401(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    assert plain_client().get("/api/github/repos/payments/folders").status_code == 401


def test_k5_folders_of_a_repo_the_person_may_not_ask_about_is_one_404(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    for repo_id in (PAYMENTS, INFRA, HR_TOOLS, VAULT):
        put_file(repo_id, "src/secret/file.py")
    bodies = {}
    cases = {
        "unknown": ("ali", "nothere"),
        "excluded": ("ali", "hr-tools"),
        "blocked_row": ("ali", "vault"),
        "not_collaborator": ("ali", "infra"),
        "no_account": ("admin", "payments"),
        "no_account_unknown": ("admin", "nothere"),
    }
    for label, (who, name) in cases.items():
        response = client_as(who).get(f"/api/github/repos/{name}/folders")
        assert response.status_code == 404, label
        bodies[label] = response.json()
    assert all(body == bodies["unknown"] for body in bodies.values())
    assert bodies["unknown"]["error"]["code"] == "NOT_FOUND"
    assert bodies["unknown"]["error"]["message"] == NOT_FOUND_MESSAGE
    assert "folders" not in json.dumps(bodies) and "secret" not in json.dumps(bodies)


def test_k5_folders_are_404_when_blocked_by_settings_or_github_is_off(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    put_file(INFRA, "deploy/run.sh")
    client = client_as("ayse")
    assert client.get("/api/github/repos/infra/folders").status_code == 200
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [INFRA])
    assert client.get("/api/github/repos/infra/folders").status_code == 404
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert client.get("/api/github/repos/infra/folders").status_code == 404


def test_k5_a_repo_of_somebody_else_is_never_listed_even_when_the_name_is_in_the_path(client_as, monkeypatch):
    put_world()
    github_on(monkeypatch)
    assert client_as("ali").get("/api/github/repos/payments/folders").status_code == 200  # the route exists
    for path in ("infra", "INFRA", "infra%20", "..%2Finfra", "5002"):
        assert client_as("ali").get(f"/api/github/repos/{path}/folders").status_code == 404, path


# =====================================================================================================================
# K6: the old targets keep working
# =====================================================================================================================

def test_k6_hash_channel_questions_work_as_before(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#dev'i özetle")
    assert body["status"] == "ok" and body["sources"]
    assert {s["channel"] for s in body["sources"]} == {"dev"}
    assert len(sent_to_ai) == 1


def test_k6_hash_channel_questions_are_the_same_with_github_on(client_as, monkeypatch, sent_to_ai):
    before = ask(client_as("ali"), "#dev'i özetle")
    put_world()
    github_on(monkeypatch)
    after = ask(client_as("ali"), "#dev'i özetle")
    assert after["status"] == "ok"
    assert sorted(s["id"] for s in after["sources"]) == sorted(s["id"] for s in before["sources"])


def test_k6_word_form_channel_and_jira_project_questions(client_as, sent_to_ai):
    ali = client_as("ali")
    assert ask(ali, "dev kanalını özetle")["status"] == "ok"
    body = ask(ali, "@DEV'i özetle")
    assert body["status"] == "ok" and {s["source"] for s in body["sources"]} == {"jira"}
    body = ask(client_as("ayse"), "#dev ve @DEV'de bu hafta ne oldu?")
    assert body["status"] == "ok" and {s["channel"] for s in body["sources"]} == {"dev", "DEV"}


@pytest.mark.parametrize("who, question, reason", [
    ("ali", "#yonetim'i özetle", "NOT_CHANNEL_MEMBER"),
    ("ali", "#xyz'yi özetle", "CHANNEL_NOT_ALLOWED"),
    ("admin", "#dev'i özetle", "NO_SLACK_ACCOUNT"),
    ("ali", "@OPS'u özetle", "NOT_PROJECT_MEMBER"),
    ("ali", "@HR'ı özetle", "PROJECT_NOT_ALLOWED"),
    ("admin", "@DEV'i özetle", "NO_JIRA_ACCOUNT"),
])
def test_k6_old_refusals_keep_their_reason_codes(client_as, sent_to_ai, who, question, reason):
    body = ask(client_as(who), question)
    assert body["status"] == "no_access"
    assert last_event(body["request_id"]) == ("authorization", "stopped", reason)
    assert sent_to_ai == []


def test_k6_a_question_with_no_target_still_needs_a_target(client_as, sent_to_ai):
    body = ask(client_as("ali"), "bu hafta ne oldu?")
    assert body["status"] == "needs_target"
    assert last_event(body["request_id"]) == ("data_selection", "stopped", "NO_TARGET")
    assert sent_to_ai == []


def test_k6_the_slack_and_jira_refusal_bodies_are_still_one_body(client_as, sent_to_ai):
    ali = client_as("ali")
    bodies = [without_id(ask(ali, q)) for q in ("#yonetim özet", "#xyz özet", "@OPS özet", "@HR özet")]
    assert all(b == bodies[0] for b in bodies)


# =====================================================================================================================
# K1 / K2: sync
# =====================================================================================================================

def test_k1_a_new_repo_is_excluded_and_its_collaborators_are_not_read(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    fake = FakeGitHub()
    result = run_sync(gh_client(fake))
    assert result.result == "ok" and result.error_kind is None
    assert (result.repos_seen, result.allowed_count, result.blocked_count) == (3, 0, 0)
    assert (result.ok_count, result.failed_count, result.users_written, result.collaborators_written) == (0, 0, 0, 0)
    assert rows("SELECT repo_id, full_name, name, status, default_branch FROM github_repos ORDER BY repo_id") == [
        ("5001", "acme-test/payments", "payments", "excluded", "main"),
        ("5002", "acme-test/infra", "infra", "excluded", "main"),
        ("5003", "acme-test/hr-tools", "hr-tools", "excluded", "main"),
    ]
    assert not [r for r in fake.requests if r.url.path.endswith("/collaborators")]
    assert rows("SELECT COUNT(*) FROM github_collaborators") == [(0,)]


def test_k1_a_blocked_repo_is_blocked_when_it_is_first_seen(monkeypatch, fixture_accounts):
    github_on(monkeypatch, blocked=[HR_TOOLS])
    fake = FakeGitHub()
    result = run_sync(gh_client(fake))
    assert result.blocked_count == 1 and result.repos_seen == 3
    assert dict(rows("SELECT repo_id, status FROM github_repos")) == {
        "5001": "excluded", "5002": "excluded", "5003": "blocked"}


def test_k1_a_blocked_id_wins_over_an_allowed_row_and_its_data_is_deleted(monkeypatch, fixture_accounts):
    put_world(link=False)
    put_repo(HR_TOOLS, "hr-tools", "allowed")
    put_file(HR_TOOLS, "src/payroll.py")
    put_map_line(HR_TOOLS, "")
    execute("UPDATE github_repos SET head_sha = ?, map_status = 'ready', map_updated_at = 'x' WHERE repo_id = ?",
            ("b" * 40, HR_TOOLS))
    github_on(monkeypatch, blocked=[HR_TOOLS])
    fake = FakeGitHub()
    run_sync(gh_client(fake))
    assert rows("SELECT status, head_sha, map_status, map_updated_at FROM github_repos WHERE repo_id = ?",
                (HR_TOOLS,)) == [("blocked", None, "none", None)]
    for table in ("github_collaborators", "github_files", "repo_map"):
        assert rows(f"SELECT COUNT(*) FROM {table} WHERE repo_id = ?", (HR_TOOLS,)) == [(0,)], table
    assert not [r for r in fake.requests if "hr-tools" in r.url.path]
    # the other repos are untouched by this
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("allowed",)]


def test_k1_a_repo_that_leaves_the_blocked_list_becomes_excluded_never_allowed(monkeypatch, fixture_accounts):
    github_on(monkeypatch, blocked=[HR_TOOLS])
    run_sync(gh_client())
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (HR_TOOLS,)) == [("blocked",)]
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
    run_sync(gh_client())
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (HR_TOOLS,)) == [("excluded",)]


def test_k1_a_blocked_repo_never_becomes_allowed_by_a_sync(monkeypatch, fixture_accounts):
    github_on(monkeypatch, blocked=[PAYMENTS])
    for _ in range(3):
        run_sync(gh_client())
        assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("blocked",)]


def test_k1_an_allowed_repo_stays_allowed_and_keeps_added_by(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    run_sync(gh_client())
    admin_id = rows("SELECT id FROM people WHERE username = 'admin'")[0][0]
    execute("UPDATE github_repos SET status = 'allowed', added_by = ? WHERE repo_id = ?", (admin_id, PAYMENTS))
    run_sync(gh_client())
    run_sync(gh_client())
    assert rows("SELECT status, added_by FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("allowed", admin_id)]
    assert rows("SELECT status FROM github_repos WHERE repo_id != ?", (PAYMENTS,)) == [("excluded",), ("excluded",)]


def test_k1_a_known_repo_is_updated_by_id_name_and_branch(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    put_repo(PAYMENTS, "old-name", "allowed", full_name="acme-test/old-name")
    run_sync(gh_client())
    assert rows("SELECT full_name, name, default_branch, status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [
        ("acme-test/payments", "payments", "main", "allowed")]


def test_k1_only_repos_of_the_org_with_a_positive_integer_id_are_kept(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    stub = Stub([
        repo_item(6001, "acme-test/Good-One"),
        repo_item(6002, "other-org/stranger"),
        repo_item(6003, "acme-test-evil/trick"),
        repo_item(0, "acme-test/zero"),
        repo_item(-5, "acme-test/negative"),
        repo_item(True, "acme-test/boolean"),
        repo_item("6007", "acme-test/stringid"),
        repo_item(6008, "ACME-TEST/Upper"),
    ])
    result = run_sync(stub)
    assert result.result == "ok"
    kept = rows("SELECT repo_id, name FROM github_repos ORDER BY repo_id")
    assert kept == [("6001", "good-one"), ("6008", "upper")]


def test_k1_org_list_failure_changes_nothing_in_the_github_data(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    put_file(PAYMENTS, "src/a.py")
    put_map_line(PAYMENTS, "")
    before = github_snapshot()
    result = run_sync(Wrapped(gh_client(), org_error=GitHubError("http_500")))
    assert (result.result, result.error_kind) == ("error", "http_500")
    assert github_snapshot() == before
    result = run_sync(Wrapped(gh_client(), org_error=RuntimeError("boom with secret-value")))
    assert (result.result, result.error_kind) == ("error", "RuntimeError")
    assert github_snapshot() == before
    runs = sync_rows()
    assert [r[2] for r in runs] == ["error", "error"]
    assert [r[3] for r in runs] == ["http_500", "RuntimeError"]


def test_k1_org_list_401_is_an_error_not_an_empty_org(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    wrong = HttpxGitHubClient("wrong-token-EXAMPLE", lambda s: None, transport=FakeGitHub().transport())
    before = github_snapshot()
    assert run_sync(wrong).result == "error"
    assert github_snapshot() == before
    assert rows("SELECT COUNT(*) FROM github_repos WHERE status = 'allowed'") == [(2,)]


def test_k1_a_repo_missing_from_the_org_list_becomes_excluded_and_loses_its_data(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)
    put_repo("5099", "ghost", "allowed")
    put_collab("5099", ALI_GH)
    put_file("5099", "a.py")
    put_map_line("5099", "")
    execute("UPDATE github_repos SET head_sha = ?, map_status = 'ready', map_updated_at = 'x', added_by = NULL "
            "WHERE repo_id = '5099'", ("c" * 40,))
    run_sync(gh_client())
    assert rows("SELECT status, head_sha, map_status, map_updated_at FROM github_repos WHERE repo_id = '5099'") == [
        ("excluded", None, "none", None)]
    for table in ("github_collaborators", "github_files", "repo_map"):
        assert rows(f"SELECT COUNT(*) FROM {table} WHERE repo_id = '5099'") == [(0,)], table


def test_k1_a_blocked_row_that_left_the_org_becomes_excluded(monkeypatch, fixture_accounts):
    put_world()
    github_on(monkeypatch)  # the blocked list is empty; vault (5004) is blocked in the table only
    run_sync(gh_client())
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (VAULT,)) == [("excluded",)]
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (VAULT,)) == [(0,)]


def test_k2_collaborators_of_allowed_repos_are_written_with_their_logins(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    run_sync(gh_client())
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id IN (?, ?)", (PAYMENTS, INFRA))
    put_user(ALI_GH, "old-login")
    fake = FakeGitHub()
    result = run_sync(gh_client(fake))
    assert result.result == "ok"
    assert (result.allowed_count, result.ok_count, result.failed_count, result.collaborators_written) == (2, 2, 0, 7)
    assert sorted(rows("SELECT repo_id, github_id, permission FROM github_collaborators")) == sorted([
        (PAYMENTS, ALI_GH, "admin"), (PAYMENTS, AYSE_GH, "write"), (PAYMENTS, MERT_GH, "read"),
        (PAYMENTS, GUEST_GH, "triage"), (INFRA, ALI_GH, "read"), (INFRA, AYSE_GH, "maintain"),
        (INFRA, MERT_GH, "write"),
    ])
    assert dict(rows("SELECT github_id, login FROM github_users")) == {
        ALI_GH: "ali-dev", AYSE_GH: "ayse-dev", MERT_GH: "mert-ops", GUEST_GH: "outside-guest"}
    asked = {r.url.path for r in fake.requests if r.url.path.endswith("/collaborators")}
    assert asked == {"/repos/acme-test/payments/collaborators", "/repos/acme-test/infra/collaborators"}


def test_k2_an_added_and_a_removed_collaborator_show_up_at_the_next_sync(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    run_sync(gh_client())
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id = ?", (PAYMENTS,))
    run_sync(gh_client())
    assert MERT_GH in {r[0] for r in rows("SELECT github_id FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,))}
    monkeypatch.setitem(fake_github.COLLABORATORS["payments"], "deniz-hr", "read")
    monkeypatch.delitem(fake_github.COLLABORATORS["payments"], "mert-ops")
    monkeypatch.setitem(fake_github.COLLABORATORS["payments"], "ayse-dev", "admin")  # a permission change too
    run_sync(gh_client())
    assert dict(rows("SELECT github_id, permission FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,))) == {
        ALI_GH: "admin", AYSE_GH: "admin", DENIZ_GH: "read", GUEST_GH: "triage"}
    assert (DENIZ_GH, "deniz-hr") in rows("SELECT github_id, login FROM github_users")
    # github_users rows are never deleted
    assert (MERT_GH, "mert-ops") in rows("SELECT github_id, login FROM github_users")


def test_k2_a_collaborator_change_reaches_the_answer_after_the_sync(client_as, monkeypatch, sent_to_ai):
    github_on(monkeypatch)
    run_sync(gh_client())
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id = ?", (PAYMENTS,))
    run_sync(gh_client())
    link_github("ali", ALI_GH)
    link_github("unlinked", DENIZ_GH)  # deniz is not a collaborator of payments yet
    ali, deniz = client_as("ali"), client_as("unlinked")
    assert ask(ali, "repo:payments nedir?")["status"] == "ok"
    assert last_event(ask(deniz, "repo:payments nedir?")["request_id"])[2] == "NOT_REPO_COLLABORATOR"

    monkeypatch.delitem(fake_github.COLLABORATORS["payments"], "ali-dev")
    monkeypatch.setitem(fake_github.COLLABORATORS["payments"], "deniz-hr", "read")
    assert ask(ali, "repo:payments nedir?")["status"] == "ok"  # nothing changes before the next sync
    run_sync(gh_client())
    assert last_event(ask(ali, "repo:payments nedir?")["request_id"])[2] == "NOT_REPO_COLLABORATOR"
    assert ask(deniz, "repo:payments nedir?")["status"] == "ok"
    # S6-03/S6-04 (approved change): the sync writes the repo map with the AI and repo questions now send files;
    # every question sent to the AI carries only repository file boxes (no message from elsewhere).
    questions = [data for data in sent_to_ai if data.startswith("User question:")]
    assert questions and all("[repo:payments | " in data and "[#" not in data for data in questions)


def test_k2_a_failed_collaborator_call_deletes_that_repos_rows_and_only_that_repo(client_as, monkeypatch, sent_to_ai):
    github_on(monkeypatch)
    run_sync(gh_client())
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id IN (?, ?)", (PAYMENTS, INFRA))
    run_sync(gh_client())
    link_github("ali", ALI_GH)
    link_github("ayse", AYSE_GH)
    assert ask(client_as("ali"), "repo:payments nedir?")["status"] == "ok"

    result = run_sync(Wrapped(gh_client(), fail_collaborators_of={"payments"}))
    assert (result.result, result.error_kind) == ("error", "SOME_REPOS_FAILED")
    assert (result.ok_count, result.failed_count) == (1, 1)
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,)) == [(0,)]
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (INFRA,)) == [(3,)]
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("allowed",)]
    # fail-closed: nobody may ask about the repo until a sync succeeds
    assert last_event(ask(client_as("ali"), "repo:payments nedir?")["request_id"])[2] == "NOT_REPO_COLLABORATOR"
    assert ask(client_as("ayse"), "repo:infra nedir?")["status"] == "ok"
    assert [r[2:4] for r in sync_rows()][-1] == ("error", "SOME_REPOS_FAILED")
    run_sync(gh_client())
    assert ask(client_as("ali"), "repo:payments nedir?")["status"] == "ok"


def test_k2_a_repo_blocked_right_before_its_call_is_not_called(monkeypatch, fixture_accounts):
    put_world(link=False)
    github_on(monkeypatch, blocked=[INFRA])
    fake = FakeGitHub()
    run_sync(gh_client(fake))
    assert not [r for r in fake.requests if "/infra/" in r.url.path]
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (INFRA,)) == [(0,)]
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (INFRA,)) == [("blocked",)]


def test_k2_one_sync_runs_row_and_one_audit_row_with_counts_and_no_names(monkeypatch, fixture_accounts, caplog):
    caplog.set_level(logging.DEBUG)
    github_on(monkeypatch, blocked=[HR_TOOLS])
    run_sync(gh_client())
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id IN (?, ?)", (PAYMENTS, INFRA))
    caplog.clear()
    result = run_sync(gh_client(), trigger="admin")
    assert sync_rows() == [("github", "auto", "ok", None), ("github", "admin", "ok", None)]
    assert rows("SELECT COUNT(*) FROM sync_runs WHERE source != 'github'") == [(0,)]
    audit = audit_rows("github_sync")
    assert len(audit) == 2
    person_id, request_id, decision, _, repos, users, memberships, blocked, messages = audit[-1]
    assert person_id is None and re.fullmatch(r"[0-9a-f]{32}", request_id)
    assert decision == "ok"
    assert (repos, users, memberships, blocked) == (3, result.users_written, result.collaborators_written, 1)
    assert result.collaborators_written == 7 and messages == 0
    assert audit[0][1] != audit[1][1]
    dump = json.dumps(rows("SELECT * FROM audit_events WHERE step = 'github_sync'"))
    log_text = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for text in ("payments", "infra", "hr-tools", "ali-dev", "ayse-dev", fake_github.TOKEN):
        assert text not in dump, text
        assert text not in log_text, text


def test_k2_a_failed_sync_writes_an_error_audit_row(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    run_sync(Wrapped(gh_client(), org_error=GitHubError("http_502")))
    audit = audit_rows("github_sync")
    assert len(audit) == 1 and audit[0][2] == "error"
    assert sync_rows() == [("github", "auto", "error", "http_502")]


def test_k2_the_sync_never_deletes_github_users(monkeypatch, fixture_accounts):
    put_world(link=False)
    github_on(monkeypatch)
    before = rows("SELECT github_id, login FROM github_users ORDER BY 1")
    run_sync(gh_client())
    after = rows("SELECT github_id, login FROM github_users ORDER BY 1")
    assert {r[0] for r in before} <= {r[0] for r in after}


# --- the scheduler -------------------------------------------------------------------------------------------------

def test_k1_github_off_writes_no_sync_run_and_no_audit_row(fixture_accounts):
    assert sync_scheduler.github_step("auto", _now) == "skipped"
    assert sync_rows() == [] and audit_rows("github_sync") == []
    sync_scheduler.tick("auto", now=_now)
    assert sync_rows() == []
    assert [r[0] for r in rows("SELECT source FROM sync_runs ORDER BY id")] == ["slack", "jira"]


@pytest.mark.parametrize("token, org", [(fake_github.TOKEN, ""), ("", fake_github.ORG)])
def test_k1_a_token_without_an_org_or_an_org_without_a_token_is_off(monkeypatch, token, org):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", token)
    monkeypatch.setattr(settings, "GITHUB_ORG", org)
    assert github_sync().is_configured() is False
    assert sync_scheduler.github_step("auto", _now) == "skipped"
    assert sync_rows() == []


def test_k1_is_configured_needs_token_and_org(monkeypatch):
    assert github_sync().is_configured() is False
    github_on(monkeypatch)
    assert github_sync().is_configured() is True


def test_k1_a_tick_runs_slack_jira_github_in_this_order(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    assert sync_scheduler.tick("auto", now=_now, github_client=gh_client()) is True
    assert [r[0] for r in rows("SELECT source FROM sync_runs ORDER BY id")] == ["slack", "jira", "github"]
    assert sync_rows() == [("github", "auto", "ok", None)]
    assert rows("SELECT COUNT(*) FROM github_repos") == [(3,)]


def test_k1_a_failing_slack_step_does_not_stop_github_and_github_never_raises(monkeypatch, fixture_accounts):
    github_on(monkeypatch)

    def broken(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(sync_scheduler, "slack_step", broken)
    assert sync_scheduler.tick("auto", now=_now, github_client=gh_client()) is True
    assert sync_rows() == [("github", "auto", "ok", None)]
    # an unexpected error in the github client is a coded row, not an exception
    assert sync_scheduler.github_step("auto", _now, client=Wrapped(gh_client(), org_error=RuntimeError("x"))) == "error"
    assert sync_rows()[-1] == ("github", "auto", "error", "RuntimeError")


def test_k1_a_non_digit_blocked_list_is_one_invalid_settings_row(monkeypatch, fixture_accounts):
    github_on(monkeypatch, blocked=["payments"])
    put_world(link=False)
    before = github_snapshot()
    assert sync_scheduler.github_step("auto", _now, client=gh_client()) == "error"
    assert sync_rows() == [("github", "auto", "error", "InvalidSettings")]
    assert github_snapshot() == before


def test_k1_the_scheduler_builds_its_client_with_make_github_client(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    fake = FakeGitHub()
    scheduler_uses(monkeypatch, fake)
    assert sync_scheduler.github_step("auto", _now) == "ok"
    assert fake.requests and all(r.headers["Authorization"] == f"Bearer {fake_github.TOKEN}" for r in fake.requests)
    assert sync_rows() == [("github", "auto", "ok", None)]


def test_k1_a_busy_tick_writes_a_github_skipped_row_only_when_github_is_on(monkeypatch, fixture_accounts):
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.tick("auto", now=_now) is False
    finally:
        sync_scheduler._lock.release()
    assert [r[:3] for r in rows("SELECT source, trigger, result FROM sync_runs ORDER BY id")] == [
        ("slack", "auto", "skipped"), ("jira", "auto", "skipped")]
    github_on(monkeypatch)
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.tick("auto", now=_now) is False
    finally:
        sync_scheduler._lock.release()
    assert sync_rows() == [("github", "auto", "skipped", "SyncRunning")]


def test_k7_start_github_sync_runs_in_the_background_and_waits_for_nobody(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    scheduler_uses(monkeypatch, FakeGitHub())
    assert sync_scheduler.start_github_sync(now=_now) is True
    assert sync_scheduler.wait_idle(10)
    assert sync_rows() == [("github", "admin", "ok", None)]
    assert rows("SELECT COUNT(*) FROM sync_runs WHERE source != 'github'") == [(0,)]


def test_k7_start_github_sync_while_busy_returns_false_and_does_nothing(monkeypatch, fixture_accounts):
    github_on(monkeypatch)
    scheduler_uses(monkeypatch, FakeGitHub())
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.start_github_sync(now=_now) is False
    finally:
        sync_scheduler._lock.release()
    assert sync_scheduler.wait_idle(10)
    assert rows("SELECT COUNT(*) FROM sync_runs") == [(0,)]
    # and the lock is free again afterwards
    assert sync_scheduler.start_github_sync(now=_now) is True
    assert sync_scheduler.wait_idle(10)


def test_k1_the_admins_sync_now_runs_the_github_step_too(client_as, monkeypatch):
    github_on(monkeypatch)
    scheduler_uses(monkeypatch, FakeGitHub())
    assert client_as("admin").post("/api/admin/sync", json={}).status_code == 202
    assert sync_scheduler.wait_idle(10)
    assert sync_rows() == [("github", "admin", "ok", None)]
    assert rows("SELECT COUNT(*) FROM github_repos") == [(3,)]


# =====================================================================================================================
# K7: the admin endpoints
# =====================================================================================================================

ADMIN_REPO_KEYS = {"repo_id", "full_name", "status", "map_status", "map_updated_at", "files", "skipped", "collaborators"}
BLOCKED_A, BLOCKED_B = "8800123", "8800124"


def admin_world(monkeypatch):
    put_world()
    put_repo(BLOCKED_A, "secret-hr-repo", "blocked", full_name="acme-test/secret-hr-repo")
    put_repo(BLOCKED_B, "hidden-finance", "excluded", full_name="acme-test/hidden-finance")
    put_collab(BLOCKED_A, ALI_GH)
    github_on(monkeypatch, blocked=[BLOCKED_A, BLOCKED_B])
    put_file(PAYMENTS, "a.py")
    put_file(PAYMENTS, "b.py")
    put_file(PAYMENTS, "c.bin", skipped="binary")
    execute("UPDATE github_repos SET map_status = 'ready', map_updated_at = '2026-12-10T10:00:00+00:00' "
            "WHERE repo_id = ?", (PAYMENTS,))


def test_k7_get_repos_is_for_admins_only(client_as, monkeypatch):
    admin_world(monkeypatch)
    assert plain_client().get("/api/admin/repos").status_code == 401
    assert client_as("ali").get("/api/admin/repos").status_code == 403
    assert client_as("ali").get("/api/admin/repos").json()["error"]["code"] == "FORBIDDEN"
    assert client_as("admin").get("/api/admin/repos").status_code == 200


def test_k7_get_repos_shape_counts_and_order(client_as, monkeypatch):
    admin_world(monkeypatch)
    body = client_as("admin").get("/api/admin/repos").json()
    assert set(body) == {"configured", "org", "last_sync", "blocked_count", "repos"}
    assert body["configured"] is True and body["org"] == fake_github.ORG
    assert body["last_sync"] is None and body["blocked_count"] == 2
    assert [r["full_name"] for r in body["repos"]] == [
        "acme-test/hr-tools", "acme-test/infra", "acme-test/payments"]
    assert all(set(r) == ADMIN_REPO_KEYS for r in body["repos"])
    by_name = {r["full_name"].split("/")[1]: r for r in body["repos"]}
    assert by_name["payments"] == {
        "repo_id": PAYMENTS, "full_name": "acme-test/payments", "status": "allowed", "map_status": "ready",
        "map_updated_at": "2026-12-10T10:00:00+00:00", "files": 2, "skipped": 1, "collaborators": 4}
    assert by_name["infra"]["status"] == "allowed" and by_name["infra"]["collaborators"] == 1
    assert by_name["infra"]["map_status"] == "none" and by_name["infra"]["map_updated_at"] is None
    assert (by_name["infra"]["files"], by_name["infra"]["skipped"]) == (0, 0)
    assert by_name["hr-tools"]["status"] == "excluded" and by_name["hr-tools"]["collaborators"] == 2
    for repo in body["repos"]:
        assert all(isinstance(repo[k], int) for k in ("files", "skipped", "collaborators"))


def test_k7_a_blocked_repo_is_only_a_number_never_an_id_or_a_name(client_as, monkeypatch):
    admin_world(monkeypatch)
    response = client_as("admin").get("/api/admin/repos")
    text = response.text
    for value in (BLOCKED_A, BLOCKED_B, "secret-hr-repo", "hidden-finance", "vault", VAULT):
        assert value not in text, value
    assert response.json()["blocked_count"] == 2
    assert {r["status"] for r in response.json()["repos"]} <= {"allowed", "excluded"}


def test_k7_a_blocked_id_in_the_setting_hides_a_row_that_the_table_calls_allowed(client_as, monkeypatch):
    admin_world(monkeypatch)
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [BLOCKED_A, BLOCKED_B, INFRA])
    body = client_as("admin").get("/api/admin/repos").json()
    assert "acme-test/infra" not in [r["full_name"] for r in body["repos"]]
    assert body["blocked_count"] == 3


def test_k7_get_repos_reads_only_the_database_and_shows_the_last_github_run(client_as, monkeypatch):
    admin_world(monkeypatch)
    for source, result, started in [("github", "ok", "2026-12-10T08:00:00+00:00"),
                                    ("github", "error", "2026-12-10T09:00:00+00:00"),
                                    ("slack", "ok", "2026-12-10T10:00:00+00:00")]:
        execute("INSERT INTO sync_runs (source, trigger, started_at, finished_at, result, error_kind, ok_count, "
                "failed_count) VALUES (?, 'auto', ?, ?, ?, NULL, 3, 1)", (source, started, started, result))
    monkeypatch.setattr(sync_scheduler, "make_github_client",
                        lambda: (_ for _ in ()).throw(AssertionError("GET /api/admin/repos called GitHub")),
                        raising=False)
    body = client_as("admin").get("/api/admin/repos").json()
    assert body["last_sync"] == {"trigger": "auto", "started_at": "2026-12-10T09:00:00+00:00",
                                 "finished_at": "2026-12-10T09:00:00+00:00", "result": "error",
                                 "ok_count": 3, "failed_count": 1}


def test_k7_get_repos_when_github_is_off(client_as):
    put_world()
    body = client_as("admin").get("/api/admin/repos").json()
    assert body["configured"] is False and body["org"] == ""
    assert body["last_sync"] is None


def test_k7_get_repos_with_a_token_but_no_org_is_not_configured(client_as, monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    assert client_as("admin").get("/api/admin/repos").json()["configured"] is False


@pytest.mark.parametrize("action", ["add", "remove"])
def test_k7_post_endpoints_need_a_session_and_the_admin_role_before_the_body(client_as, monkeypatch, action):
    admin_world(monkeypatch)
    path = f"/api/admin/repos/{INFRA}/{action}"
    assert plain_client().post(path, json={}).status_code == 401
    assert client_as("ali").post(path, json={}).status_code == 403
    form = {"content": "a=1", "headers": {"Content-Type": "application/x-www-form-urlencoded"}}
    assert plain_client().post(path, **form).status_code == 401
    assert client_as("ali").post(path, **form).status_code == 403
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (INFRA,)) == [("allowed",)]


@pytest.mark.parametrize("action", ["add", "remove"])
def test_k7_post_endpoints_refuse_a_body_that_is_not_json(client_as, monkeypatch, action):
    admin_world(monkeypatch)
    before = github_snapshot()
    admin = client_as("admin")
    for headers in ({"Content-Type": "application/x-www-form-urlencoded"}, {"Content-Type": "text/plain"}, {}):
        response = admin.post(f"/api/admin/repos/{HR_TOOLS}/{action}", content="started=1", headers=headers)
        assert response.status_code == 422, headers
    assert github_snapshot() == before
    assert sync_rows() == []


def test_k7_add_makes_the_repo_allowed_records_the_admin_and_starts_a_sync(client_as, monkeypatch):
    github_on(monkeypatch)
    fake = FakeGitHub()
    scheduler_uses(monkeypatch, fake)
    run_sync(gh_client(fake))
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("excluded",)]
    admin_id = rows("SELECT id FROM people WHERE username = 'admin'")[0][0]
    response = client_as("admin").post(f"/api/admin/repos/{PAYMENTS}/add", json={})
    assert response.status_code == 202 and response.json() == {"started": True}
    assert rows("SELECT status, added_by FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("allowed", admin_id)]
    assert sync_scheduler.wait_idle(10)
    assert sync_rows()[-1] == ("github", "admin", "ok", None)
    assert dict(rows("SELECT github_id, permission FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,))) == {
        ALI_GH: "admin", AYSE_GH: "write", MERT_GH: "read", GUEST_GH: "triage"}
    assert rows("SELECT status FROM github_repos WHERE repo_id != ?", (PAYMENTS,)) == [("excluded",), ("excluded",)]


def test_k7_after_add_a_collaborator_can_ask_and_after_remove_nobody_can(client_as, monkeypatch, sent_to_ai):
    github_on(monkeypatch)
    fake = FakeGitHub()
    scheduler_uses(monkeypatch, fake)
    run_sync(gh_client(fake))
    link_github("ali", ALI_GH)
    admin, ali = client_as("admin"), client_as("ali")
    assert last_event(ask(ali, "repo:payments nedir?")["request_id"])[2] == "REPO_NOT_ALLOWED"
    assert admin.post(f"/api/admin/repos/{PAYMENTS}/add", json={}).status_code == 202
    assert sync_scheduler.wait_idle(10)
    assert ask(ali, "repo:payments nedir?")["status"] == "ok"
    assert ali.get("/api/github/repos").json() == {"repos": [{"name": "payments"}]}
    assert admin.post(f"/api/admin/repos/{PAYMENTS}/remove", json={}).status_code == 204
    assert last_event(ask(ali, "repo:payments nedir?")["request_id"])[2] == "REPO_NOT_ALLOWED"
    assert ali.get("/api/github/repos").json() == {"repos": []}
    # S6-03/S6-04 (approved change): the sync writes the repo map with the AI and repo questions now send files;
    # every question sent to the AI carries only repository file boxes (no message from elsewhere).
    questions = [data for data in sent_to_ai if data.startswith("User question:")]
    assert questions and all("[repo:payments | " in data and "[#" not in data for data in questions)


def test_k7_add_when_a_sync_is_running_still_adds_and_says_started_false(client_as, monkeypatch):
    admin_world(monkeypatch)
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        response = client_as("admin").post(f"/api/admin/repos/{HR_TOOLS}/add", json={})
    finally:
        sync_scheduler._lock.release()
    assert response.status_code == 202 and response.json() == {"started": False}
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (HR_TOOLS,)) == [("allowed",)]


def test_k7_adding_an_allowed_repo_is_202_again(client_as, monkeypatch):
    admin_world(monkeypatch)
    scheduler_uses(monkeypatch, FakeGitHub())
    admin = client_as("admin")
    assert admin.post(f"/api/admin/repos/{PAYMENTS}/add", json={}).status_code == 202
    assert sync_scheduler.wait_idle(10)
    assert admin.post(f"/api/admin/repos/{PAYMENTS}/add", json={}).status_code == 202
    assert sync_scheduler.wait_idle(10)
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("allowed",)]


@pytest.mark.parametrize("repo_id", ["999999", "abc", "50x1", "-5001", "5001.0", " 5001", "０１２"])
def test_k7_add_of_an_unknown_or_malformed_id_is_404(client_as, monkeypatch, repo_id):
    admin_world(monkeypatch)
    response = client_as("admin").post(f"/api/admin/repos/{repo_id}/add", json={})
    assert response.status_code == 404
    assert response.json()["error"] == {"code": "NOT_FOUND", "message": NOT_FOUND_MESSAGE}
    assert sync_rows() == []


@pytest.mark.parametrize("repo_id", [VAULT, BLOCKED_A, BLOCKED_B])
def test_k7_add_of_a_blocked_repo_is_409_whatever_the_table_says(client_as, monkeypatch, repo_id):
    admin_world(monkeypatch)
    status_before = rows("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,))
    response = client_as("admin").post(f"/api/admin/repos/{repo_id}/add", json={})
    assert response.status_code == 409
    assert response.json()["error"] == {"code": "REPO_BLOCKED", "message": "This repository is blocked on the server."}
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)) == status_before
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (repo_id,)) != [("allowed",)]
    assert sync_scheduler.wait_idle(5) and sync_rows() == []


def test_k1_adding_a_repo_whose_id_is_in_the_blocked_setting_is_409_and_it_never_becomes_allowed(
        client_as, monkeypatch):
    github_on(monkeypatch)
    run_sync(gh_client())
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [HR_TOOLS])
    response = client_as("admin").post(f"/api/admin/repos/{HR_TOOLS}/add", json={})
    assert response.status_code == 409 and response.json()["error"]["code"] == "REPO_BLOCKED"
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (HR_TOOLS,)) != [("allowed",)]
    assert [r[0] for r in rows("SELECT repo_id FROM github_repos WHERE status = 'allowed'")] == []


def test_k7_add_checks_404_then_409_then_503(client_as, monkeypatch):
    put_world()
    put_repo(BLOCKED_A, "secret-hr-repo", "blocked")
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [BLOCKED_A])
    # GitHub is not configured here (no token, no org)
    admin = client_as("admin")
    assert admin.post("/api/admin/repos/424242/add", json={}).status_code == 404       # unknown beats 503
    assert admin.post(f"/api/admin/repos/{BLOCKED_A}/add", json={}).status_code == 409  # blocked beats 503
    response = admin.post(f"/api/admin/repos/{HR_TOOLS}/add", json={})
    assert response.status_code == 503
    assert response.json()["error"] == {"code": "GITHUB_NOT_CONFIGURED", "message": "GitHub is not set up on the server."}
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (HR_TOOLS,)) == [("excluded",)]
    assert rows("SELECT COUNT(*) FROM sync_runs") == [(0,)]


def test_k7_remove_deletes_collaborators_files_and_map_and_keeps_the_history(client_as, monkeypatch):
    admin_world(monkeypatch)
    put_map_line(PAYMENTS, "")
    put_map_line(PAYMENTS, "src/")
    execute("UPDATE github_repos SET head_sha = ?, added_by = (SELECT id FROM people WHERE username = 'admin') "
            "WHERE repo_id = ?", ("d" * 40, PAYMENTS))
    execute("INSERT INTO repo_map_updates (repo_id, created_at, trigger, files_new, files_changed, files_deleted, "
            "result, ai_calls) VALUES (?, 'x', 'added', 1, 0, 0, 'ok', 1)", (PAYMENTS,))
    other_before = rows("SELECT * FROM github_collaborators WHERE repo_id = ? ORDER BY github_id", (INFRA,))
    put_file(INFRA, "keep.py")
    response = client_as("admin").post(f"/api/admin/repos/{PAYMENTS}/remove", json={})
    assert response.status_code == 204 and response.content == b""
    assert rows("SELECT status, added_by, head_sha, map_status, map_updated_at FROM github_repos WHERE repo_id = ?",
                (PAYMENTS,)) == [("excluded", None, None, "none", None)]
    for table in ("github_collaborators", "github_files", "repo_map"):
        assert rows(f"SELECT COUNT(*) FROM {table} WHERE repo_id = ?", (PAYMENTS,)) == [(0,)], table
    assert rows("SELECT COUNT(*) FROM repo_map_updates WHERE repo_id = ?", (PAYMENTS,)) == [(1,)]
    # nothing else is touched
    assert rows("SELECT * FROM github_collaborators WHERE repo_id = ? ORDER BY github_id", (INFRA,)) == other_before
    assert rows("SELECT COUNT(*) FROM github_files WHERE repo_id = ?", (INFRA,)) == [(1,)]
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (INFRA,)) == [("allowed",)]


def test_k2_a_removed_repo_stays_removed_after_the_next_sync(client_as, monkeypatch):
    github_on(monkeypatch)
    fake = FakeGitHub()
    scheduler_uses(monkeypatch, fake)
    run_sync(gh_client(fake))
    admin = client_as("admin")
    admin.post(f"/api/admin/repos/{PAYMENTS}/add", json={})
    assert sync_scheduler.wait_idle(10)
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,)) == [(4,)]
    assert admin.post(f"/api/admin/repos/{PAYMENTS}/remove", json={}).status_code == 204
    run_sync(gh_client(fake))
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (PAYMENTS,)) == [("excluded",)]
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (PAYMENTS,)) == [(0,)]


def test_k7_remove_of_a_blocked_row_keeps_it_blocked_and_an_unknown_id_is_404(client_as, monkeypatch):
    admin_world(monkeypatch)
    admin = client_as("admin")
    assert admin.post(f"/api/admin/repos/{VAULT}/remove", json={}).status_code == 204
    assert rows("SELECT status FROM github_repos WHERE repo_id = ?", (VAULT,)) == [("blocked",)]
    assert rows("SELECT COUNT(*) FROM github_collaborators WHERE repo_id = ?", (VAULT,)) == [(0,)]
    for repo_id in ("424242", "abc"):
        response = admin.post(f"/api/admin/repos/{repo_id}/remove", json={})
        assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"


def test_k7_the_error_codes_do_not_leak_the_server_setting_values(client_as, monkeypatch):
    admin_world(monkeypatch)
    blocked_add = client_as("admin").post(f"/api/admin/repos/{BLOCKED_A}/add", json={})
    listing = client_as("admin").get("/api/admin/repos")
    assert (blocked_add.status_code, listing.status_code) == (409, 200)
    for response in (blocked_add, listing):
        for value in (BLOCKED_A, BLOCKED_B, fake_github.TOKEN):
            assert value not in response.text


# =====================================================================================================================
# K3: Connect GitHub
# =====================================================================================================================

CLIENT_ID = "EXAMPLE-github-client-id"
FAKE_SECRET = "EXAMPLE-github-client-secret"
FAKE_CODE = "EXAMPLE-code-0001"
FAKE_TOKEN = "EXAMPLE-gho-access-token-0001"
REDIRECT = "http://localhost:8000/api/github/callback"
FREE_ID = int(MERT_GH)


@pytest.fixture
def connect_settings(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", FAKE_SECRET)
    monkeypatch.setattr(settings, "GITHUB_REDIRECT_URI", REDIRECT)


class FakeOAuth:
    """Replaces connect_github.make_http_client; records requests and answers like GitHub."""

    def __init__(self, monkeypatch, user_id=FREE_ID, token_status=200, token_answer=None, user_status=200,
                 user_answer=None, error=None, token_content=None):
        self.requests: list[httpx.Request] = []
        self.token_status, self.user_status, self.error = token_status, user_status, error
        self.token_content = token_content
        self.token_answer = token_answer if token_answer is not None else {
            "access_token": FAKE_TOKEN, "token_type": "bearer", "scope": ""}
        self.user_answer = user_answer if user_answer is not None else {"id": user_id, "login": "someone"}
        monkeypatch.setattr(connect_github(), "make_http_client", self._make)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.error:
            raise self.error
        if request.url.host == "github.com" and request.url.path == "/login/oauth/access_token":
            if self.token_content is not None:
                return httpx.Response(self.token_status, content=self.token_content)
            return httpx.Response(self.token_status, json=self.token_answer)
        if request.url.host == "api.github.com" and request.url.path == "/user":
            if request.headers.get("authorization") != f"Bearer {FAKE_TOKEN}":
                return httpx.Response(401, json={"message": "Bad credentials"})
            return httpx.Response(self.user_status, json=self.user_answer)
        return httpx.Response(404)

    def _make(self):
        return httpx.Client(transport=httpx.MockTransport(self._handle), timeout=5)


def put_free_user(github_id=MERT_GH, login="mert-ops"):
    put_user(github_id, login)


def start(client) -> str:
    response = client.get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 302, response.text
    return parse_qs(urlparse(response.headers["location"]).query)["state"][0]


def callback(client, state, **extra):
    params = {"code": FAKE_CODE, "state": state, **extra}
    return client.get("/api/github/callback", params=params, follow_redirects=False)


def error_of(response):
    assert response.status_code == 302
    location = response.headers["location"]
    assert location.startswith(f"{BASE}/?")
    return parse_qs(urlparse(location).query).get("connect_error", [None])[0]


def assert_connected(response):
    assert response.status_code == 302
    assert response.headers["location"] == f"{BASE}/?connected=github"


def test_k3_constants_and_helpers_exist():
    module = connect_github()
    assert module.AUTHORIZE_URL == "https://github.com/login/oauth/authorize"
    assert module.TOKEN_URL == "https://github.com/login/oauth/access_token"
    assert module.USER_URL == "https://api.github.com/user"
    assert module.HTTP_TIMEOUT_SECONDS == 10.0
    assert (module.STATE_INVALID, module.PROVIDER_REFUSED, module.UNKNOWN_ACCOUNT, module.ACCOUNT_TAKEN) == (
        "STATE_INVALID", "PROVIDER_REFUSED", "UNKNOWN_ACCOUNT", "ACCOUNT_TAKEN")
    assert issubclass(module.NotConfigured, Exception) and issubclass(module.ProviderRefused, Exception)
    with module.make_http_client() as client:
        assert client.follow_redirects is False
        assert client.timeout == httpx.Timeout(10.0)
    from app.accounts import oauth_state

    assert oauth_state.PROVIDERS == ("slack", "jira", "github")


def test_k3_is_configured_needs_both_values(monkeypatch):
    assert connect_github().is_configured() is False
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", CLIENT_ID)
    assert connect_github().is_configured() is False
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", FAKE_SECRET)
    assert connect_github().is_configured() is True
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", "")
    assert connect_github().is_configured() is False


def test_k3_connect_without_a_session_is_401(anonymous_client, connect_settings):
    response = anonymous_client().get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 401 and response.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("name", ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"])
def test_k3_missing_settings_is_503(client_as, connect_settings, monkeypatch, name):
    monkeypatch.setattr(settings, name, "")
    response = client_as("unlinked").get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 503
    assert response.json()["error"] == {"code": "CONNECT_NOT_CONFIGURED",
                                        "message": "Connect GitHub is not set up on the server."}
    assert rows("SELECT COUNT(*) FROM oauth_states") == [(0,)]


def test_k3_authorize_url_has_no_scope_and_exactly_the_four_parameters_in_order(client_as, connect_settings):
    response = client_as("unlinked").get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 302
    assert response.headers["cache-control"] == "no-store" and response.headers["referrer-policy"] == "no-referrer"
    location = response.headers["location"]
    url = urlparse(location)
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://github.com/login/oauth/authorize"
    pairs = parse_qs(url.query, keep_blank_values=True)
    assert list(pairs) == ["client_id", "redirect_uri", "state", "allow_signup"]
    assert pairs["client_id"] == [CLIENT_ID] and pairs["redirect_uri"] == [REDIRECT]
    assert pairs["allow_signup"] == ["false"] and pairs["state"][0]
    assert "scope" not in location.lower()
    assert FAKE_SECRET not in location


def test_k3_the_state_is_stored_only_as_a_hash_for_provider_github(client_as, connect_settings):
    state = start(client_as("unlinked"))
    stored = rows("SELECT provider, state_hash FROM oauth_states")
    assert stored == [("github", hash_session_token(state))]


def test_k3_successful_connect_links_and_the_repo_question_works(client_as, connect_settings, monkeypatch, sent_to_ai):
    put_world(link=False)
    github_on(monkeypatch)
    fake = FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    assert client.get("/api/auth/me").json()["github_linked"] is False
    assert ask(client, "repo:payments nedir?")["status"] == "no_access"
    assert_connected(callback(client, start(client)))
    assert github_links("unlinked") == [(MERT_GH, "self")]
    assert client.get("/api/auth/me").json()["github_linked"] is True
    assert client.get("/api/github/repos").json() == {"repos": [{"name": "payments"}]}
    body = ask(client, "repo:payments nedir?")
    assert body["status"] == "ok" and body["answer"] == NEW_NO_FILES_ANSWER
    token_request, user_request = fake.requests
    assert (token_request.method, str(token_request.url)) == ("POST", "https://github.com/login/oauth/access_token")
    assert token_request.headers["accept"] == "application/json"
    assert {k: v[0] for k, v in parse_qs(token_request.content.decode()).items()} == {
        "client_id": CLIENT_ID, "client_secret": FAKE_SECRET, "code": FAKE_CODE, "redirect_uri": REDIRECT}
    assert (user_request.method, str(user_request.url)) == ("GET", "https://api.github.com/user")
    assert user_request.headers["authorization"] == f"Bearer {FAKE_TOKEN}"
    assert user_request.headers["accept"] == "application/vnd.github+json"
    assert user_request.headers["x-github-api-version"] == "2022-11-28"
    assert len(fake.requests) == 2


def test_k3_connecting_again_replaces_the_own_link_only(client_as, connect_settings, monkeypatch):
    put_world()
    FakeOAuth(monkeypatch, user_id=FREE_ID)
    put_free_user()
    client = client_as("ali")
    slack_before, jira_before = links("ali", "slack"), links("ali", "jira")
    assert github_links("ali") == [(ALI_GH, "admin")]
    assert_connected(callback(client, start(client)))
    assert github_links("ali") == [(MERT_GH, "self")]
    assert links("ali", "slack") == slack_before and links("ali", "jira") == jira_before
    me = client.get("/api/auth/me").json()
    assert me["slack_linked"] is True and me["jira_linked"] is True and me["github_linked"] is True


def test_k3_the_same_account_again_is_fine(client_as, connect_settings, monkeypatch):
    put_world()
    FakeOAuth(monkeypatch, user_id=int(ALI_GH))
    client = client_as("ali")
    assert_connected(callback(client, start(client)))
    assert github_links("ali") == [(ALI_GH, "self")]


def test_k3_state_used_twice(client_as, connect_settings, monkeypatch):
    put_world(link=False)
    FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    state = start(client)
    assert_connected(callback(client, state))
    assert error_of(callback(client, state)) == "STATE_INVALID"


def test_k3_state_expired(client_as, connect_settings, monkeypatch):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    state = start(client)
    execute("UPDATE oauth_states SET expires_at = ?", ((datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),))
    assert error_of(callback(client, state)) == "STATE_INVALID"
    assert fake.requests == [] and github_links("unlinked") == []


def test_k3_state_of_another_person(client_as, connect_settings, monkeypatch):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch)
    state = start(client_as("admin_linked"))
    assert error_of(callback(client_as("unlinked"), state)) == "STATE_INVALID"
    assert fake.requests == [] and github_links("unlinked") == [] and github_links("admin_linked") == []


@pytest.mark.parametrize("other", ["slack", "jira"])
def test_k3_the_state_of_another_provider_is_not_a_github_state(client_as, connect_settings, monkeypatch, other):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch)
    monkeypatch.setattr(settings, "SLACK_CLIENT_ID", "EXAMPLE-slack-id")
    monkeypatch.setattr(settings, "SLACK_CLIENT_SECRET", "EXAMPLE-slack-secret")
    monkeypatch.setattr(settings, "SLACK_TEAM_ID", "T0EXAMPLE1")
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_ID", "EXAMPLE-atlassian-id")
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_SECRET", "EXAMPLE-atlassian-secret")
    client = client_as("unlinked")
    response = client.get(f"/api/{other}/connect", follow_redirects=False)
    state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
    assert error_of(callback(client, state)) == "STATE_INVALID"
    assert fake.requests == [] and github_links("unlinked") == []


def test_k3_a_github_state_is_not_a_jira_or_slack_state(client_as, connect_settings, monkeypatch):
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_ID", "EXAMPLE-atlassian-id")
    monkeypatch.setattr(settings, "ATLASSIAN_CLIENT_SECRET", "EXAMPLE-atlassian-secret")
    client = client_as("unlinked")
    state = start(client)
    response = client.get("/api/jira/callback", params={"code": "x", "state": state}, follow_redirects=False)
    assert parse_qs(urlparse(response.headers["location"]).query).get("connect_error") == ["STATE_INVALID"]
    assert rows("SELECT used_at FROM oauth_states") == [(None,)]


def test_k3_no_session_is_state_invalid_and_calls_nobody(client_as, anonymous_client, connect_settings, monkeypatch):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch)
    state = start(client_as("unlinked"))
    assert error_of(callback(anonymous_client(), state)) == "STATE_INVALID"
    assert fake.requests == []


@pytest.mark.parametrize("state", ["", "garbage", "x" * 500, "../../etc"])
def test_k3_a_made_up_state_is_state_invalid(client_as, connect_settings, monkeypatch, state):
    fake = FakeOAuth(monkeypatch)
    assert error_of(callback(client_as("unlinked"), state)) == "STATE_INVALID"
    assert fake.requests == []


def test_k3_a_callback_without_any_parameter_never_breaks(client_as, connect_settings):
    response = client_as("unlinked").get("/api/github/callback", follow_redirects=False)
    assert error_of(response) in {"STATE_INVALID", "PROVIDER_REFUSED"}


@pytest.mark.parametrize("extra", [{"error": "access_denied"}, {"error": "access_denied", "error_description": "x"},
                                   {"code": ""}])
def test_k3_user_cancelled_is_provider_refused_and_calls_nobody(client_as, connect_settings, monkeypatch, extra):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client), **extra)) == "PROVIDER_REFUSED"
    assert fake.requests == [] and github_links("unlinked") == []


def test_k3_a_missing_code_is_provider_refused(client_as, connect_settings, monkeypatch):
    fake = FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    response = client.get("/api/github/callback", params={"state": start(client)}, follow_redirects=False)
    assert error_of(response) == "PROVIDER_REFUSED" and fake.requests == []


@pytest.mark.parametrize("kwargs", [
    {"token_status": 401},
    {"token_status": 500},
    {"token_answer": {"error": "bad_verification_code", "error_description": "The code passed is incorrect"}},
    {"token_answer": {"access_token": ""}},
    {"token_answer": {"access_token": 12345}},
    {"token_answer": {"access_token": None}},
    {"token_answer": {}},
    {"token_answer": ["access_token"]},
    {"token_content": b"access_token=EXAMPLE&token_type=bearer"},
    {"token_content": b"not json at all"},
    {"user_status": 401},
    {"user_status": 403},
    {"user_answer": {"login": "no id"}},
    {"user_answer": {"id": "7003"}},
    {"user_answer": {"id": 0}},
    {"user_answer": {"id": -7003}},
    {"user_answer": {"id": True}},
    {"user_answer": {"id": 7003.5}},
    {"user_answer": {"id": None}},
    {"user_answer": {"id": [7003]}},
    {"user_answer": [7003]},
    {"error": httpx.ConnectTimeout("timeout")},
    {"error": httpx.ConnectError("refused")},
])
def test_k3_provider_problems_are_provider_refused(client_as, connect_settings, monkeypatch, kwargs):
    put_world(link=False)
    FakeOAuth(monkeypatch, **kwargs)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert github_links("unlinked") == []


@pytest.mark.parametrize("kwargs", [
    {"token_status": 401}, {"token_status": 500},
    {"token_answer": {"error": "bad_verification_code"}},
    {"token_answer": {"access_token": ""}}, {"token_answer": {"access_token": 12345}}, {"token_answer": {}},
    {"token_content": b"access_token=EXAMPLE&token_type=bearer"},
])
def test_k3_a_bad_token_answer_never_reaches_the_user_call(client_as, connect_settings, monkeypatch, kwargs):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch, **kwargs)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert [r.url.host for r in fake.requests] == ["github.com"]  # the user endpoint is never asked
    assert github_links("unlinked") == []


def test_k3_a_failure_at_the_user_call_does_not_link_even_with_a_good_token(client_as, connect_settings, monkeypatch):
    put_world(link=False)
    fake = FakeOAuth(monkeypatch, user_status=500)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert len(fake.requests) == 2


def test_k3_unknown_account(client_as, connect_settings, monkeypatch):
    put_world(link=False)
    FakeOAuth(monkeypatch, user_id=424242)  # not in github_users
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "UNKNOWN_ACCOUNT"
    assert github_links("unlinked") == []


def test_k3_account_taken_and_the_old_link_stays(client_as, connect_settings, monkeypatch):
    put_world()
    link_github("unlinked", MERT_GH)
    FakeOAuth(monkeypatch, user_id=int(ALI_GH))
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "ACCOUNT_TAKEN"
    assert github_links("unlinked") == [(MERT_GH, "admin")]
    assert github_links("ali") == [(ALI_GH, "admin")]


def test_k3_connect_cannot_steal_a_link_of_another_person(client_as, connect_settings, monkeypatch):
    put_world()
    FakeOAuth(monkeypatch, user_id=int(ALI_GH))
    client = client_as("ayse")
    assert error_of(callback(client, start(client))) == "ACCOUNT_TAKEN"
    assert github_links("ayse") == [(AYSE_GH, "admin")] and github_links("ali") == [(ALI_GH, "admin")]


def test_k3_link_github_account_function_codes(fixture_accounts):
    module = connect_github()
    put_world()
    put_free_user()
    connection = connect(settings.DATABASE_PATH)
    try:
        person = lambda name: connection.execute("SELECT id FROM people WHERE username = ?", (name,)).fetchone()[0]
        assert module.link_github_account(connection, person("unlinked"), "70a1", NOW) == "UNKNOWN_ACCOUNT"
        assert module.link_github_account(connection, person("unlinked"), "", NOW) == "UNKNOWN_ACCOUNT"
        assert module.link_github_account(connection, person("unlinked"), "123456", NOW) == "UNKNOWN_ACCOUNT"
        assert module.link_github_account(connection, person("unlinked"), ALI_GH, NOW) == "ACCOUNT_TAKEN"
        assert module.link_github_account(connection, person("unlinked"), MERT_GH, NOW) is None
        assert module.link_github_account(connection, person("unlinked"), MERT_GH, NOW) is None  # again
        assert github_links("unlinked") == [(MERT_GH, "self")]
        assert module.link_github_account(connection, person("admin"), DENIZ_GH, NOW, link_method="admin") is None
        assert github_links("admin") == [(DENIZ_GH, "admin")]
    finally:
        connection.close()


def test_k3_finish_callback_without_a_person_is_state_invalid(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    try:
        assert connect_github().finish_callback(connection, None, "x", "code", None, NOW) == "STATE_INVALID"
    finally:
        connection.close()


def test_k3_start_connect_without_settings_raises_not_configured_and_writes_nothing(fixture_accounts):
    connection = connect(settings.DATABASE_PATH)
    try:
        with pytest.raises(connect_github().NotConfigured):
            connect_github().start_connect(connection, 1, NOW)
    finally:
        connection.close()
    assert rows("SELECT COUNT(*) FROM oauth_states") == [(0,)]


def test_k3_read_github_user_id_returns_the_digits_text(monkeypatch):
    FakeOAuth(monkeypatch, user_id=7003)
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", FAKE_SECRET)
    assert connect_github().read_github_user_id(FAKE_CODE) == "7003"
    FakeOAuth(monkeypatch, user_id=0)
    with pytest.raises(connect_github().ProviderRefused):
        connect_github().read_github_user_id(FAKE_CODE)


def test_k3_no_token_secret_code_or_state_anywhere(client_as, connect_settings, monkeypatch, caplog):
    put_world(link=False)
    caplog.set_level(logging.DEBUG)
    FakeOAuth(monkeypatch)
    client = client_as("unlinked")
    connect_response = client.get("/api/github/connect", follow_redirects=False)
    state = parse_qs(urlparse(connect_response.headers["location"]).query)["state"][0]
    response = callback(client, state)
    assert_connected(response)
    secrets = [FAKE_SECRET, FAKE_TOKEN, FAKE_CODE, state]
    server_log = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for secret in secrets:
        assert secret not in server_log
        assert secret not in response.headers["location"] and secret not in response.text
    for secret in [FAKE_SECRET, FAKE_TOKEN]:
        assert secret not in connect_response.headers["location"]
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        dump = "\n".join(connection.iterdump())
    finally:
        connection.close()
    for secret in secrets:
        assert secret not in dump


@pytest.mark.parametrize("kwargs", [
    {"error": httpx.ConnectError(f"failed with {FAKE_TOKEN} and {FAKE_SECRET}")},
    {"token_answer": {"error": f"bad {FAKE_SECRET}", "error_description": FAKE_TOKEN}},
    {"user_answer": {"message": f"echo {FAKE_TOKEN}"}},
])
def test_k3_a_provider_error_logs_no_secret(client_as, connect_settings, monkeypatch, caplog, kwargs):
    put_world(link=False)
    caplog.set_level(logging.DEBUG)
    FakeOAuth(monkeypatch, **kwargs)
    client = client_as("unlinked")
    response = callback(client, start(client))
    assert error_of(response) == "PROVIDER_REFUSED"
    server_log = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for secret in (FAKE_TOKEN, FAKE_SECRET, FAKE_CODE):
        assert secret not in server_log
        assert secret not in response.text and secret not in response.headers["location"]


def test_k3_a_transport_error_logs_only_the_error_type(client_as, connect_settings, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    FakeOAuth(monkeypatch, error=httpx.ConnectError(f"failed with {FAKE_TOKEN}"))
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"
    assert FAKE_TOKEN not in caplog.text
    assert "ConnectError" in caplog.text


def test_k3_the_callback_never_answers_500(client_as, connect_settings, monkeypatch):
    class Broken(Exception):
        pass

    def explode():
        raise Broken("secret-value")

    monkeypatch.setattr(connect_github(), "make_http_client", explode)
    client = client_as("unlinked")
    assert error_of(callback(client, start(client))) == "PROVIDER_REFUSED"


def test_k3_a_github_link_changes_nothing_in_slack_and_jira_questions(client_as, connect_settings, monkeypatch,
                                                                       sent_to_ai):
    put_world(link=False)
    github_on(monkeypatch)
    FakeOAuth(monkeypatch, user_id=int(ALI_GH))
    client = client_as("ali")
    assert_connected(callback(client, start(client)))
    assert ask(client, "#dev'i özetle")["status"] == "ok"
    assert ask(client, "@DEV'i özetle")["status"] == "ok"
    assert links("ali", "slack") == [("U0CA5HH3M1V", "admin")]


# --- the link-github command ------------------------------------------------------------------------------------------

def run(*argv):
    output: list[str] = []
    code = run_command(
        list(argv), database_path=settings.DATABASE_PATH, now=lambda: datetime(2026, 12, 11, tzinfo=timezone.utc),
        write=output.append, read_password=lambda prompt: pytest.fail("no password needed"),
    )
    return code, output


def test_k3_link_github_command_links_with_method_admin(fixture_accounts):
    put_world(link=False)
    code, output = run("link-github", "--username", "unlinked", "--github-id", MERT_GH)
    assert code == 0, output
    assert github_links("unlinked") == [(MERT_GH, "admin")]
    assert not any(FAKE_SECRET in line or fake_github.TOKEN in line for line in output)


def assert_the_command_exists():
    """A valid call works (so a later code 2 is the real refusal, not an unknown command)."""
    assert run("link-github", "--username", "admin", "--github-id", DENIZ_GH)[0] == 0


@pytest.mark.parametrize("github_id", ["424242", "70a1", "abc", ""])
def test_k3_link_github_command_unknown_account(fixture_accounts, github_id):
    put_world(link=False)
    assert_the_command_exists()
    code, _ = run("link-github", "--username", "unlinked", "--github-id", github_id)
    assert code == 2
    assert github_links("unlinked") == []


def test_k3_link_github_command_taken_account(fixture_accounts):
    put_world()
    assert_the_command_exists()
    code, _ = run("link-github", "--username", "unlinked", "--github-id", ALI_GH)
    assert code == 2
    assert github_links("unlinked") == [] and github_links("ali") == [(ALI_GH, "admin")]


def test_k3_link_github_command_unknown_user_and_missing_arguments(fixture_accounts):
    put_world(link=False)
    assert_the_command_exists()
    assert run("link-github", "--username", "nobody-here", "--github-id", MERT_GH)[0] == 2
    assert run("link-github", "--username", "unlinked")[0] == 2
    assert run("link-github", "--github-id", MERT_GH)[0] == 2


def test_k3_link_github_does_not_touch_other_links(fixture_accounts):
    put_world(link=False)
    slack_before = links("ali", "slack")
    assert run("link-github", "--username", "ali", "--github-id", ALI_GH)[0] == 0
    assert links("ali", "slack") == slack_before and links("ali", "jira") == [("acc-ali", "admin")]
