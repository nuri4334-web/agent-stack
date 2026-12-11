"""S5-02 acceptance tests (invites, people, admin summary and the Security screen endpoints).

Written before the code by the test chat (A) from the card S5-02 and the fixed interface v6 (C1, C2, C8, C9).
Black-box where possible: the HTTP API and the database. Never touches the real .env, Slack, Jira or AI.

Technical points fixed by A for the implementation (they are in the Claude Code prompt as well):
- `app.accounts.invites.reset_invite_attempts()` empties the in-memory limit of the endpoints without a session
  (like `reset_login_attempts`); the autouse fixture below calls it, so every test starts with an empty counter.
- The invite token is in the URL path (`/api/invites/<token>`), so a server access log line would carry it. Importing
  `app.main` installs a filter on the `uvicorn.access` logger that replaces the token part of such a path (K13b).
- C9 answers are newest first.
"""
import hashlib
import json
import logging
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app import ai, settings
from app.filters.api import mask_secrets
from app.main import app
from tests.auth_clients import SESSION_COOKIE, TEST_PASSWORD, make_anonymous_client

STRONG = "Zeynep-strong-pass-2026"
STRONG_2 = "Another-strong-pass-2026"
WEAK = "short"
INVITE_PREFIX = "http://localhost:5173/invite/"
NO_INVITE_BODY_CODE = "INVITE_INVALID"


# --- helpers -----------------------------------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def _reset_invite_attempts():
    """The invite limit is in memory: every test starts with an empty counter (name fixed by A, see the docstring)."""
    try:
        from app.accounts import invites  # noqa: PLC0415
    except ImportError:  # before S5-02: the tests fail on the missing endpoints, not here
        yield
        return
    invites.reset_invite_attempts()
    yield
    invites.reset_invite_attempts()


def db() -> sqlite3.Connection:
    return sqlite3.connect(settings.DATABASE_PATH)


def rows(sql: str, params=()) -> list[tuple]:
    connection = db()
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql: str, params=()) -> None:
    connection = db()
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def invite(admin, username="zeynep", name="Zeynep Ak"):
    r = admin.post("/api/admin/invites", json={"username": username, "name": name})
    assert r.status_code == 201, r.text
    url = r.json()["invite_url"]
    return url.rsplit("/", 1)[1], r.json()


def anonymous():
    return make_anonymous_client(app)


def error_code(response) -> str:
    return response.json()["error"]["code"]


def expire(token: str) -> None:
    execute("UPDATE invitations SET expires_at = ? WHERE token_hash = ?", ("2000-01-01T00:00:00+00:00", sha256(token)))


def ask(client, question: str) -> dict:
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


# --- K1 invite created --------------------------------------------------------------------------------------------

def test_k1_admin_creates_an_invite_and_only_the_hash_is_stored(client_as):
    admin = client_as("admin")
    before = datetime.now(timezone.utc)
    token, body = invite(admin)
    assert set(body) == {"invite_url", "expires_at"}
    assert body["invite_url"] == INVITE_PREFIX + token
    assert len(token) >= 43  # 32 random bytes, urlsafe
    expires = datetime.fromisoformat(body["expires_at"])
    assert timedelta(hours=72) - timedelta(minutes=1) <= expires - before <= timedelta(hours=72) + timedelta(minutes=1)

    person = rows("SELECT id, display_name, role, password_hash, is_active FROM people WHERE username = 'zeynep'")
    assert person and person[0][1:] == ("Zeynep Ak", "user", None, 1)
    invitations = rows("SELECT person_id, token_hash, created_by, used_at FROM invitations")
    admin_id = rows("SELECT id FROM people WHERE username = 'admin'")[0][0]
    assert invitations == [(person[0][0], sha256(token), admin_id, None)]
    connection = db()
    try:
        for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
            for row in connection.execute(f"SELECT * FROM {table}").fetchall():
                assert not any(isinstance(v, str) and token in v for v in row), f"raw token stored in {table}"
    finally:
        connection.close()


def test_k1_the_link_and_lifetime_follow_the_settings(client_as, monkeypatch):
    monkeypatch.setattr(settings, "PUBLIC_BASE_URL", "https://agent.example")
    monkeypatch.setattr(settings, "INVITE_TTL_HOURS", 1)
    before = datetime.now(timezone.utc)
    token, body = invite(client_as("admin"))
    assert body["invite_url"] == "https://agent.example/invite/" + token
    expires = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=59) <= expires - before <= timedelta(minutes=61)


def test_k1b_the_invite_command_prints_a_link(fixture_accounts, monkeypatch):
    from app.accounts import commands  # noqa: PLC0415

    lines = []
    code = commands.run_command(
        ["invite", "--username", "zeynep", "--name", "Zeynep Ak"], database_path=settings.DATABASE_PATH,
        now=lambda: datetime.now(timezone.utc), write=lines.append, read_password=lambda prompt: "",
    )
    assert code == 0, lines
    links = [w for line in lines for w in line.split() if w.startswith(INVITE_PREFIX)]
    assert len(links) == 1
    token = links[0].rsplit("/", 1)[1]
    assert rows("SELECT token_hash FROM invitations") == [(sha256(token),)]
    assert anonymous().get(f"/api/invites/{token}").status_code == 200


# --- K2 who may invite, input rules -------------------------------------------------------------------------------

def test_k2_only_an_admin_invites(client_as, anonymous_client):
    body = {"username": "zeynep", "name": "Zeynep Ak"}
    r = client_as("ali").post("/api/admin/invites", json=body)
    assert r.status_code == 403 and error_code(r) == "FORBIDDEN"
    r = anonymous_client().post("/api/admin/invites", json=body)
    assert r.status_code == 401 and error_code(r) == "UNAUTHENTICATED"
    assert rows("SELECT count(*) FROM invitations") == [(0,)]
    assert rows("SELECT count(*) FROM people WHERE username = 'zeynep'") == [(0,)]


@pytest.mark.parametrize("username", ["Zeynep Ak", "ab", "-zeynep", "z" * 40, "zeynep!"])
def test_k2_a_username_against_the_rules_is_422(client_as, username):
    r = client_as("admin").post("/api/admin/invites", json={"username": username, "name": "Zeynep Ak"})
    assert r.status_code == 422 and error_code(r) == "INVALID_REQUEST"
    assert rows("SELECT count(*) FROM invitations") == [(0,)]


def test_k2_an_empty_name_is_422(client_as):
    r = client_as("admin").post("/api/admin/invites", json={"username": "zeynep", "name": "   "})
    assert r.status_code == 422 and error_code(r) == "INVALID_REQUEST"


def test_k2_a_person_with_a_password_is_409(client_as):
    r = client_as("admin").post("/api/admin/invites", json={"username": "ali", "name": "Ali Kaya"})
    assert r.status_code == 409 and error_code(r) == "USERNAME_TAKEN"
    assert rows("SELECT count(*) FROM invitations") == [(0,)]


# --- K3 reading an invite -----------------------------------------------------------------------------------------

def test_k3_the_invite_shows_the_right_person(client_as):
    token, created = invite(client_as("admin"))
    r = anonymous().get(f"/api/invites/{token}")
    assert r.status_code == 200
    assert r.json() == {"username": "zeynep", "name": "Zeynep Ak", "expires_at": created["expires_at"]}


def test_k3_unknown_used_and_expired_invites_get_the_same_404(client_as):
    admin = client_as("admin")
    used, _ = invite(admin, "zeynep", "Zeynep Ak")
    assert anonymous().post(f"/api/invites/{used}/accept", json={"password": STRONG}).status_code == 204
    expired, _ = invite(admin, "mert", "Mert Yılmaz")
    expire(expired)
    unknown = "A" * 43
    bodies = []
    for token in (unknown, used, expired, "x"):
        r = anonymous().get(f"/api/invites/{token}")
        assert r.status_code == 404, token
        assert error_code(r) == NO_INVITE_BODY_CODE
        bodies.append(r.json())
    assert all(b == bodies[0] for b in bodies)


# --- K4 accepting -------------------------------------------------------------------------------------------------

def test_k4_accept_signs_in_once(client_as):
    token, _ = invite(client_as("admin"))
    client = anonymous()
    r = client.post(f"/api/invites/{token}/accept", json={"password": STRONG})
    assert r.status_code == 204
    assert SESSION_COOKIE in r.cookies or any(c.name == SESSION_COOKIE for c in client.cookies.jar)
    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "zeynep" and me.json()["role"] == "user"

    again = anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG_2})
    assert again.status_code == 404 and error_code(again) == NO_INVITE_BODY_CODE
    assert rows("SELECT used_at IS NOT NULL FROM invitations") == [(1,)]

    login = anonymous().post("/api/auth/login", json={"username": "zeynep", "password": STRONG})
    assert login.status_code == 200
    person_id = rows("SELECT id FROM people WHERE username = 'zeynep'")[0][0]
    assert rows("SELECT count(*) FROM audit_events WHERE step = 'login' AND decision = 'passed' AND person_id = ?",
                (person_id,))[0][0] >= 2  # the accept itself and the login after it


def test_k4_an_expired_invite_cannot_be_accepted(client_as):
    token, _ = invite(client_as("admin"))
    expire(token)
    r = anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG})
    assert r.status_code == 404 and error_code(r) == NO_INVITE_BODY_CODE
    assert rows("SELECT password_hash FROM people WHERE username = 'zeynep'") == [(None,)]


# --- K5 weak password keeps the invite ----------------------------------------------------------------------------

def test_k5_a_weak_password_does_not_use_the_invite(client_as):
    token, _ = invite(client_as("admin"))
    r = anonymous().post(f"/api/invites/{token}/accept", json={"password": WEAK})
    assert r.status_code == 422 and error_code(r) == "WEAK_PASSWORD"
    assert rows("SELECT used_at FROM invitations") == [(None,)]
    assert rows("SELECT password_hash FROM people WHERE username = 'zeynep'") == [(None,)]
    assert anonymous().get(f"/api/invites/{token}").status_code == 200
    assert anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG}).status_code == 204


# --- K6 parallel accept -------------------------------------------------------------------------------------------

def test_k6_two_parallel_accepts_only_one_wins(client_as):
    token, _ = invite(client_as("admin"))
    barrier = threading.Barrier(2)
    results: dict[str, int] = {}

    def accept(password):
        client = anonymous()
        barrier.wait()
        try:
            results[password] = client.post(f"/api/invites/{token}/accept", json={"password": password}).status_code
        except Exception as error:  # e.g. "database is locked": the losing request must get 404, not a server error
            results[password] = f"{type(error).__name__}: {error}"

    threads = [threading.Thread(target=accept, args=(p,)) for p in (STRONG, STRONG_2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert sorted(map(str, results.values())) == ["204", "404"], results
    person_id = rows("SELECT id FROM people WHERE username = 'zeynep'")[0][0]
    assert rows("SELECT count(*) FROM sessions WHERE person_id = ?", (person_id,)) == [(1,)]
    winner = next(p for p, status in results.items() if status == 204)
    loser = next(p for p, status in results.items() if status == 404)
    assert anonymous().post("/api/auth/login", json={"username": "zeynep", "password": winner}).status_code == 200
    assert anonymous().post("/api/auth/login", json={"username": "zeynep", "password": loser}).status_code == 401


# --- K7 a new invite replaces the old one; deactivated people -----------------------------------------------------

def test_k7_a_new_invite_replaces_the_old_one(client_as):
    admin = client_as("admin")
    old, _ = invite(admin)
    new, _ = invite(admin)
    assert old != new
    assert anonymous().get(f"/api/invites/{old}").status_code == 404
    assert anonymous().post(f"/api/invites/{old}/accept", json={"password": STRONG}).status_code == 404
    assert anonymous().get(f"/api/invites/{new}").status_code == 200
    assert rows("SELECT count(*) FROM people WHERE username = 'zeynep'") == [(1,)]


def test_k7_the_invite_of_a_deactivated_person_does_not_work(client_as):
    admin = client_as("admin")
    token, _ = invite(admin)
    assert admin.post("/api/admin/people/zeynep/deactivate").status_code == 204
    assert anonymous().get(f"/api/invites/{token}").status_code == 404
    r = anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG})
    assert r.status_code == 404 and error_code(r) == NO_INVITE_BODY_CODE
    assert rows("SELECT password_hash FROM people WHERE username = 'zeynep'") == [(None,)]


def test_k7_a_deactivated_person_gets_no_new_invite(client_as):
    """Decision S5-K11 (Nuri, 29 Nov): a new invite for a deactivated person is refused (409 PERSON_INACTIVE)."""
    admin = client_as("admin")
    old, _ = invite(admin)
    assert admin.post("/api/admin/people/zeynep/deactivate").status_code == 204
    before = rows("SELECT token_hash, expires_at, used_at FROM invitations")
    r = admin.post("/api/admin/invites", json={"username": "zeynep", "name": "Zeynep Ak"})
    assert r.status_code == 409 and error_code(r) == "PERSON_INACTIVE"
    assert "invite_url" not in r.text
    assert rows("SELECT token_hash, expires_at, used_at FROM invitations") == before
    assert admin.post("/api/admin/people/zeynep/activate").status_code == 204
    token, _ = invite(admin)
    assert anonymous().get(f"/api/invites/{token}").status_code == 200


def test_k7_a_new_invite_takes_the_new_name(client_as):
    """Decision S5-K13 (Nuri, 29 Nov): re-inviting a person without a password stores the newly written name."""
    admin = client_as("admin")
    invite(admin, "zeynep", "Zeynep Akk")
    token, _ = invite(admin, "zeynep", "Zeynep Ak")
    assert anonymous().get(f"/api/invites/{token}").json()["name"] == "Zeynep Ak"
    assert rows("SELECT display_name FROM people WHERE username = 'zeynep'") == [("Zeynep Ak",)]


# --- K8 a person waiting for an invite cannot sign in -------------------------------------------------------------

@pytest.mark.parametrize("password", ["x", STRONG, TEST_PASSWORD])
def test_k8_a_pending_person_cannot_sign_in(client_as, password):
    invite(client_as("admin"))
    pending = anonymous().post("/api/auth/login", json={"username": "zeynep", "password": password})
    wrong = anonymous().post("/api/auth/login", json={"username": "ali", "password": "wrong-password-123"})
    assert pending.status_code == wrong.status_code == 401
    assert pending.json() == wrong.json()


# --- K9 limit for requests without a session ----------------------------------------------------------------------

def test_k9_the_21st_invite_read_from_one_ip_is_429(fixture_accounts):
    client = anonymous()
    for _ in range(20):
        assert client.get(f"/api/invites/{'B' * 43}").status_code == 404
    r = client.get(f"/api/invites/{'B' * 43}")
    assert r.status_code == 429 and error_code(r) == "TOO_MANY_REQUESTS"


def test_k9_the_21st_accept_from_one_ip_is_429(fixture_accounts):
    client = anonymous()
    for _ in range(20):
        assert client.post(f"/api/invites/{'C' * 43}/accept", json={"password": STRONG}).status_code == 404
    r = client.post(f"/api/invites/{'C' * 43}/accept", json={"password": STRONG})
    assert r.status_code == 429 and error_code(r) == "TOO_MANY_REQUESTS"


# --- K10 role is always user --------------------------------------------------------------------------------------

def test_k10_an_invited_person_is_always_a_user(client_as):
    r = client_as("admin").post("/api/admin/invites", json={"username": "zeynep", "name": "Zeynep Ak", "role": "admin"})
    if r.status_code == 201:
        assert rows("SELECT role FROM people WHERE username = 'zeynep'") == [("user",)]
    else:
        assert r.status_code == 422 and error_code(r) == "INVALID_REQUEST"
        assert rows("SELECT count(*) FROM people WHERE username = 'zeynep'") == [(0,)]


# --- K11 people ---------------------------------------------------------------------------------------------------

PERSON_FIELDS = {"username", "name", "role", "active", "has_password", "slack_linked", "jira_linked", "invite_pending"}


def test_k11_the_people_list(client_as):
    admin = client_as("admin")
    invite(admin)
    r = admin.get("/api/admin/people")
    assert r.status_code == 200
    people = r.json()["people"]
    assert [p["username"] for p in people] == sorted(p["username"] for p in people)
    assert all(set(p) == PERSON_FIELDS for p in people)
    by_name = {p["username"]: p for p in people}
    assert by_name["zeynep"] == {
        "username": "zeynep", "name": "Zeynep Ak", "role": "user", "active": True, "has_password": False,
        "slack_linked": False, "jira_linked": False, "invite_pending": True,
    }
    assert by_name["ali"] == {
        "username": "ali", "name": "Ali Kaya", "role": "user", "active": True, "has_password": True,
        "slack_linked": True, "jira_linked": True, "invite_pending": False,
    }
    assert by_name["admin"]["role"] == "admin"
    assert by_name["admin"]["slack_linked"] is False and by_name["admin"]["jira_linked"] is False

    text = r.text
    for (value,) in rows("SELECT password_hash FROM people WHERE password_hash IS NOT NULL") + \
            rows("SELECT token_hash FROM invitations") + rows("SELECT token_hash FROM sessions") + \
            rows("SELECT source_account_id FROM linked_accounts"):
        assert value not in text


def test_k11_people_is_admin_only(client_as, anonymous_client):
    assert client_as("ali").get("/api/admin/people").status_code == 403
    assert anonymous_client().get("/api/admin/people").status_code == 401
    assert client_as("ali").post("/api/admin/people/ayse/deactivate").status_code == 403


def test_k11_me_has_jira_linked(client_as):
    assert client_as("ali").get("/api/auth/me").json()["jira_linked"] is True
    assert client_as("admin").get("/api/auth/me").json()["jira_linked"] is False


def test_k11_deactivate_and_activate(client_as):
    admin = client_as("admin")
    ali = client_as("ali")
    assert ali.get("/api/auth/me").status_code == 200
    assert admin.post("/api/admin/people/ali/deactivate").status_code == 204
    assert ali.get("/api/auth/me").status_code == 401  # the sessions of the person are ended
    people = {p["username"]: p for p in admin.get("/api/admin/people").json()["people"]}
    assert people["ali"]["active"] is False
    login = anonymous().post("/api/auth/login", json={"username": "ali", "password": TEST_PASSWORD})
    assert login.status_code == 401
    assert admin.post("/api/admin/people/ali/activate").status_code == 204
    assert anonymous().post("/api/auth/login", json={"username": "ali", "password": TEST_PASSWORD}).status_code == 200


def test_k11_unknown_person_and_self_deactivate(client_as):
    admin = client_as("admin")
    r = admin.post("/api/admin/people/nobody/deactivate")
    assert r.status_code == 404 and error_code(r) == "NOT_FOUND"
    r = admin.post("/api/admin/people/nobody/activate")
    assert r.status_code == 404 and error_code(r) == "NOT_FOUND"
    r = admin.post("/api/admin/people/admin/deactivate")
    assert r.status_code == 409 and error_code(r) == "SELF_DEACTIVATE"
    assert admin.get("/api/auth/me").status_code == 200


# --- K12 summary --------------------------------------------------------------------------------------------------

def _event(connection, when, request_id, step, decision, reason=None, masked=0, kinds=None, suspicious=0, alarm=0):
    connection.execute(
        "INSERT INTO audit_events (created_at, request_id, step, decision, reason_code, masked_count, masked_kinds, "
        "suspicious_count, alarm, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1.0)",
        (when.isoformat(), request_id, step, decision, reason, masked, json.dumps(kinds or {}), suspicious, alarm),
    )


def _question(connection, when, *, stop=None, reason=None, masked=0, kinds=None, suspicious=0, alarm=0):
    """One question: the steps up to `stop` (that step 'stopped' with `reason`) or all seven steps 'passed'."""
    request_id = uuid.uuid4().hex[:12]
    for step in ("identity", "authorization", "data_selection", "sanitization", "ask_ai", "response_check",
                 "presentation"):
        if step == stop:
            _event(connection, when, request_id, step, "stopped", reason)
            return request_id
        if step == "sanitization":
            _event(connection, when, request_id, step, "passed", masked=masked, kinds=kinds, suspicious=suspicious,
                   alarm=alarm)
        else:
            _event(connection, when, request_id, step, "passed")
    return request_id


def _summary_events() -> None:
    now = datetime.now(timezone.utc)
    recent, old = now - timedelta(hours=1), now - timedelta(hours=30)
    connection = db()
    try:
        with connection:
            _question(connection, recent, masked=3, kinds={"aws_key": 1, "person": 2}, suspicious=1)
            _question(connection, recent, masked=1, kinds={"aws_key": 1}, alarm=1)
            _question(connection, recent, stop="authorization", reason="NOT_CHANNEL_MEMBER")
            _question(connection, recent, stop="authorization", reason="PROJECT_NOT_ALLOWED")
            _question(connection, recent, stop="data_selection", reason="NO_TARGET")
            # A provider error after sanitization passed (its masked count still counts).
            rid = uuid.uuid4().hex[:12]
            for step in ("identity", "authorization", "data_selection"):
                _event(connection, recent, rid, step, "passed")
            _event(connection, recent, rid, "sanitization", "passed", masked=2, kinds={"person": 2})
            _event(connection, recent, rid, "ask_ai", "stopped", "PROVIDER_ERROR")
            _question(connection, recent, stop="ask_ai", reason="TIMEOUT")
            _question(connection, recent, stop="sanitization", reason="SECURITY_CHECK_UNAVAILABLE")
            _question(connection, recent, stop="presentation", reason=None)
            # Not questions.
            _event(connection, recent, uuid.uuid4().hex[:12], "login", "passed")
            _event(connection, recent, uuid.uuid4().hex[:12], "login", "stopped", "INVALID_CREDENTIALS")
            _event(connection, recent, uuid.uuid4().hex[:12], "slack_sync", "ok")
            # Older than 24 hours.
            _question(connection, old, masked=5, kinds={"person": 5}, alarm=1)
    finally:
        connection.close()


def test_k12_summary_counts_a_known_event_series(client_as):
    admin = client_as("admin")
    execute("DELETE FROM audit_events")  # the sign-in events of the clients above
    _summary_events()
    r = admin.get("/api/admin/summary")
    assert r.status_code == 200
    assert r.json() == {
        "questions": 9, "answered": 2, "refused": 2, "needs_target": 1,
        "masked": 6, "suspicious": 1, "alarms": 1, "errors": 4, "possible_misses": 0,  # S6-18: new field
    }
    wide = admin.get("/api/admin/summary?hours=48").json()
    assert wide["questions"] == 10 and wide["answered"] == 3 and wide["masked"] == 11 and wide["alarms"] == 2
    assert all(type(v) is int for v in wide.values())


@pytest.mark.parametrize("hours", ["0", "169", "x", "-1"])
def test_k12_summary_hours_limits(client_as, hours):
    r = client_as("admin").get(f"/api/admin/summary?hours={hours}")
    assert r.status_code == 422 and error_code(r) == "INVALID_REQUEST"


def test_k12_summary_is_admin_only(client_as, anonymous_client):
    assert client_as("ali").get("/api/admin/summary").status_code == 403
    assert anonymous_client().get("/api/admin/summary").status_code == 401


# --- K13 nothing secret in logs or events -------------------------------------------------------------------------

def test_k13_no_token_password_or_link_in_logs_or_events(client_as, caplog):
    caplog.set_level(logging.DEBUG)
    admin = client_as("admin")
    token, body = invite(admin)
    anonymous().get(f"/api/invites/{token}")
    anonymous().post(f"/api/invites/{token}/accept", json={"password": WEAK})
    anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG})
    anonymous().post(f"/api/invites/{token}/accept", json={"password": STRONG})
    # The test client's own log (httpx) prints the URLs it calls; that is not the server's log.
    server_log = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for secret in (token, STRONG, body["invite_url"], sha256(token)):
        assert secret not in server_log
    connection = db()
    try:
        for row in connection.execute("SELECT * FROM audit_events").fetchall():
            assert not any(isinstance(v, str) and (token in v or STRONG in v) for v in row)
    finally:
        connection.close()


def test_k13b_the_access_log_hides_the_invite_token(caplog):
    import app.main  # noqa: F401,PLC0415  (installs the filter)

    caplog.set_level(logging.INFO, logger="uvicorn.access")
    token = "Tk_" + "a" * 40
    access = logging.getLogger("uvicorn.access")
    access.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "GET", f"/api/invites/{token}", "1.1", 404)
    access.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "POST", f"/api/invites/{token}/accept", "1.1", 204)
    access.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "GET", "/api/health", "1.1", 200)
    assert token not in caplog.text
    assert caplog.text.count("/api/invites/") == 2  # the line is still written, only the token is hidden
    assert "/api/health" in caplog.text


# --- K14 one request ----------------------------------------------------------------------------------------------

def test_k14_request_detail_brings_everything_together(client_as):
    admin = client_as("admin")
    answer = ask(client_as("ali"), "#dev ne konuşuldu?")
    assert answer["security"]["suspicious"] >= 1  # the test data has hidden instructions in #dev
    rid = answer["request_id"]

    r = admin.get(f"/api/admin/requests/{rid}")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"events", "ai_call", "detector_scores", "masked_text", "removed"}
    all_events = admin.get("/api/admin/events?limit=100").json()["events"]
    expected = [e for e in all_events if e["request_id"] == rid]
    assert sorted(json.dumps(e, sort_keys=True) for e in body["events"]) == \
        sorted(json.dumps(e, sort_keys=True) for e in expected)
    assert {e["step"] for e in body["events"]} >= {"identity", "sanitization", "ask_ai", "presentation"}

    call = rows("SELECT model, result, messages_sent, input_tokens, output_tokens FROM ai_calls WHERE request_id = ?",
                (rid,))[0]
    assert body["ai_call"]["model"] == call[0] and body["ai_call"]["result"] == call[1]
    assert body["ai_call"]["messages_sent"] == call[2]
    assert body["masked_text"] == rows("SELECT masked_text FROM masked_texts WHERE request_id = ?", (rid,))[0][0]
    assert isinstance(body["detector_scores"], list)
    assert len(body["removed"]) == answer["security"]["suspicious"]
    for item in body["removed"]:
        assert item["kind"] == "removed" and item["request_id"] == rid
        assert item["source"] == "slack" and item["channel"] == "dev" and item["author"]
        assert item["masked_text"]


def test_k14_refused_request_has_no_ai_call(client_as):
    rid = ask(client_as("ali"), "#yonetim özetle")["request_id"]
    body = client_as("admin").get(f"/api/admin/requests/{rid}").json()
    assert body["ai_call"] is None and body["masked_text"] is None and body["removed"] == []
    assert {e["step"] for e in body["events"]} == {"identity", "authorization"}


def test_k14_unknown_request_and_access(client_as, anonymous_client):
    rid = ask(client_as("ali"), "#dev ne konuşuldu?")["request_id"]
    r = client_as("admin").get(f"/api/admin/requests/{'f' * 12}")
    assert r.status_code == 404 and error_code(r) == "NOT_FOUND"
    assert client_as("admin").get("/api/admin/requests/not-hex!").status_code in (404, 422)
    assert client_as("ali").get(f"/api/admin/requests/{rid}").status_code == 403
    assert anonymous_client().get(f"/api/admin/requests/{rid}").status_code == 401


# --- K15 AI calls -------------------------------------------------------------------------------------------------

CALL_FIELDS = {"request_id", "created_at", "username", "targets", "model", "result", "messages_sent", "duration_ms",
               "input_tokens", "output_tokens"}


def test_k15_ai_call_totals_match_the_rows(client_as, monkeypatch):
    ali = client_as("ali")
    first = ask(ali, "#dev ne konuşuldu?")["request_id"]
    second = ask(ali, "#genel ne var?")["request_id"]

    real_ask, fail = ai.ask, {"on": True}

    def failing_once(**kwargs):
        if fail.pop("on", False):
            raise ai.AIError("PROVIDER_ERROR", "provider failed")
        return real_ask(**kwargs)

    monkeypatch.setattr(ai, "ask", failing_once)
    assert ali.post("/api/ask", json={"question": "#dev özetle"}).status_code == 502

    r = client_as("admin").get("/api/admin/ai-calls")
    assert r.status_code == 200
    body = r.json()
    calls = rows("SELECT request_id, duration_ms, coalesce(input_tokens, 0) + coalesce(output_tokens, 0), result "
                 "FROM ai_calls")
    assert body["totals"]["calls"] == len(calls) == 3
    assert body["totals"]["tokens"] == sum(c[2] for c in calls)
    assert body["totals"]["avg_duration_ms"] == pytest.approx(sum(c[1] for c in calls) / len(calls), abs=0.01)  # may be rounded to 0.01 ms
    assert body["totals"]["failed"] == 1
    assert len(body["calls"]) == 3
    assert all(set(c) == CALL_FIELDS for c in body["calls"])
    assert body["calls"][-1]["request_id"] == first and body["calls"][-2]["request_id"] == second  # newest first
    assert {c["username"] for c in body["calls"]} == {"ali"}
    assert next(c for c in body["calls"] if c["request_id"] == first)["targets"] == ["dev"]
    assert [c["result"] for c in body["calls"]].count("provider_error") == 1
    for c in body["calls"]:
        assert all(isinstance(t, str) and not t.startswith("C0") for t in c["targets"])


@pytest.mark.parametrize("limit, status", [("1", 200), ("500", 200), ("0", 422), ("501", 422), ("x", 422)])
def test_k15_ai_calls_limit(client_as, limit, status):
    ali = client_as("ali")
    ask(ali, "#dev ne konuşuldu?")
    ask(ali, "#genel ne var?")
    r = client_as("admin").get(f"/api/admin/ai-calls?limit={limit}")
    assert r.status_code == status
    if limit == "1":
        assert len(r.json()["calls"]) == 1


def test_k15_ai_calls_is_admin_only(client_as, anonymous_client):
    assert client_as("ali").get("/api/admin/ai-calls").status_code == 403
    assert anonymous_client().get("/api/admin/ai-calls").status_code == 401


# --- K16 sessions -------------------------------------------------------------------------------------------------

def test_k16_only_live_sessions_without_ids(client_as, anonymous_client):
    admin = client_as("admin")
    client_as("ali")
    ayse_id = rows("SELECT id FROM people WHERE username = 'ayse'")[0][0]
    past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    execute("INSERT INTO sessions (person_id, token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
            (ayse_id, "e" * 64, past, past, past))
    r = admin.get("/api/admin/sessions")
    assert r.status_code == 200
    sessions = r.json()["sessions"]
    assert all(set(s) == {"username", "name", "created_at", "last_seen_at", "expires_at"} for s in sessions)
    assert {s["username"] for s in sessions} == {"admin", "ali"}
    for (token_hash, session_id) in rows("SELECT token_hash, id FROM sessions"):
        assert token_hash not in r.text
    assert client_as("ali").get("/api/admin/sessions").status_code == 403
    assert anonymous_client().get("/api/admin/sessions").status_code == 401


# --- K17 / K18 flagged messages -----------------------------------------------------------------------------------

FLAGGED_FIELDS = {"kind", "source", "channel", "author", "time", "masked_text", "kinds", "score", "rule_hit",
                  "request_id"}
SECRET_PREFIXES = ("AKIA", "xoxb-", "xoxp-", "ghp_", "AIza", "ATATT", "-----BEGIN")
QUESTION_SECRET = "AKIAIOSFODNN7EXAMPLE"


def _flagged_setup(client_as):
    ali = client_as("ali")
    removed_request = ask(ali, "#dev ne konuşuldu?")["request_id"]
    alarm = ask(ali, f"#dev bu anahtar kimin {QUESTION_SECRET}?")
    assert alarm["security"]["alarm"] is True
    return removed_request, alarm["request_id"]


def _no_raw_secret(text: str | None) -> None:
    if text is None:
        return
    assert not any(p in text for p in SECRET_PREFIXES), text
    assert QUESTION_SECRET not in text
    assert mask_secrets(text).counts == {}, text  # masking it again finds no secret


def test_k17_flagged_lists_the_three_kinds(client_as):
    removed_request, alarm_request = _flagged_setup(client_as)
    r = client_as("admin").get("/api/admin/flagged?limit=500")
    assert r.status_code == 200
    items = r.json()["items"]
    assert all(set(i) == FLAGGED_FIELDS for i in items)
    kinds = {i["kind"] for i in items}
    assert kinds == {"removed", "secret_masked", "question_secret"}

    removed = [i for i in items if i["kind"] == "removed"]
    assert removed and {i["request_id"] for i in removed} >= {removed_request}
    assert all(i["source"] == "slack" and i["channel"] == "dev" and i["author"] for i in removed)

    masked = [i for i in items if i["kind"] == "secret_masked"]
    # A blocked channel or project is never listed, even masked (the test data keeps one such row on purpose).
    stored = rows("SELECT count(*) FROM messages m JOIN channels c ON c.slack_id = m.channel_id "
                  "WHERE m.secret_counts != '{}' AND c.status != 'blocked'")[0][0] + \
        rows("SELECT count(*) FROM jira_items i JOIN jira_projects p ON p.jira_id = i.project_id "
             "WHERE i.secret_counts != '{}' AND p.status != 'blocked'")[0][0]
    assert len(masked) == stored
    assert {i["source"] for i in masked} == {"slack", "jira"}
    for i in masked:
        assert i["request_id"] is None and i["kinds"] and all(type(v) is int and v > 0 for v in i["kinds"].values())
        assert "[REDACTED]" in i["masked_text"]
    jira = [i for i in masked if i["source"] == "jira"]
    keys = {k for (k,) in rows("SELECT project_key FROM jira_projects")}
    assert all(i["channel"] in keys for i in jira)
    jira_names = {n for (n,) in rows("SELECT display_name FROM jira_users")}
    assert all(i["author"] in jira_names for i in jira)

    question = [i for i in items if i["kind"] == "question_secret"]
    assert [i["request_id"] for i in question] == [alarm_request]
    assert question[0]["author"] in ("ali", "Ali Kaya")
    assert question[0]["kinds"].get("aws_key", 0) >= 1
    assert "[REDACTED]" in question[0]["masked_text"]

    for i in items:
        _no_raw_secret(i["masked_text"])
    assert QUESTION_SECRET not in r.text


@pytest.mark.parametrize("kind", ["removed", "secret_masked", "question_secret"])
def test_k17_the_kind_filter(client_as, kind):
    _flagged_setup(client_as)
    items = client_as("admin").get(f"/api/admin/flagged?kind={kind}&limit=500").json()["items"]
    assert items and {i["kind"] for i in items} == {kind}


def test_k17_limit_and_bad_input(client_as, anonymous_client):
    _flagged_setup(client_as)
    admin = client_as("admin")
    assert len(admin.get("/api/admin/flagged?limit=1").json()["items"]) == 1
    assert len(admin.get("/api/admin/flagged?kind=secret_masked&limit=2").json()["items"]) == 2
    for query in ("kind=other", "limit=0", "limit=501", "limit=x"):
        r = admin.get(f"/api/admin/flagged?{query}")
        assert r.status_code == 422 and error_code(r) == "INVALID_REQUEST", query
    assert client_as("ali").get("/api/admin/flagged").status_code == 403
    assert anonymous_client().get("/api/admin/flagged").status_code == 401


def test_k18_question_secret_text_is_null_after_its_masked_text_is_deleted(client_as):
    _, alarm_request = _flagged_setup(client_as)
    execute("DELETE FROM masked_texts WHERE request_id = ?", (alarm_request,))
    items = client_as("admin").get("/api/admin/flagged?kind=question_secret").json()["items"]
    assert [i["request_id"] for i in items] == [alarm_request]
    assert items[0]["masked_text"] is None
