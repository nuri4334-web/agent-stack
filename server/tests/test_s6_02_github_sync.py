"""S6-02 own tests: GitHub sync, admin repositories, repo targets in /api/ask, repo list, Connect GitHub.

Only the fake GitHub of tests/fake_github.py (an httpx MockTransport); nothing goes to the real GitHub.
"""
import socket
import sqlite3
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app import ai, gateway, settings, sync_scheduler
from app.accounts import connect_github
from app.database.schema import connect
from app.github_connector import sync as github_sync
from app.github_connector.client import GitHubError, HttpxGitHubClient
from tests import fake_github
from tests.auth_clients import TEST_PERSON

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


def _now():
    return NOW


@pytest.fixture(autouse=True)
def _github_on(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    monkeypatch.setattr(settings, "GITHUB_ORG", fake_github.ORG)
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", "EXAMPLE-client-id")
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", "EXAMPLE-client-secret")


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("a test tried to open a real network connection")
    monkeypatch.setattr(socket.socket, "connect", refuse)


def fake_client():
    return HttpxGitHubClient(fake_github.TOKEN, lambda _s: None, transport=fake_github.FakeGitHub().transport())


def db():
    return connect(settings.DATABASE_PATH)


def run_sync(client=None, trigger="command"):
    connection = db()
    try:
        return github_sync.run_github_sync(connection, _now, trigger, client=client or fake_client())
    finally:
        connection.close()


def statuses():
    connection = db()
    try:
        return dict(connection.execute("SELECT name, status FROM github_repos").fetchall())
    finally:
        connection.close()


def query(sql, args=()):
    connection = db()
    try:
        return connection.execute(sql, args).fetchall()
    finally:
        connection.close()


def allow(*names):
    connection = db()
    with connection:
        for name in names:
            connection.execute("UPDATE github_repos SET status = 'allowed' WHERE name = ?", (name,))
    connection.close()


def link(username, github_id):
    connection = db()
    with connection:
        connection.execute(
            "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
            "SELECT id, 'github', ?, 'admin', ? FROM people WHERE username = ?", (github_id, NOW.isoformat(), username))
    connection.close()


# --- sync ------------------------------------------------------------------------------------------------

def test_new_repos_are_excluded_and_blocked_ones_blocked(fixture_accounts, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5003"])
    result = run_sync()
    assert result.result == "ok" and result.repos_seen == 3 and result.blocked_count == 1
    assert statuses() == {"payments": "excluded", "infra": "excluded", "hr-tools": "blocked"}
    assert query("SELECT count(*) FROM github_collaborators") == [(0,)]  # nothing allowed yet
    assert query("SELECT source, result, ok_count FROM sync_runs WHERE source = 'github'") == [("github", "ok", 0)]
    row = query("SELECT step, decision, channel_count, blocked_count, person_id FROM audit_events")[-1]
    assert row == ("github_sync", "ok", 3, 1, None)


def test_collaborators_follow_github(fixture_accounts, monkeypatch):
    run_sync()
    allow("payments")
    result = run_sync()
    assert result.ok_count == 1 and result.collaborators_written == 4
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5001'") == [(4,)]
    monkeypatch.setitem(fake_github.COLLABORATORS, "payments", {"ali-dev": "read"})
    run_sync()
    assert query("SELECT github_id, permission FROM github_collaborators") == [("7001", "read")]


def test_blocked_list_wins_over_allowed_and_deletes_data(fixture_accounts, monkeypatch):
    run_sync()
    allow("payments")
    run_sync()
    assert query("SELECT count(*) FROM github_collaborators")[0][0] > 0
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5001"])
    result = run_sync()
    assert statuses()["payments"] == "blocked"
    assert query("SELECT count(*) FROM github_collaborators")[0][0] == 0
    assert result.ok_count == 0 and result.blocked_count == 1
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
    run_sync()
    assert statuses()["payments"] == "excluded"  # no longer blocked: back to excluded, never straight to allowed


def test_listing_error_changes_nothing(fixture_accounts):
    run_sync()
    allow("payments")
    run_sync()

    class Broken:
        def org_repos(self, org):
            raise GitHubError("http_502")

    before = query("SELECT * FROM github_collaborators")
    result = run_sync(Broken())
    assert result.result == "error" and result.error_kind == "http_502"
    assert query("SELECT * FROM github_collaborators") == before
    assert query("SELECT result, error_kind FROM sync_runs WHERE source = 'github' ORDER BY id DESC LIMIT 1") == [
        ("error", "http_502")]
    assert query("SELECT decision, reason_code FROM audit_events ORDER BY id DESC LIMIT 1") == [("error", "HTTP_502")]


def test_collaborator_failure_deletes_that_repos_rows(fixture_accounts):
    run_sync()
    allow("payments", "infra")
    run_sync()

    class Flaky:
        def __init__(self):
            self.real = fake_client()

        def org_repos(self, org):
            return self.real.org_repos(org)

        def collaborators(self, full_name):
            if full_name.endswith("/payments"):
                raise GitHubError("rate_limited")
            return self.real.collaborators(full_name)

    result = run_sync(Flaky())
    assert result.result == "error" and result.error_kind == "SOME_REPOS_FAILED"
    assert result.failed_count == 1 and result.ok_count == 1
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5001'") == [(0,)]
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5002'")[0][0] == 3


def test_vanished_repo_becomes_excluded_and_loses_data(fixture_accounts, monkeypatch):
    run_sync()
    allow("hr-tools")
    run_sync()
    monkeypatch.setattr(fake_github, "REPOS", [r for r in fake_github.REPOS if r[1] != "hr-tools"])
    run_sync()
    assert statuses()["hr-tools"] == "excluded"
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5003'") == [(0,)]


def test_foreign_org_items_are_ignored(fixture_accounts):
    class Foreign:
        def org_repos(self, org):
            return [{"id": 1, "full_name": "other/evil", "default_branch": "main"},
                    {"id": True, "full_name": f"{fake_github.ORG}/x"},
                    {"id": 6001, "full_name": f"{fake_github.ORG}/Fine", "default_branch": "main"}]

    result = run_sync(Foreign())
    assert result.repos_seen == 1
    assert query("SELECT repo_id, name FROM github_repos") == [("6001", "fine")]


def test_no_names_in_the_audit_row(fixture_accounts):
    run_sync()
    allow("payments")
    run_sync()
    dumped = " ".join(str(v) for row in query("SELECT * FROM audit_events") for v in row)
    assert "payments" not in dumped and "ali-dev" not in dumped


# --- scheduler -------------------------------------------------------------------------------------------

def test_github_off_writes_no_run_row(fixture_accounts, monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert sync_scheduler.github_step("auto", _now) == "skipped"
    assert query("SELECT count(*) FROM sync_runs WHERE source = 'github'") == [(0,)]


def test_github_step_runs_with_a_client_and_never_raises(fixture_accounts):
    assert sync_scheduler.github_step("auto", _now, client=fake_client()) == "ok"
    assert sync_scheduler.github_step("auto", _now, client=object()) == "error"
    assert query("SELECT count(*) FROM sync_runs WHERE source = 'github' AND result IS NULL") == [(0,)]


def test_invalid_blocked_list_is_one_error_row(fixture_accounts, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["not-digits"])
    assert sync_scheduler.github_step("auto", _now, client=fake_client()) == "error"
    assert query("SELECT result, error_kind FROM sync_runs WHERE source = 'github'") == [("error", "InvalidSettings")]
    assert query("SELECT count(*) FROM github_repos") == [(0,)]


def test_tick_runs_github_after_the_others(fixture_accounts, monkeypatch):
    monkeypatch.setattr(sync_scheduler, "make_github_client", fake_client)
    assert sync_scheduler.tick("auto", now=_now) is True
    sources = [r[0] for r in query("SELECT source FROM sync_runs ORDER BY id")]
    assert sources[-1] == "github" and "slack" in sources and "jira" in sources


def test_start_github_sync_busy_returns_false(fixture_accounts, monkeypatch):
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.start_github_sync() is False
    finally:
        sync_scheduler._lock.release()
    monkeypatch.setattr(sync_scheduler, "make_github_client", fake_client)
    assert sync_scheduler.start_github_sync(now=_now) is True
    assert sync_scheduler.wait_idle()
    assert query("SELECT count(*) FROM github_repos") == [(3,)]


# --- admin endpoints -------------------------------------------------------------------------------------

def post_json(client, path):
    return client.post(path, json={})


def test_admin_endpoints_need_an_admin(client_as):
    for name, status in (("ali", 403),):
        client = client_as(name)
        assert client.get("/api/admin/repos").status_code == status
        assert post_json(client, "/api/admin/repos/5001/add").status_code == status
        assert post_json(client, "/api/admin/repos/5001/remove").status_code == status
    anonymous = client_as("admin")
    anonymous.cookies.clear()
    assert anonymous.get("/api/admin/repos").status_code == 401


def test_admin_list_add_remove(client_as, monkeypatch):
    monkeypatch.setattr(sync_scheduler, "make_github_client", fake_client)
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5003"])
    run_sync()
    admin = client_as("admin")
    body = admin.get("/api/admin/repos").json()
    assert body["configured"] is True and body["org"] == fake_github.ORG and body["blocked_count"] == 1
    assert [r["full_name"] for r in body["repos"]] == [f"{fake_github.ORG}/infra", f"{fake_github.ORG}/payments"]
    assert "hr-tools" not in str(body) and "5003" not in str(body)
    assert body["last_sync"]["result"] == "ok"
    assert admin.post("/api/admin/repos/5001/add", content=b"{}").status_code == 422  # not JSON content type
    response = post_json(admin, "/api/admin/repos/5001/add")
    assert response.status_code == 202 and response.json() == {"started": True}
    assert sync_scheduler.wait_idle()
    assert statuses()["payments"] == "allowed"
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5001'") == [(4,)]
    assert post_json(admin, "/api/admin/repos/5001/add").status_code == 202  # idempotent
    sync_scheduler.wait_idle()
    row = [r for r in admin.get("/api/admin/repos").json()["repos"] if r["repo_id"] == "5001"][0]
    assert row["status"] == "allowed" and row["collaborators"] == 4
    assert post_json(admin, "/api/admin/repos/5001/remove").status_code == 204
    assert statuses()["payments"] == "excluded"
    assert query("SELECT count(*) FROM github_collaborators WHERE repo_id = '5001'") == [(0,)]


def test_add_errors(client_as, monkeypatch):
    run_sync()
    admin = client_as("admin")
    assert post_json(admin, "/api/admin/repos/9999/add").status_code == 404
    assert post_json(admin, "/api/admin/repos/abc/add").status_code == 404
    assert post_json(admin, "/api/admin/repos/9999/remove").status_code == 404
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5003"])
    response = post_json(admin, "/api/admin/repos/5003/add")
    assert response.status_code == 409 and response.json()["error"]["code"] == "REPO_BLOCKED"
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    response = post_json(admin, "/api/admin/repos/5001/add")
    assert response.status_code == 503 and response.json()["error"]["code"] == "GITHUB_NOT_CONFIGURED"
    assert statuses()["payments"] == "excluded"


def test_a_blocked_row_stays_blocked_on_remove(client_as, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5003"])
    run_sync()
    assert post_json(client_as("admin"), "/api/admin/repos/5003/remove").status_code == 204
    assert statuses()["hr-tools"] == "blocked"


# --- the question and the list ---------------------------------------------------------------------------

@pytest.fixture
def ready(client_as):
    run_sync()
    allow("payments")
    run_sync()
    link("ali", "7001")
    link("unlinked", "7003")  # mert-ops: collaborator of payments (read)


def ask(client, question):
    return client.post("/api/ask", json={"question": question}).json()


def test_question_decisions_and_no_ai_on_refusal(ready, client_as, sent_to_ai):
    ali = client_as("ali")
    for question in ("repo:nope", "repo:infra", "repo:hr-tools"):  # unknown, not added, not added
        body = ask(ali, question)
        assert body["status"] == "no_access" and body["answer"] == gateway.NO_ACCESS_ANSWER
    body = ask(client_as("ayse"), "repo:payments")  # no GitHub account
    assert body["status"] == "no_access"
    reasons = [r[0] for r in query("SELECT reason_code FROM audit_events WHERE step = 'authorization'")]
    assert reasons[-4:] == ["REPO_NOT_ALLOWED", "REPO_NOT_ALLOWED", "REPO_NOT_ALLOWED", "NO_GITHUB_ACCOUNT"]
    assert sent_to_ai == []


def test_not_a_collaborator(ready, client_as, monkeypatch, sent_to_ai):
    link("ayse", "7002")
    monkeypatch.setitem(fake_github.COLLABORATORS, "payments", {"ali-dev": "admin"})
    run_sync()
    body = ask(client_as("ayse"), "repo:payments")
    assert body["status"] == "no_access"
    assert query("SELECT reason_code FROM audit_events WHERE step = 'authorization' ORDER BY id DESC LIMIT 1") == [
        ("NOT_REPO_COLLABORATOR",)]
    assert client_as("ayse").get("/api/github/repos").json() == {"repos": []}
    assert sent_to_ai == []


def test_allowed_repo_only_question_answers_no_files(ready, client_as, sent_to_ai):
    # S6-04 (approved change): files are read now, so the "no files" case is an unknown folder.
    body = ask(client_as("ali"), "repo:payments /nope what does it do?")
    assert body["status"] == "ok" and body["answer"] == gateway.NO_FILES_ANSWER
    assert body["sources"] == [] and sent_to_ai == []
    assert query("SELECT reason_code, decision FROM audit_events WHERE step = 'data_selection' "
                 "ORDER BY id DESC LIMIT 1") == [("NO_GITHUB_DATA", "stopped")]


def test_removing_the_collaborator_closes_the_repo_at_the_next_sync(ready, client_as, monkeypatch):
    ali = client_as("ali")
    assert ask(ali, "repo:payments")["status"] == "ok"
    monkeypatch.setitem(fake_github.COLLABORATORS, "payments", {"ayse-dev": "write"})
    run_sync()
    assert ask(ali, "repo:payments")["status"] == "no_access"


def test_blocking_in_settings_wins_at_question_time(ready, client_as, monkeypatch):
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["5001"])
    assert ask(client_as("ali"), "repo:payments")["status"] == "no_access"
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", ["x"])
    assert ask(client_as("ali"), "repo:payments")["status"] == "no_access"


def test_github_off_refuses(ready, client_as, monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert ask(client_as("ali"), "repo:payments")["status"] == "no_access"
    assert client_as("ali").get("/api/github/repos").json() == {"repos": []}


def test_repo_question_needs_no_slack_account(ready, client_as):
    link("admin", "7002")
    connection = db()
    with connection:
        connection.execute("INSERT OR IGNORE INTO github_collaborators (repo_id, github_id, permission) "
                           "VALUES ('5001', '7002', 'write')")
    connection.close()
    assert ask(client_as("admin"), "repo:payments")["status"] == "ok"


def test_mixed_channel_and_repo(ready, client_as):
    body = ask(client_as("ali"), "#dev repo:payments what happened?")
    assert body["status"] == "ok" and body["sources"]
    assert ask(client_as("ali"), "#dev repo:infra what happened?")["status"] == "no_access"


def test_list_and_folders(ready, client_as):
    ali = client_as("ali")
    assert ali.get("/api/github/repos").json() == {"repos": [{"name": "payments"}]}
    # S6-03 (approved change): the sync reads the files, so the folders are no longer empty (assets/ holds only a
    # binary file, which is skipped).
    assert ali.get("/api/github/repos/payments/folders").json() == {
        "folders": ["src/", "src/payments/", "src/refunds/", "tests/"]}
    assert ali.get("/api/github/repos/PAYMENTS/folders").status_code == 200
    bodies = {ali.get(f"/api/github/repos/{n}/folders").text for n in ("infra", "nope", "hr-tools", "a%2Fb")}
    assert len(bodies) == 1 and "There is no such repository." in bodies.pop()
    assert client_as("ayse").get("/api/github/repos/payments/folders").status_code == 404
    connection = db()
    with connection:
        connection.execute("INSERT INTO github_files (repo_id, path, blob_sha, size, skipped, clean_text) "
                           "VALUES ('5001', 'lib/extra/x.py', 'a', 1, NULL, 'x'), "
                           "('5001', 'secret/x.py', 'b', 1, 'secret_file', NULL)")
    connection.close()
    assert ali.get("/api/github/repos/payments/folders").json() == {
        "folders": ["lib/", "lib/extra/", "src/", "src/payments/", "src/refunds/", "tests/"]}
    ali.cookies.clear()
    assert ali.get("/api/github/repos").status_code == 401


def test_login_and_me_have_github_linked(ready, client_as):
    assert client_as("ali").get("/api/auth/me").json()["github_linked"] is True
    assert client_as("ayse").get("/api/auth/me").json()["github_linked"] is False


# --- Connect GitHub --------------------------------------------------------------------------------------

class FakeOAuth:
    def __init__(self, monkeypatch, user_id=7002, token_answer=None, user_answer=None):
        self.requests: list[httpx.Request] = []
        self.token_answer = {"access_token": "EXAMPLE-token"} if token_answer is None else token_answer
        self.user_answer = {"id": user_id, "login": "x"} if user_answer is None else user_answer
        monkeypatch.setattr(connect_github, "make_http_client", self._make)

    def _handle(self, request):
        self.requests.append(request)
        answer = self.token_answer if request.url.host == "github.com" else self.user_answer
        return httpx.Response(200, json=answer)

    def _make(self):
        return httpx.Client(transport=httpx.MockTransport(self._handle), timeout=5)


def start(client):
    response = client.get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 302
    return response, parse_qs(urlparse(response.headers["location"]).query)


def callback(client, state, **extra):
    return client.get("/api/github/callback", params={"code": "EXAMPLE-code", "state": state, **extra},
                      follow_redirects=False)


def test_connect_url_has_no_scope(client_as):
    response, q = start(client_as("ayse"))
    assert response.headers["location"].startswith("https://github.com/login/oauth/authorize?client_id=")
    assert list(q) == ["client_id", "redirect_uri", "state", "allow_signup"]
    assert q["allow_signup"] == ["false"] and "scope" not in q
    assert response.headers["cache-control"] == "no-store"


def test_connect_not_configured(client_as, monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", "")
    response = client_as("ayse").get("/api/github/connect", follow_redirects=False)
    assert response.status_code == 503 and response.json()["error"]["code"] == "CONNECT_NOT_CONFIGURED"


def test_connect_success_and_codes(ready, client_as, monkeypatch):
    oauth = FakeOAuth(monkeypatch, user_id=7003)  # mert-ops: in github_users, linked to "unlinked" already
    ayse = client_as("ayse")
    _, q = start(ayse)
    assert callback(ayse, q["state"][0]).headers["location"].endswith("/?connect_error=ACCOUNT_TAKEN")
    oauth.user_answer = {"id": 7002}
    _, q = start(ayse)
    assert callback(ayse, q["state"][0]).headers["location"].endswith("/?connected=github")
    assert query("SELECT source_account_id, link_method FROM linked_accounts WHERE source = 'github' "
                 "AND person_id = (SELECT id FROM people WHERE username = 'ayse')") == [("7002", "self")]
    token_request = oauth.requests[0]
    assert token_request.headers["accept"] == "application/json"
    assert b"EXAMPLE-code" in token_request.content
    assert oauth.requests[-1].headers["authorization"] == "Bearer EXAMPLE-token"
    # the state is single use
    assert callback(ayse, q["state"][0]).headers["location"].endswith("/?connect_error=STATE_INVALID")
    oauth.user_answer = {"id": 99999}
    _, q = start(ayse)
    assert callback(ayse, q["state"][0]).headers["location"].endswith("/?connect_error=UNKNOWN_ACCOUNT")
    # the token is never stored
    dumped = " ".join(str(v) for row in query("SELECT * FROM oauth_states") for v in row)
    assert "EXAMPLE" not in dumped


@pytest.mark.parametrize("token_answer, user_answer", [
    ({"error": "bad_verification_code"}, None),
    ({"access_token": ""}, None),
    ({"access_token": "t"}, {"id": True}),
    ({"access_token": "t"}, {"id": "7001"}),
    ({"access_token": "t"}, {"id": 0}),
    ({"access_token": "t"}, ["x"]),
])
def test_provider_refused(ready, client_as, monkeypatch, token_answer, user_answer):
    FakeOAuth(monkeypatch, token_answer=token_answer, user_answer=user_answer)
    ayse = client_as("ayse")
    _, q = start(ayse)
    assert callback(ayse, q["state"][0]).headers["location"].endswith("/?connect_error=PROVIDER_REFUSED")
    assert query("SELECT count(*) FROM linked_accounts WHERE source = 'github' AND person_id = "
                 "(SELECT id FROM people WHERE username = 'ayse')") == [(0,)]


def test_callback_without_session_and_error_param(ready, client_as, monkeypatch):
    FakeOAuth(monkeypatch)
    anonymous = client_as("ayse")
    _, q = start(anonymous)
    state = q["state"][0]
    anonymous.cookies.clear()
    assert callback(anonymous, state).headers["location"].endswith("/?connect_error=STATE_INVALID")
    ayse = client_as("ayse")
    _, q = start(ayse)
    assert callback(ayse, q["state"][0], error="access_denied").headers["location"].endswith("PROVIDER_REFUSED")


def test_link_github_command(ready, capsys):
    from app.accounts.commands import run_command
    out = []
    args = dict(database_path=settings.DATABASE_PATH, now=_now, write=out.append, read_password=lambda _p: "x")
    assert run_command(["link-github", "--username", "ayse", "--github-id", "7002"], **args) == 0
    assert run_command(["link-github", "--username", "ayse", "--github-id", "99999"], **args) == 2
    assert run_command(["link-github", "--username", "ayse", "--github-id", "7001"], **args) == 2  # taken by ali
    assert query("SELECT link_method FROM linked_accounts WHERE source = 'github' AND source_account_id = '7002'") == [
        ("admin",)]
    assert not any("EXAMPLE" in line for line in out)
