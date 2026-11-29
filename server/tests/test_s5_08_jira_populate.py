"""S5-08: tools/jira_populate.py writes the demo data to a Jira site once. Tested only against a mock transport."""
import json

import httpx

from tests import fake_jira
from tools import jira_populate

REAL_IDS = {"DEV": "20001", "OPS": "20002", "HR": "20003"}


class FakeSite:
    """The few write endpoints of the tool. `existing` = project ids that already have demo issues."""

    def __init__(self, existing=()):
        self.existing = set(existing)
        self.calls = []
        self.created = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        self.calls.append((request.method, request.url.path, body))
        path = request.url.path
        if request.method == "GET" and path.startswith("/rest/api/3/project/"):
            key = path.rsplit("/", 1)[1]
            return httpx.Response(200, json={"id": REAL_IDS[key], "key": key}) if key in REAL_IDS else \
                httpx.Response(404, json={"errorMessages": ["EXAMPLE not found"]})
        if request.method == "POST" and path == "/rest/api/3/search/jql":
            project_id = body["jql"].split()[2]
            return httpx.Response(200, json={"issues": [{"key": "X-1"}] if project_id in self.existing else []})
        if request.method == "POST" and path == "/rest/api/3/issue":
            self.created += 1
            return httpx.Response(201, json={"key": f"NEW-{self.created}"})
        if request.method == "POST" and path.endswith("/comment"):
            return httpx.Response(201, json={"id": "1"})
        raise AssertionError(f"Unexpected request: {request.method} {path}")


def run(argv, site, *, allowed=("20001", "20002"), blocked=("20003",)):
    lines = []
    made = []

    def factory():
        made.append(True)
        return jira_populate.JiraWriter(fake_jira.BASE_URL, fake_jira.EMAIL, fake_jira.API_TOKEN, lambda s: None,
                                        transport=httpx.MockTransport(site.handler))

    code = jira_populate.run(
        argv, base_url=fake_jira.BASE_URL, email=fake_jira.EMAIL, token=fake_jira.API_TOKEN,
        allowed=list(allowed), blocked=list(blocked), writer_factory=factory, write=lines.append,
    )
    return code, lines, made


def test_dry_run_sends_nothing():
    site = FakeSite()
    code, lines, made = run([], site)
    assert code == 0 and made == [] and site.calls == []
    assert lines[-1].startswith("Dry run: nothing was sent")
    assert any(line.startswith("DEV: would create 10 issues") for line in lines)


def test_apply_writes_issues_and_comments_with_the_demo_label():
    site = FakeSite()
    code, lines, _ = run(["--apply"], site)
    assert code == 0
    issues = [body for method, path, body in site.calls if path == "/rest/api/3/issue"]
    comments = [path for method, path, body in site.calls if path.endswith("/comment")]
    assert len(issues) == 20 and len(comments) == 22
    assert all(body["fields"]["labels"] == ["agentstack-demo"] for body in issues)
    assert {body["fields"]["project"]["id"] for body in issues} == {"20001", "20002"}
    assert lines[-2:] == ["DEV: 10 issues and 12 comments written.", "OPS: 10 issues and 10 comments written."]


def test_apply_never_writes_to_a_project_that_is_not_allowed():
    site = FakeSite()
    code, lines, _ = run(["--apply"], site, allowed=("20001", "20002"), blocked=("20002",))
    written = {body["fields"]["project"]["id"] for _, path, body in site.calls if path == "/rest/api/3/issue"}
    assert written == {"20001"}
    assert any(line.startswith("OPS: its id is not on ALLOWED_JIRA_PROJECTS") for line in lines)
    assert all("20003" not in json.dumps(body) and "HR" not in path for _, path, body in site.calls)


def test_a_second_run_writes_nothing():
    site = FakeSite(existing={"20001", "20002"})
    code, lines, _ = run(["--apply"], site)
    assert code == 0
    assert not [path for _, path, _ in site.calls if path == "/rest/api/3/issue"]
    assert all("already exist" in line for line in lines)


def test_settings_and_errors_never_show_secrets():
    code, lines, made = run(["--apply"], FakeSite(), blocked=("HR",))
    assert code == 2 and made == []
    failing = FakeSite()
    failing.handler = lambda request: httpx.Response(401, json={"errorMessages": ["EXAMPLE secret body"]})
    code, lines, _ = run(["--apply"], failing)
    assert code == 1
    text = "\n".join(lines)
    assert "http_401" in text and "EXAMPLE secret body" not in text
    assert fake_jira.API_TOKEN not in text and fake_jira.EMAIL not in text
    assert "secret" in repr(jira_populate.JiraWriter("https://x.example.com", "a", "b", lambda s: None))
