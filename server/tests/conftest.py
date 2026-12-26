"""Shared pytest configuration for all tests."""
from datetime import datetime, timezone

import pytest

from app import ai, settings, sync_scheduler
from app.actions import registry as action_registry
from app.data_selection import selection
from app.filters import injection
from app.main import app
from app.slack_connector import seed
from app.database.schema import connect
from app.accounts.login_limit import reset_login_attempts
from app.accounts.rules import hash_password
from app.audit.event_limit import reset_unauthenticated_events
from tests import fake_jira
from tests.auth_clients import (
    TEST_PASSWORD, TEST_PERSON, make_anonymous_client, make_client_as, write_fixture_accounts,
)

# Channel id lists for tests (independent of .env): genel, dev, yonetim of the demo seed; C_IK is the fake #ik.
TEST_ALLOWED_CHANNELS = ["C0C8ATRM073", "C0C83M051QD", "C0CB44VUCF2"]
TEST_BLOCKED_CHANNELS = ["C_IK"]


@pytest.fixture(scope="session")
def _seed_data():
    return seed.read_seed(seed.SEED_PATH)


@pytest.fixture(autouse=True)
def _temporary_database(monkeypatch, tmp_path, _seed_data):
    """In every test, a temporary database with the seed loaded instead of the real server/agentstack.db."""
    path = tmp_path / "test-agentstack.db"
    connection = connect(path)
    try:
        seed.load_seed(
            connection, _seed_data, TEST_ALLOWED_CHANNELS,
            lambda: datetime(2026, 10, 24, tzinfo=timezone.utc),
            blocked_channels=TEST_BLOCKED_CHANNELS,
        )
    finally:
        connection.close()
    monkeypatch.setattr(settings, "DATABASE_PATH", path)
    return path


@pytest.fixture(autouse=True)
def _channel_settings(monkeypatch):
    """In every test, the channel lists of the question-time check come from here, not from the developer's .env."""
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", list(TEST_ALLOWED_CHANNELS))
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", list(TEST_BLOCKED_CHANNELS))
    selection.reset_reported_warnings()
    yield
    selection.reset_reported_warnings()


@pytest.fixture(autouse=True)
def _sprint5_settings(monkeypatch):
    """In every test the Sprint 5 settings have test values, never the developer's .env (no secret, no real site)."""
    values = {
        "PUBLIC_BASE_URL": "http://localhost:5173", "INVITE_TTL_HOURS": 72,
        "SLACK_CLIENT_ID": "", "SLACK_CLIENT_SECRET": "", "SLACK_TEAM_ID": "",
        "SLACK_REDIRECT_URI": "http://localhost:8000/api/slack/callback",
        "JIRA_BASE_URL": "", "JIRA_EMAIL": "", "JIRA_API_TOKEN": "",
        "ALLOWED_JIRA_PROJECTS": list(fake_jira.TEST_ALLOWED_JIRA_PROJECTS),
        "BLOCKED_JIRA_PROJECTS": list(fake_jira.TEST_BLOCKED_JIRA_PROJECTS),
        "ATLASSIAN_CLIENT_ID": "", "ATLASSIAN_CLIENT_SECRET": "",
        "ATLASSIAN_REDIRECT_URI": "http://localhost:8000/api/jira/callback",
        "SYNC_INTERVAL_MINUTES": 5,
    }
    for name, value in values.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture(autouse=True)
def _sprint6_settings(monkeypatch):
    """In every test the Sprint 6 settings have their defaults, never the developer's .env."""
    monkeypatch.setattr(settings, "ACTION_TTL_MINUTES", 30)
    monkeypatch.setattr(settings, "JIRA_TASK_ISSUE_TYPE", "Task")
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    monkeypatch.setattr(settings, "GITHUB_ORG", "")
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [])
    monkeypatch.setattr(settings, "GITHUB_CLIENT_ID", "")
    monkeypatch.setattr(settings, "GITHUB_CLIENT_SECRET", "")
    monkeypatch.setattr(settings, "GITHUB_REDIRECT_URI", "http://localhost:8000/api/github/callback")
    monkeypatch.setattr(settings, "CAUTION_MIN", 0.95)  # S6-26


@pytest.fixture(autouse=True)
def _action_registry(monkeypatch):
    """Every test starts with the executors registered at import time and leaves no executor behind (S6-15).

    A test that needs a fake executor registers it with registry.register; it is gone after the test.
    """
    monkeypatch.setattr(action_registry, "_executors", dict(action_registry._executors))


@pytest.fixture(autouse=True)
def _no_follow_up_syncs(monkeypatch):
    """S7-03: an approval starts no background sync in tests (it would outlive the temporary database and could build a
    real client). The follow-up's own tests switch it on with fakes. No follow-up thread survives any test."""
    monkeypatch.setattr(sync_scheduler, "FOLLOW_UPS_ENABLED", False)
    yield
    assert sync_scheduler.stop_follow_ups(10), "a follow-up sync thread did not end"


@pytest.fixture(autouse=True)
def _default_fake_provider(monkeypatch):
    """In every test, force the fake provider and an empty key by default.

    So even if the developer's .env file says AI_PROVIDER=gemini,
    general tests such as test_skeleton.py never send a request to the real Gemini API.
    """
    monkeypatch.setattr(settings, "AI_PROVIDER", "fake")
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "")


@pytest.fixture(autouse=True)
def _reset_login_attempts():
    """The login attempt counter is in memory: every test starts with an empty one."""
    reset_login_attempts()
    yield
    reset_login_attempts()


@pytest.fixture(autouse=True)
def _reset_unauthenticated_events():
    """The event limit of /api/ask without a session is in memory: every test starts with an empty one."""
    reset_unauthenticated_events()
    yield
    reset_unauthenticated_events()


@pytest.fixture(autouse=True)
def _session_cookie_secure(monkeypatch):
    """In every test the session cookie is Secure, even if the developer's .env says SESSION_COOKIE_SECURE=false."""
    monkeypatch.setattr(settings, "SESSION_COOKIE_SECURE", True)


@pytest.fixture(scope="session")
def _fixture_password_hash():
    """One real scrypt hash of TEST_PASSWORD per test session (scrypt is slow; its parameters are not lowered)."""
    return hash_password(TEST_PASSWORD)


class _NoModelClassifier:
    """A classifier that never flags: the INJECTION probability is 0.0 for every text, so detect() decides only with
    the rule layer (a rule hit never changes the score). Nothing is loaded; torch and transformers are not needed."""

    def predict(self, text):
        return [0.0]


def _unavailable_loader():
    raise injection.DetectorUnavailable("detector unavailable in this test")


@pytest.fixture(autouse=True)
def fake_detector():
    """In every test the hidden instruction detector uses only the rule layer (injection.matches_rules) and loads no model.

    injection.warm_up() -> True; injection.detect(text) -> InjectionResult(suspicious, score), where suspicious is the
    rule decision and the score is 0.0. The detector itself is not replaced (only its model loader), so the real
    flow (normalize, empty text, too long text) stays as in production. A test that sets its own injection._loader
    (the detector's own tests) still overrides this.

    S6-18: this fake model scores every text 0.0, so here RULE_MIN_SCORE is 0.0 and a rule hit alone stays suspicious,
    as before S6-18. The S6-18 tests set the real value themselves (with a fake model that scores attacks high).
    """
    injection._reset_for_tests()
    injection._loader = _NoModelClassifier
    saved = (injection.RULE_MIN_SCORE, dict(injection.SOURCE_THRESHOLDS))
    injection.configure(0.0, saved[1])
    yield
    injection.configure(*saved)
    injection._reset_for_tests()


@pytest.fixture
def detector_unavailable(fake_detector):
    """The detector does not work: injection.warm_up() -> False and injection.detect(text) -> suspicious=True for every
    text. Cleaned after the test, so the next test starts with the fake_detector again."""
    injection._reset_for_tests()
    injection._loader = _unavailable_loader
    yield
    injection._reset_for_tests()


@pytest.fixture
def fixture_accounts(_temporary_database, _fixture_password_hash):
    """Writes the five test accounts (auth_clients.FIXTURE_ACCOUNTS) to the temporary database.

    S5-01: also the small Jira test data (fake_jira.write_jira_test_data) and the Jira links: ali -> acc-ali and
    ayse -> acc-ayse; admin and the others have no Jira account. Not autouse: other tests see an empty people
    table and no Jira data.
    TEST_PERSON must be the real row of ali: the gateway writes its id to the audit log (foreign key to people).
    """
    connection = connect(_temporary_database)
    try:
        write_fixture_accounts(connection, _fixture_password_hash, "2026-10-24T00:00:00+00:00")
        fake_jira.write_jira_test_data(connection, "2026-10-24T00:00:00+00:00")
        fake_jira.link_jira_accounts(connection, "2026-10-24T00:00:00+00:00")
        ali_id = connection.execute("SELECT id FROM people WHERE username = 'ali'").fetchone()[0]
        assert ali_id == TEST_PERSON.id, "TEST_PERSON.id must be the id of the account ali"
    finally:
        connection.close()


@pytest.fixture
def client_as(fixture_accounts):
    """client_as("ali") -> a new client signed in as that test account (names: auth_clients.FIXTURE_ACCOUNTS)."""
    return lambda name: make_client_as(app, name)


@pytest.fixture
def anonymous_client():
    """anonymous_client() -> a new client without a session cookie."""
    return lambda: make_anonymous_client(app)


@pytest.fixture
def sent_to_ai(monkeypatch):
    """Captures the data texts sent to the AI; calls the real fake provider (the counter works, starts at 0)."""
    captured = []
    real = ai.ask

    def spy(instruction, data):
        captured.append(data)
        return real(instruction=instruction, data=data)

    monkeypatch.setattr(ai, "ask", spy)
    ai.reset_fake_counter()
    return captured
