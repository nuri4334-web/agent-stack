"""S6-06 own tests: the `github_pr` executor through POST /api/actions/{id}/approve, with the fake GitHub."""
import json
import pathlib
import re

import pytest

from app import ai, settings
from app.actions import github_pr, store
from app.database.schema import connect
from app.github_connector.client import GitHubError
from tests import fake_github
from tests.s6_06_impl_helpers import NEW, OLD, PATH, REPO, SERVICE, FakeAI, execute, person_id, rows, write_world, writer

pytestmark = pytest.mark.usefixtures("fixture_accounts")


@pytest.fixture
def world(monkeypatch):
    write_world(monkeypatch)
    fake = fake_github.FakeGitHub()
    monkeypatch.setattr(github_pr, "make_client", lambda: writer(fake))
    return fake


def suggest(monkeypatch, approver="ayse", **changes):
    from app.assistant import code_fix
    monkeypatch.setattr(ai, "ask", FakeAI())
    from tests.s6_06_impl_helpers import NOW, github_client
    c = connect(settings.DATABASE_PATH)
    try:
        assert code_fix.run_code_fix_suggestions(c, lambda: NOW, client=github_client()).created == 1
    finally:
        c.close()
    action_id, payload = rows("SELECT id, payload FROM actions")[0]
    if changes:
        data = json.loads(payload) | changes
        execute("UPDATE actions SET payload = ? WHERE id = ?", (json.dumps(data), action_id))
    return action_id


def approve(client_as, action_id, who="ayse"):
    return client_as(who).post(f"/api/actions/{action_id}/approve")


def status():
    return rows("SELECT status, error_code, payload FROM actions")[0]


def test_approve_opens_the_pull_request(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    r = approve(client_as, action_id)
    assert r.status_code == 200, r.text
    body = r.json()["action"]
    assert body["status"] == "done" and body["result"] == {
        "ref": "PR #12", "url": f"https://github.com/{fake_github.ORG}/payments/pull/12"}
    branch = f"agent-stack/fix-{action_id[:8]}"
    assert [w["method"] for w in world.writes] == ["POST", "PUT", "POST"]
    assert world.branch_files == {("payments", branch): {PATH: SERVICE.replace(OLD, NEW).encode()}}
    (pull,) = world.pulls
    assert pull["head"] == branch and pull["base"] == "main" and pull["title"] == f"Agent Stack: fix in {PATH}"
    assert pull["body"].endswith("Requested and approved by ayse in Agent Stack.")
    assert pull["body"].startswith("refund_ratio divides by the refund amount.\n\n")
    assert fake_github.FILES["payments"][PATH] == SERVICE  # main untouched
    assert rows("SELECT decision, reason_code FROM audit_events WHERE step = 'action'") == [("ok", None)]
    assert status()[2] == "{}"  # the payload is cleared


def test_placeholder_in_the_explanation_is_not_in_the_body(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch, explanation="PERSON_1 found it")
    assert approve(client_as, action_id).status_code == 200
    assert world.pulls[0]["body"] == "Requested and approved by ayse in Agent Stack."


def test_live_permission_lost(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    monkeypatch.setitem(fake_github.COLLABORATORS["payments"], "ayse-dev", "read")
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["reason"] == "NO_WRITE_PERMISSION"
    assert world.writes == [] and status()[:2] == ("failed", "NO_WRITE_PERMISSION")


def test_file_changed(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    monkeypatch.setitem(fake_github.FILES, "payments", {**fake_github.FILES["payments"], PATH: SERVICE + "# x\n"})
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["reason"] == "FILE_CHANGED"
    assert world.writes == []


def test_file_gone(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    files = dict(fake_github.FILES["payments"])
    del files[PATH]
    monkeypatch.setitem(fake_github.FILES, "payments", files)
    assert approve(client_as, action_id).json()["error"]["reason"] == "FILE_CHANGED"


def test_old_text_gone_or_twice(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch, old="no such line")
    assert approve(client_as, action_id).json()["error"]["reason"] == "PATCH_NOT_APPLICABLE"
    assert world.writes == []


@pytest.mark.parametrize("changes,reason", [
    ({"new": "x PERSON_1"}, "PATCH_NOT_APPLICABLE"),
    ({"old": "[REDACTED]"}, "PATCH_NOT_APPLICABLE"),
    ({"new": "import os"}, "RISKY_CHANGE"),
    ({"path": ".github/workflows/x.yml"}, "RISKY_CHANGE"),
    ({"title": None}, "PATCH_NOT_APPLICABLE"),
    ({"blob_sha": 5}, "PATCH_NOT_APPLICABLE"),
])
def test_recheck_of_the_payload(client_as, monkeypatch, world, changes, reason):
    action_id = suggest(monkeypatch, **changes)
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["reason"] == reason and world.writes == []


def test_repo_not_allowed_blocked_or_github_off(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [REPO])
    assert approve(client_as, action_id).json()["error"]["reason"] == "REPO_NOT_ALLOWED"
    assert world.writes == [] and world.requests == []  # blocked: not even a read


def test_repo_excluded_and_token_empty(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    execute("UPDATE github_repos SET status = 'excluded'")
    assert approve(client_as, action_id).json()["error"]["reason"] == "REPO_NOT_ALLOWED"


def test_token_empty(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert approve(client_as, action_id).json()["error"]["reason"] == "REPO_NOT_ALLOWED"


def test_approver_without_github_account(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    execute("DELETE FROM linked_accounts WHERE source = 'github' AND source_account_id = '7002'")
    r = approve(client_as, action_id)
    assert r.status_code == 409 and r.json()["error"]["reason"] == "NO_GITHUB_ACCOUNT"


def test_github_error_in_recheck_is_a_502_not_a_500(client_as, monkeypatch):
    write_world(monkeypatch)

    class Broken:
        def collaborator_permission(self, *_a):
            raise GitHubError("http_500")

        def close(self):
            pass

    monkeypatch.setattr(github_pr, "make_client", lambda: Broken())
    action_id = suggest(monkeypatch)
    r = approve(client_as, action_id)
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert status()[:2] == ("failed", "TARGET_ERROR") and status()[2] == "{}"
    assert rows("SELECT decision, reason_code FROM audit_events WHERE step = 'action'") == [("error", "TARGET_ERROR")]


def test_other_exception_in_recheck_keeps_old_behaviour(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)

    def boom():
        raise RuntimeError("x")

    monkeypatch.setattr(github_pr, "make_client", boom)
    with pytest.raises(RuntimeError):
        approve(client_as, action_id)
    assert status()[0] == "failed"


@pytest.mark.parametrize("step,status_code", [("pulls", 500), ("contents", 409), ("refs", 422)])
def test_write_failure_is_a_502(client_as, monkeypatch, world, step, status_code):
    action_id = suggest(monkeypatch)
    world.fail_writes[step] = status_code
    r = approve(client_as, action_id)
    assert r.status_code == 502 and r.json()["error"]["code"] == "TARGET_ERROR"
    assert status()[:2] == ("failed", "TARGET_ERROR") and world.pulls == []


def test_not_configured_client(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    from app.actions.registry import TargetError
    with pytest.raises(TargetError):
        github_pr.make_client()
    monkeypatch.setattr(settings, "GITHUB_TOKEN", fake_github.TOKEN)
    from app.github_connector.writer import HttpxGitHubWriter
    assert isinstance(github_pr.make_client(), HttpxGitHubWriter)


def test_executor_is_registered_and_snoozed_stays_approvable(client_as, monkeypatch, world):
    from app.actions import registry
    assert registry.executor_for("github_pr").kind == "github_pr"
    action_id = suggest(monkeypatch)
    r = client_as("ayse").post(f"/api/actions/{action_id}/cancel", json={"reason": "not_now"})
    assert r.status_code == 204 and status()[0] == "snoozed" and json.loads(status()[2])["old"] == OLD
    assert approve(client_as, action_id).status_code == 200


def test_dismiss_clears_the_payload_and_nothing_new_comes(client_as, monkeypatch, world):
    action_id = suggest(monkeypatch)
    assert client_as("ayse").post(f"/api/actions/{action_id}/cancel", json={"reason": "dismiss"}).status_code == 204
    assert status()[0] == "dismissed" and status()[2] == "{}"
    from app.assistant import code_fix
    from tests.s6_06_impl_helpers import NOW, github_client
    fake_ai = FakeAI()
    monkeypatch.setattr(ai, "ask", fake_ai)
    execute("DELETE FROM assistant_seen WHERE ref LIKE 'file:%'")  # even after the same-file period
    c = connect(settings.DATABASE_PATH)
    try:
        assert code_fix.run_code_fix_suggestions(c, lambda: NOW, client=github_client()).created == 0
    finally:
        c.close()
    assert fake_ai.calls == []


def test_the_card_is_shown_by_the_actions_list(client_as, monkeypatch, world):
    suggest(monkeypatch)
    body = client_as("ayse").get("/api/actions").json()["actions"][0]
    assert body["title"] == "Open this pull request?" and body["origin"] == "assistant" and body["can_approve"]
    assert body["diff"] == {"path": PATH, "old": OLD, "new": NEW}
    assert [f["label"] for f in body["fields"]] == ["Repository", "File", "Why"]
    assert client_as("ali").get("/api/actions").json()["actions"] == []


def test_writes_only_in_the_two_files():
    root = pathlib.Path(__file__).resolve().parent.parent / "app"
    names = ("create_branch(", "update_file(", "open_pull_request(")
    found = {p.relative_to(root).as_posix() for p in root.rglob("*.py") if any(n in p.read_text() for n in names)}
    assert found == {"github_connector/writer.py", "actions/github_pr.py"}
    client_source = (root / "github_connector" / "client.py").read_text()
    assert not re.search(r'"(POST|PUT|PATCH|DELETE)"', client_source.split('"""', 2)[2])
    writer_source = (root / "github_connector" / "writer.py").read_text()
    assert '"PATCH"' not in writer_source and '"DELETE"' not in writer_source and "force" not in writer_source.split('"""', 2)[2].replace("force-push", "")
