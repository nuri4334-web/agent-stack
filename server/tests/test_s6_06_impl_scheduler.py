"""S6-06 own tests: the assistant step of the sync, the builder's last_author_id reset, the fake GitHub's old behaviour."""
import json
import re
from datetime import datetime, timezone

import pytest

from app import ai, settings, sync_scheduler
from app.database.schema import connect
from app.github_connector import sync as github_sync
from app.github_connector.client import HttpxGitHubClient
from app.repo_map import builder
from tests import fake_github
from tests.s6_06_impl_helpers import NOW, PATH, FakeAI, execute, github_client, rows, write_world

T0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


def test_assistant_step_without_github_makes_no_code_fix_work(monkeypatch):
    from app.assistant import code_fix

    def boom(*_a, **_k):
        raise AssertionError("the code fix part must not run without GitHub")

    monkeypatch.setattr(code_fix, "run_code_fix_suggestions", boom)
    assert sync_scheduler.assistant_step("auto", lambda: NOW) == "ok"
    assert rows("SELECT 1 FROM actions") == []


@pytest.mark.usefixtures("fixture_accounts")
def test_assistant_step_runs_and_makes_a_suggestion(monkeypatch):
    write_world(monkeypatch)
    monkeypatch.setattr(ai, "ask", FakeAI())
    assert sync_scheduler.assistant_step("auto", lambda: NOW, client=github_client()) == "ok"
    assert len(rows("SELECT 1 FROM actions WHERE kind = 'github_pr' AND origin = 'assistant'")) == 1


def test_assistant_step_error_is_contained(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    from app.assistant import code_fix

    def boom(*_a, **_k):
        raise RuntimeError("x")

    monkeypatch.setattr(code_fix, "run_code_fix_suggestions", boom)
    assert sync_scheduler.assistant_step("auto", lambda: NOW, client=github_client()) == "error"


def test_the_assistant_runs_after_github(monkeypatch):
    order = []
    for name in ("slack_step", "jira_step", "github_step", "assistant_step"):
        monkeypatch.setattr(sync_scheduler, name, lambda trigger, now, client=None, name=name: order.append(name))
    sync_scheduler._run_steps("auto", lambda: NOW, None, None, None)
    assert order == ["slack_step", "jira_step", "github_step", "assistant_step"]


def test_a_failing_assistant_step_stops_nothing(monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("x")

    monkeypatch.setattr(sync_scheduler, "assistant_step", boom)
    monkeypatch.setattr(sync_scheduler, "slack_step", lambda *a, **k: "ok")
    monkeypatch.setattr(sync_scheduler, "jira_step", lambda *a, **k: "ok")
    monkeypatch.setattr(sync_scheduler, "github_step", lambda *a, **k: "ok")
    sync_scheduler._run_steps("auto", lambda: NOW, None, None, None)  # does not raise


def test_last_author_is_forgotten_when_the_blob_changes(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    monkeypatch.setattr(settings, "GITHUB_ORG", fake_github.ORG)

    def fake_ai(instruction, data):
        lines = re.findall(r"^(?:<<<msg-[0-9a-f]+>>>)\n([^\n]+)", data, re.MULTILINE)
        return ai.AIResponse(answer="\n".join(f"{p}: does it" for p in lines), model="fake-v1", duration_ms=1.0)

    monkeypatch.setattr(ai, "ask", fake_ai)
    files = {"a.py": "x = 1\n", "b.py": "y = 1\n"}
    monkeypatch.setitem(fake_github.FILES, "payments", files)

    def sync():
        c = connect(settings.DATABASE_PATH)
        try:
            github_sync.run_github_sync(c, lambda: T0, "command", client=HttpxGitHubClient(
                fake_github.TOKEN, lambda _s: None, transport=fake_github.FakeGitHub().transport()))
        finally:
            c.close()

    sync()
    execute("UPDATE github_repos SET status = 'allowed' WHERE repo_id = '5001'")
    sync()
    execute("UPDATE github_files SET last_author_id = '7001'")
    monkeypatch.setitem(fake_github.FILES, "payments", {"a.py": "x = 2\n", "b.py": "y = 1\n", "c.py": "z = 1\n"})
    sync()
    got = dict(rows("SELECT path, last_author_id FROM github_files WHERE repo_id = '5001'"))
    assert got["a.py"] is None  # changed: forgotten
    assert got["b.py"] == "7001"  # unchanged: kept
    assert got["c.py"] is None
