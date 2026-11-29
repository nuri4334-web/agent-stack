"""S5-02 own tests: invites, people and the invite command (no real service; temporary database)."""
import logging
import sqlite3
import threading
from datetime import datetime, timedelta, timezone

import pytest

from app import settings
from app.accounts import invites
from app.accounts.commands import run_command
from app.database.schema import connect
from tests.auth_clients import TEST_PASSWORD

NOW = datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)
STRONG = "A-strong-pass-2026"


@pytest.fixture(autouse=True)
def _reset_invites():
    invites.reset_invite_attempts()
    yield
    invites.reset_invite_attempts()


def _db():
    return connect(settings.DATABASE_PATH)


def _create(connection, username="newbie", name="New Person", created_by=None, now=NOW):
    if created_by is None:
        created_by = connection.execute("SELECT id FROM people WHERE username = 'admin'").fetchone()[0]
    return invites.create_invite(
        connection, username=username, name=name, created_by=created_by, now=now, ttl_hours=72,
    )


def test_create_stores_only_the_hash_and_role_user(fixture_accounts):
    connection = _db()
    created = _create(connection)
    assert invites.is_invite_token(created.token)
    rows = connection.execute("SELECT token_hash FROM invitations").fetchall()
    assert rows == [(invites.hash_invite_token(created.token),)]
    assert created.token not in str(connection.execute("SELECT * FROM invitations").fetchall())
    assert connection.execute(
        "SELECT role, password_hash FROM people WHERE username = 'newbie'").fetchone() == ("user", None)
    assert datetime.fromisoformat(created.expires_at) == NOW + timedelta(hours=72)


def test_new_invite_replaces_old_and_saves_new_name(fixture_accounts):
    connection = _db()
    first = _create(connection)
    second = _create(connection, name="Better Name", now=NOW + timedelta(hours=1))
    later = NOW + timedelta(hours=2)
    with pytest.raises(invites.InviteError) as error:
        invites.read_invite(connection, first.token, later)
    assert error.value.code == "INVITE_INVALID"
    assert invites.read_invite(connection, second.token, later).name == "Better Name"
    assert connection.execute("SELECT COUNT(*) FROM invitations").fetchone()[0] == 2


def test_taken_and_inactive_person(fixture_accounts):
    connection = _db()
    with pytest.raises(invites.InviteError) as error:
        _create(connection, username="ali")
    assert error.value.code == "USERNAME_TAKEN"
    _create(connection)
    invites.set_person_active(connection, 1, "newbie", False)
    before = connection.execute("SELECT COUNT(*) FROM invitations").fetchone()[0]
    with pytest.raises(invites.InviteError) as error:
        _create(connection, name="Other Name")
    assert error.value.code == "PERSON_INACTIVE"
    assert connection.execute("SELECT COUNT(*) FROM invitations").fetchone()[0] == before
    assert connection.execute("SELECT display_name FROM people WHERE username='newbie'").fetchone()[0] == "New Person"


def test_bad_fields_are_invalid_request(fixture_accounts):
    connection = _db()
    for username, name in (("A B", "x"), ("ab", "x"), ("newbie", "   "), ("newbie", "x" * 101)):
        with pytest.raises(invites.InviteError) as error:
            _create(connection, username=username, name=name)
        assert error.value.code == "INVALID_REQUEST"


def test_accept_weak_password_keeps_invite_then_strong_works_once(fixture_accounts):
    connection = _db()
    created = _create(connection)
    with pytest.raises(invites.InviteError) as error:
        invites.accept_invite(connection, created.token, "short", NOW)
    assert error.value.code == "WEAK_PASSWORD"
    accepted = invites.accept_invite(connection, created.token, STRONG, NOW)
    assert accepted.person.username == "newbie" and accepted.person.role == "user"
    assert connection.execute(
        "SELECT COUNT(*) FROM audit_events WHERE step='login' AND decision='passed' AND person_id = ?",
        (accepted.person.id,)).fetchone()[0] == 1
    with pytest.raises(invites.InviteError) as error:
        invites.accept_invite(connection, created.token, STRONG, NOW)
    assert error.value.code == "INVITE_INVALID"


def test_expired_unknown_malformed_inactive_and_has_password_all_invalid(fixture_accounts):
    connection = _db()
    created = _create(connection)
    late = NOW + timedelta(hours=73)
    for token, when in ((created.token, late), (invites.new_invite_token(), NOW), ("x", NOW), ("a" * 500, NOW)):
        with pytest.raises(invites.InviteError) as error:
            invites.read_invite(connection, token, when)
        assert error.value.code == "INVITE_INVALID"
    invites.set_person_active(connection, 1, "newbie", False)
    with pytest.raises(invites.InviteError):
        invites.read_invite(connection, created.token, NOW)
    invites.set_person_active(connection, 1, "newbie", True)
    connection.execute("UPDATE people SET password_hash = (SELECT password_hash FROM people WHERE username='ali') "
                       "WHERE username = 'newbie'")
    connection.commit()
    with pytest.raises(invites.InviteError):
        invites.accept_invite(connection, created.token, STRONG, NOW)


def test_waiting_person_cannot_log_in(fixture_accounts, anonymous_client):
    _create(_db())
    client = anonymous_client()
    for password in (TEST_PASSWORD, "", STRONG, "x" * 20):
        r = client.post("/api/auth/login", json={"username": "newbie", "password": password or "y"})
        assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_people_list_flags(fixture_accounts):
    connection = _db()
    _create(connection)
    people = {p["username"]: p for p in invites.list_people(connection, NOW)}
    assert people["newbie"]["invite_pending"] and not people["newbie"]["has_password"]
    assert people["ali"]["has_password"] and people["ali"]["slack_linked"] and people["ali"]["jira_linked"]
    assert not people["ali"]["invite_pending"] and not people["admin"]["slack_linked"]
    assert list(people) == sorted(people)
    assert not {p["username"]: p for p in invites.list_people(connection, NOW + timedelta(hours=100))}[
        "newbie"]["invite_pending"]
    invites.set_person_active(connection, 1, "newbie", False)
    assert not {p["username"]: p for p in invites.list_people(connection, NOW)}["newbie"]["invite_pending"]
    for person in people.values():
        assert set(person) == {"username", "name", "role", "active", "has_password", "slack_linked", "jira_linked",
                               "invite_pending"}


def test_limiter_is_per_kind_and_ip():
    for _ in range(invites.INVITE_REQUEST_LIMIT):
        assert invites.invite_limiter.claim(invites.READ, "1.2.3.4", NOW) is None
    assert invites.invite_limiter.claim(invites.READ, "1.2.3.4", NOW) >= 1
    assert invites.invite_limiter.claim(invites.ACCEPT, "1.2.3.4", NOW) is None
    assert invites.invite_limiter.claim(invites.READ, "5.6.7.8", NOW) is None
    assert invites.invite_limiter.claim(invites.READ, "1.2.3.4", NOW + timedelta(minutes=16)) is None


def test_parallel_accepts_one_wins(fixture_accounts):
    connection = _db()
    created = _create(connection)
    results = []

    def worker():
        c = _db()
        try:
            invites.accept_invite(c, created.token, STRONG, NOW)
            results.append("ok")
        except invites.InviteError as error:
            results.append(error.code)
        except Exception as error:  # a 500 would be a bug
            results.append(type(error).__name__)
        finally:
            c.close()

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["INVITE_INVALID"] * 3 + ["ok"]


def test_http_flow_cookie_me_and_no_token_in_logs(fixture_accounts, client_as, anonymous_client, caplog):
    admin = client_as("admin")
    caplog.set_level(logging.DEBUG)
    r = admin.post("/api/admin/invites", json={"username": "Newbie", "name": "New Person"})
    assert r.status_code == 201
    url = r.json()["invite_url"]
    assert url.startswith(f"{settings.PUBLIC_BASE_URL}/invite/")
    token = url.rsplit("/", 1)[1]
    assert admin.post("/api/admin/invites", json={"username": "x1y", "name": "n", "role": "admin"}).status_code == 422
    anon = anonymous_client()
    assert anon.get(f"/api/invites/{token}").json()["username"] == "newbie"
    assert anon.post(f"/api/invites/{token}/accept", json={"password": "short"}).json()["error"]["code"] == \
        "WEAK_PASSWORD"
    r = anon.post(f"/api/invites/{token}/accept", json={"password": STRONG})
    assert r.status_code == 204 and "agentstack_session" in anon.cookies
    assert anon.get("/api/auth/me").json()["username"] == "newbie"
    assert anon.post(f"/api/invites/{token}/accept", json={"password": STRONG}).status_code == 404
    server_logs = " ".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    assert token not in server_logs and STRONG not in server_logs
    stored = _db().execute("SELECT group_concat(request_id || step || coalesce(reason_code,'')) FROM audit_events"
                           ).fetchone()[0]
    assert token not in stored


def test_http_auth_and_rate_limit(fixture_accounts, client_as, anonymous_client):
    body = {"username": "newbie", "name": "New Person"}
    assert anonymous_client().post("/api/admin/invites", content=b"not json").status_code == 401
    assert client_as("ali").post("/api/admin/invites", json=body).status_code == 403
    admin = client_as("admin")
    admin.post("/api/admin/invites", json=body)
    assert admin.post("/api/admin/invites", json={"username": "ali", "name": "Ali"}).json()["error"]["code"] == \
        "USERNAME_TAKEN"
    anon = anonymous_client()
    token = "A" * 43
    for _ in range(20):
        assert anon.get(f"/api/invites/{token}").status_code == 404
    r = anon.get(f"/api/invites/{token}")
    assert r.status_code == 429 and r.json()["error"]["code"] == "TOO_MANY_REQUESTS" and "Retry-After" in r.headers
    assert anon.post(f"/api/invites/{token}/accept", json={"password": STRONG}).status_code == 404


def test_http_people_endpoints(fixture_accounts, client_as):
    admin = client_as("admin")
    ali = client_as("ali")
    assert ali.get("/api/admin/people").status_code == 403
    assert admin.post("/api/admin/people/admin/deactivate").json()["error"]["code"] == "SELF_DEACTIVATE"
    assert admin.post("/api/admin/people/nobody/deactivate").json()["error"]["code"] == "NOT_FOUND"
    assert admin.post("/api/admin/people/ali/deactivate").status_code == 204
    assert ali.get("/api/auth/me").status_code == 401
    assert admin.post("/api/admin/people/ali/activate").status_code == 204
    names = [p["username"] for p in admin.get("/api/admin/people").json()["people"]]
    assert "ali" in names and names == sorted(names)


def test_invite_command(fixture_accounts, tmp_path):
    out: list[str] = []
    argv = ["invite", "--username", "cmduser", "--name", "Cmd User"]
    code = run_command(argv, database_path=settings.DATABASE_PATH, now=lambda: NOW, write=out.append,
                       read_password=lambda _: "")
    assert code == 0 and out[0].startswith(f"Invite link (shown only now): {settings.PUBLIC_BASE_URL}/invite/")
    token = out[0].rsplit("/", 1)[1]
    connection = _db()
    assert connection.execute("SELECT created_by FROM invitations").fetchone()[0] == connection.execute(
        "SELECT id FROM people WHERE username='admin'").fetchone()[0]
    assert invites.read_invite(connection, token, NOW).username == "cmduser"


def test_invite_command_without_admin_writes_nothing(tmp_path):
    path = tmp_path / "empty.db"
    out: list[str] = []
    code = run_command(["invite", "--username", "cmduser", "--name", "Cmd"], database_path=path, now=lambda: NOW,
                       write=out.append, read_password=lambda _: "")
    assert code == 2 and "admin" in out[0]
    assert sqlite3.connect(path).execute("SELECT COUNT(*) FROM people").fetchone()[0] == 0


def test_access_log_filter_hides_token_only():
    token = "T" * 43
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:1", "POST", f"/api/invites/{token}/accept", "1.1", 204), None)
    assert invites.InviteTokenLogFilter().filter(record)
    line = record.getMessage()
    assert token not in line and "/api/invites/[hidden]/accept" in line and "POST" in line and "204" in line
    other = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s "%s %s"', ("a", "GET", "/api/channels"), None)
    invites.InviteTokenLogFilter().filter(other)
    assert other.getMessage() == 'a "GET /api/channels"'


def test_filter_is_installed_once_on_the_access_logger():
    import app.main  # noqa: F401
    invites.install_access_log_filter()
    found = [f for f in logging.getLogger("uvicorn.access").filters if isinstance(f, invites.InviteTokenLogFilter)]
    assert len(found) == 1
