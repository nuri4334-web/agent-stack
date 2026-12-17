"""S6-27 tests: GET /api/github/repos/{name}/map (K1-K4 of the GitHub tab card).

World (written straight into the temporary database; nothing comes from demo-data, all texts are synthetic):
ali is linked to GitHub 7001, ayse to 7002. Repos: payments (5001, allowed; ali and ayse collaborators), infra (5002,
allowed; ayse only), hr-tools (5003, excluded), vault (5004, blocked row), cold (5005, allowed, no map, ali collaborates).
No test goes to a real GitHub, Slack, Jira or AI: the GitHub client factory fails loudly and sockets to the outside
are refused.
"""
import json
import socket
import sqlite3
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app import ai, settings, sync_scheduler
from app.main import app

NOW = datetime(2026, 12, 17, 9, 0, tzinfo=timezone.utc)
ALI_GH, AYSE_GH = "7001", "7002"
PAYMENTS, INFRA, HR_TOOLS, VAULT, COLD = "5001", "5002", "5003", "5004", "5005"
NOT_FOUND_BODY = {"error": {"code": "NOT_FOUND", "message": "There is no such repository."}}
WITHHELD = "(withheld by the security check)"
COUNTED_TABLES = ("audit_events", "ai_calls", "detector_scores", "suspicious_messages", "masked_texts", "sync_runs")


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


def put_repo(repo_id, name, status, map_status="none", map_updated_at=None):
    execute(
        "INSERT OR REPLACE INTO github_repos (repo_id, full_name, name, status, default_branch, map_status, map_updated_at) "
        "VALUES (?, ?, ?, ?, 'main', ?, ?)",
        (repo_id, f"acme-test/{name}", name, status, map_status, map_updated_at),
    )


def put_collab(repo_id, github_id, permission="read"):
    execute("INSERT OR REPLACE INTO github_collaborators (repo_id, github_id, permission) VALUES (?, ?, ?)",
            (repo_id, github_id, permission))


def put_line(repo_id, path, line, edited_by=None, file_changed=0):
    execute(
        "INSERT OR REPLACE INTO repo_map (repo_id, path, line, edited_by, file_changed, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        (repo_id, path, line, edited_by, file_changed, NOW.isoformat()),
    )


def link_github(username, github_id):
    execute(
        "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
        "SELECT id, 'github', ?, 'admin', ? FROM people WHERE username = ?",
        (github_id, NOW.isoformat(), username),
    )


@pytest.fixture(autouse=True)
def _github_world(monkeypatch, fixture_accounts):
    """GitHub is on with fixed settings and every outside client fails loudly, whatever the developer's .env says."""
    for name, value in {
        "GITHUB_TOKEN": "EXAMPLE-github-token", "GITHUB_ORG": "acme-test", "BLOCKED_GITHUB_REPOS": [],
        "SLACK_BOT_TOKEN": "", "JIRA_BASE_URL": "",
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

    for github_id, login in ((ALI_GH, "ali-dev"), (AYSE_GH, "ayse-dev")):
        execute("INSERT OR REPLACE INTO github_users (github_id, login) VALUES (?, ?)", (github_id, login))
    put_repo(PAYMENTS, "payments", "allowed", "ready", "2026-12-17T08:30:00+00:00")
    put_repo(INFRA, "infra", "allowed", "ready", "2026-12-17T08:30:00+00:00")
    put_repo(HR_TOOLS, "hr-tools", "excluded", "ready", "2026-12-17T08:30:00+00:00")
    put_repo(VAULT, "vault", "blocked", "ready", "2026-12-17T08:30:00+00:00")
    put_repo(COLD, "cold", "allowed")
    for repo_id, github_id in ((PAYMENTS, ALI_GH), (PAYMENTS, AYSE_GH), (INFRA, AYSE_GH), (HR_TOOLS, ALI_GH),
                               (VAULT, ALI_GH), (COLD, ALI_GH)):
        put_collab(repo_id, github_id)
    link_github("ali", ALI_GH)
    link_github("ayse", AYSE_GH)
    put_line(PAYMENTS, "", "Payments service: charges and refunds.")
    put_line(PAYMENTS, "src/", "Application code.")
    put_line(PAYMENTS, "README.md", "Overview of the service.")
    put_line(PAYMENTS, "src/refunds/", "Refund handling.")
    put_line(PAYMENTS, "src/refunds/service.py", WITHHELD, edited_by=1, file_changed=1)
    put_line(PAYMENTS, "src/charge.py", "Creates a charge.")
    put_line(INFRA, "", "Deployment scripts.")
    put_line(VAULT, "", "Vault internals.")
    put_line(HR_TOOLS, "", "HR tools.")
    yield


def plain_client():
    return TestClient(app, base_url="https://testserver")


# --- K1: who sees the map --------------------------------------------------------------------------------------------

def test_k1_ali_sees_the_payments_map_in_path_order_with_the_repo_line_first(client_as):
    response = client_as("ali").get("/api/github/repos/payments/map")
    assert response.status_code == 200
    body = response.json()
    assert body["repo"] == "payments" and body["map_status"] == "ready"
    paths = [entry["path"] for entry in body["lines"]]
    assert paths[0] == "" and paths == sorted(paths)
    assert body["lines"][0] == {"path": "", "line": "Payments service: charges and refunds."}
    assert paths == ["", "README.md", "src/", "src/charge.py", "src/refunds/", "src/refunds/service.py"]


def test_k1_the_name_is_case_insensitive(client_as):
    client = client_as("ali")
    first = client.get("/api/github/repos/payments/map").json()
    assert client.get("/api/github/repos/PAYMENTS/map").json() == first
    assert client.get("/api/github/repos/Payments/map").status_code == 200


def test_k1_every_refusal_is_one_identical_404(client_as):
    cases = {
        "unknown": ("ali", "nothere"),
        "excluded": ("ali", "hr-tools"),
        "blocked_row": ("ali", "vault"),
        "not_collaborator": ("ali", "infra"),
        "no_github_account": ("admin", "payments"),
        "no_github_account_unknown": ("admin", "nothere"),
        "by_repo_id": ("ali", "5001"),
        "odd_name": ("ali", "..%2Fpayments"),
        "padded_name": ("ali", "payments%20"),
    }
    for label, (who, name) in cases.items():
        response = client_as(who).get(f"/api/github/repos/{name}/map")
        assert response.status_code == 404, label
        assert response.json() == NOT_FOUND_BODY, label


def test_k1_the_blocked_list_of_the_settings_always_wins(client_as, monkeypatch):
    client = client_as("ayse")
    assert client.get("/api/github/repos/infra/map").status_code == 200
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [INFRA])
    response = client.get("/api/github/repos/infra/map")
    assert response.status_code == 404 and response.json() == NOT_FOUND_BODY


def test_k1_github_off_or_a_removed_collaborator_gives_the_same_404(client_as, monkeypatch):
    client = client_as("ali")
    assert client.get("/api/github/repos/payments/map").status_code == 200
    execute("DELETE FROM github_collaborators WHERE repo_id = ? AND github_id = ?", (PAYMENTS, ALI_GH))
    response = client.get("/api/github/repos/payments/map")
    assert response.status_code == 404 and response.json() == NOT_FOUND_BODY
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert client_as("ayse").get("/api/github/repos/payments/map").status_code == 404


def test_k1_the_map_and_the_folder_list_decide_alike(client_as):
    for who in ("ali", "ayse", "admin"):
        client = client_as(who)
        for name in ("payments", "infra", "hr-tools", "vault", "cold", "nothere"):
            folders = client.get(f"/api/github/repos/{name}/folders").status_code
            assert client.get(f"/api/github/repos/{name}/map").status_code == folders, (who, name)


def test_k1_every_listed_repo_has_a_map(client_as):
    client = client_as("ayse")
    for entry in client.get("/api/github/repos").json()["repos"]:
        assert client.get(f"/api/github/repos/{entry['name']}/map").status_code == 200


def test_k1_without_a_session_it_is_401(anonymous_client):
    response = anonymous_client().get("/api/github/repos/payments/map")
    assert response.status_code == 401 and response.json()["error"]["code"] == "UNAUTHENTICATED"
    assert plain_client().get("/api/github/repos/nothere/map").status_code == 401


# --- K2: only the fixed fields ---------------------------------------------------------------------------------------

def test_k2_the_body_has_exactly_the_fixed_fields(client_as):
    body = client_as("ali").get("/api/github/repos/payments/map").json()
    assert set(body) == {"repo", "map_status", "map_updated_at", "lines"}
    assert body["map_updated_at"] == "2026-12-17T08:30:00+00:00"
    assert body["lines"] and all(set(entry) == {"path", "line"} for entry in body["lines"])


def test_k2_no_admin_fields_ids_file_text_or_collaborators_leak(client_as):
    execute("INSERT OR REPLACE INTO github_files (repo_id, path, blob_sha, size, skipped, clean_text) "
            "VALUES (?, ?, ?, ?, NULL, ?)", (PAYMENTS, "src/charge.py", "b" * 40, 40, "SECRET_FILE_BODY_MARKER = 1\n"))
    response = client_as("ali").get("/api/github/repos/payments/map")
    text = response.text
    for forbidden in ("edited", "file_changed", '"updated_at"', '"updates"', "SECRET_FILE_BODY_MARKER", "blob", "ali-dev",
                      "ayse-dev", ALI_GH, AYSE_GH, PAYMENTS, "collaborator", "@"):
        assert forbidden not in text, forbidden
    assert set(json.loads(text)) == {"repo", "map_status", "map_updated_at", "lines"}


# --- K3: withheld lines, no map --------------------------------------------------------------------------------------

def test_k3_a_withheld_line_comes_as_stored_even_when_edited(client_as):
    lines = client_as("ali").get("/api/github/repos/payments/map").json()["lines"]
    assert {"path": "src/refunds/service.py", "line": WITHHELD} in lines


@pytest.mark.parametrize("status", ["none", "building", "error"])
def test_k3_a_repo_without_a_ready_map_reports_its_status(client_as, status):
    execute("UPDATE github_repos SET map_status = ?, map_updated_at = NULL WHERE repo_id = ?", (status, COLD))
    body = client_as("ali").get("/api/github/repos/cold/map").json()
    assert body == {"repo": "cold", "map_status": status, "map_updated_at": None, "lines": []}


def test_k3_a_repo_with_no_map_at_all_is_none_and_empty(client_as):
    response = client_as("ali").get("/api/github/repos/cold/map")
    assert response.status_code == 200
    assert response.json() == {"repo": "cold", "map_status": "none", "map_updated_at": None, "lines": []}


def test_k3_the_map_of_another_repo_never_mixes_in(client_as):
    body = client_as("ayse").get("/api/github/repos/infra/map").json()
    assert body["lines"] == [{"path": "", "line": "Deployment scripts."}]


# --- K4: no AI, no GitHub, no audit row ------------------------------------------------------------------------------

def counts():
    return {table: rows(f"SELECT COUNT(*) FROM {table}")[0][0] for table in COUNTED_TABLES}


def test_k4_no_ai_call_no_github_call_and_no_new_rows(client_as, sent_to_ai, monkeypatch):
    calls = []
    monkeypatch.setattr(ai, "ask", lambda *args, **kwargs: calls.append("ai") or "x")
    monkeypatch.setattr(sync_scheduler, "make_github_client", lambda *a, **k: calls.append("github"))
    client = client_as("ali")  # the login writes its own audit row: count after it
    before = counts()
    for name in ("payments", "cold", "infra", "vault", "nothere"):
        client.get(f"/api/github/repos/{name}/map")
    assert calls == [] and sent_to_ai == []
    assert counts() == before


def test_k4_a_401_writes_no_audit_row(anonymous_client):
    before = counts()
    anonymous_client().get("/api/github/repos/payments/map")
    assert counts() == before


def test_k4_the_endpoint_changes_nothing_in_the_github_tables(client_as):
    tables = ("github_repos", "github_users", "github_collaborators", "github_files", "repo_map", "repo_map_updates")
    snapshot = {t: rows(f"SELECT * FROM {t} ORDER BY 1, 2") for t in tables}
    client_as("ali").get("/api/github/repos/payments/map")
    assert {t: rows(f"SELECT * FROM {t} ORDER BY 1, 2") for t in tables} == snapshot
