"""Helpers of the S6-06 implementer's own tests: a small world written straight into the temporary database.

ayse (Slack, GitHub 7002 = write collaborator of payments, last author of src/refunds/service.py in the fake) and ali
(GitHub 7001 = admin) are linked; Deniz (a Slack user of the seed, no account) reports a bug in #dev. Nothing here goes
to a real service: GitHub is the fake (MockTransport) and the AI is a function the test replaces. Fake secrets: EXAMPLE.
"""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

from app import ai, settings
from app.filters import injection
from app.github_connector.client import HttpxGitHubClient
from app.github_connector.writer import HttpxGitHubWriter
from tests import fake_github

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
DEV = "C0C83M051QD"
DENIZ_SLACK = "U0CAKNQPNKD"
ALI_SLACK, AYSE_SLACK = "U0CA5HH3M1V", "U0CAQKKLXTN"
REPO = "5001"
PATH = "src/refunds/service.py"
SERVICE = "def refund_ratio(refund, total):\n    return total / refund\n"
OLD = "    return total / refund\n"
NEW = "    return total / refund if refund else 0\n"
REPORT = "Refunds fail with a 500 error when the amount is 0"
TS = "1712345678.000100"


def connection() -> sqlite3.Connection:
    c = sqlite3.connect(settings.DATABASE_PATH)
    c.execute("PRAGMA foreign_keys = ON")
    return c


def rows(sql, params=()):
    c = connection()
    try:
        return c.execute(sql, params).fetchall()
    finally:
        c.close()


def execute(sql, params=()):
    c = connection()
    try:
        with c:
            c.execute(sql, params)
    finally:
        c.close()


def person_id(username):
    return rows("SELECT id FROM people WHERE username = ?", (username,))[0][0]


def write_world(monkeypatch, *, text=REPORT, score=0.1, suspicious=0, sent_at=None, ts=TS, mention=None):
    """GitHub on; the repo, its collaborators, one file; one bug report in #dev. Needs the fixture_accounts."""
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    monkeypatch.setattr(settings, "ASSISTANT_DAILY_SUGGESTIONS", 5)
    monkeypatch.setattr(settings, "ASSISTANT_SUGGESTION_TTL_HOURS", 24)
    monkeypatch.setattr(settings, "ASSISTANT_GRAY_MIN", 0.95)
    files = {**fake_github.FILES["payments"], PATH: SERVICE}
    monkeypatch.setitem(fake_github.FILES, "payments", files)
    blob = fake_github.blob_sha("payments", PATH)
    execute("INSERT INTO github_users (github_id, login) VALUES ('7001', 'ali-dev'), ('7002', 'ayse-dev')")
    execute("INSERT INTO github_repos (repo_id, full_name, name, status, default_branch) "
            "VALUES (?, ?, 'payments', 'allowed', 'main')", (REPO, f"{fake_github.ORG}/payments"))
    execute("INSERT INTO github_collaborators (repo_id, github_id, permission) VALUES (?, '7001', 'admin'), "
            "(?, '7002', 'write')", (REPO, REPO))
    execute("INSERT INTO github_files (repo_id, path, blob_sha, size, clean_text, is_suspicious) "
            "VALUES (?, ?, ?, ?, ?, 0)", (REPO, PATH, blob, len(SERVICE), SERVICE))
    for username, gid in (("ali", "7001"), ("ayse", "7002")):
        execute("INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
                "VALUES (?, 'github', ?, 'admin', ?)", (person_id(username), gid, NOW.isoformat()))
    add_message(text=text, score=score, suspicious=suspicious, sent_at=sent_at, ts=ts, mention=mention)


def add_message(*, text=REPORT, score=0.1, suspicious=0, sent_at=None, ts=TS, channel=DEV, mention=None):
    sent = (sent_at or NOW - timedelta(minutes=5)).isoformat()
    body = f"<@{mention}> {text}" if mention else text
    execute("INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text, is_suspicious, detector_score, "
            "detector_rule_hit, detector_version) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
            (channel, ts, DENIZ_SLACK, sent, body, suspicious, score, injection.DETECTOR_VERSION))


def github_client():
    return HttpxGitHubClient(fake_github.TOKEN, lambda _s: None, transport=fake_github.FakeGitHub().transport())


def writer(fake: fake_github.FakeGitHub):
    return HttpxGitHubWriter(fake_github.TOKEN, lambda _s: None, transport=fake.transport())


class FakeAI:
    """Replaces ai.ask: answers with `answer` (text, or a dict that becomes JSON); records every call."""

    def __init__(self, answer=None, error=None):
        self.answer = answer if answer is not None else {"explanation": "refund_ratio divides by the refund amount.",
                                                          "old": OLD, "new": NEW}
        self.error = error
        self.calls = []

    def __call__(self, instruction, data):
        self.calls.append((instruction, data))
        if self.error:
            raise self.error
        text = self.answer if isinstance(self.answer, str) else json.dumps(self.answer)
        return ai.AIResponse(answer=text, model="fake-v1", duration_ms=1.0, input_tokens=5, output_tokens=7)
