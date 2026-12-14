#!/usr/bin/env python3
"""S6-07 browser scenario: add a repository -> the map is ready -> a `repo:` question -> a code suggestion -> Cancel.

Runs against the Vite dev server. Every /api call is answered by a mock inside this script with invented data
(repo `payments`, file `src/refunds/service.py`); no server, no GitHub, no AI, no repository data files are read.

    python3 web/e2e/s6_07_github_flow.py --base-url http://localhost:5173

Exit code 0 when every step passed; 1 with one short message on the first failed step.
"""
import argparse
import json
import re
import sys

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

REPO_ID = "5001"
ACTION_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
USERS = {
    "admin": {"username": "admin", "name": "Admin", "role": "admin", "slack_linked": True, "jira_linked": True,
              "github_linked": True},
    "ali": {"username": "ali", "name": "Ali Kaya", "role": "user", "slack_linked": True, "jira_linked": True,
            "github_linked": True},
}
SUGGESTION = {
    "id": ACTION_ID, "kind": "github_pr", "origin": "assistant", "status": "pending",
    "created_at": "2026-12-14T10:00:00+00:00", "expires_at": "2099-01-01T00:00:00+00:00",
    "title": "Open this pull request?",
    "fields": [{"label": "Repository", "value": "acme/payments"}, {"label": "File", "value": "src/refunds/service.py"}],
    "diff": {"path": "src/refunds/service.py",
             "old": "if amount > limit:\n    return False",
             "new": "if amount > limit:\n    raise RefundLimitError(amount)"},
    "warnings": [], "can_approve": True,
}


class Failed(Exception):
    pass


class Backend:
    """The mocked /api: a tiny state machine (who is signed in, is the repo added, is the suggestion cancelled)."""

    def __init__(self):
        self.who = "admin"
        self.added = False
        self.cancelled = False
        self.asked = []
        self.cancel_calls = []

    def repos_body(self):
        repo = {"repo_id": REPO_ID, "full_name": "acme/payments", "status": "allowed" if self.added else "excluded",
                "map_status": "ready" if self.added else "none", "map_updated_at": None, "files": 3, "skipped": 0,
                "collaborators": 2}
        return {"configured": True, "repos": [repo], "blocked_count": 0, "last_sync": None}

    def handle(self, route):
        request = route.request
        path = re.sub(r"^https?://[^/]+", "", request.url).split("?")[0]
        method = request.method

        def send(status, body=None):
            if body is None:
                route.fulfill(status=status, body="")
            else:
                route.fulfill(status=status, content_type="application/json", body=json.dumps(body),
                              headers={"access-control-allow-origin": request.headers.get("origin", "*"),
                                       "access-control-allow-credentials": "true"})

        if method == "OPTIONS":
            return route.fulfill(status=204, headers={
                "access-control-allow-origin": request.headers.get("origin", "*"),
                "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type",
                "access-control-allow-methods": "GET,POST,PUT,OPTIONS"})
        if path == "/api/auth/me":
            return send(200, USERS[self.who])
        if path == "/api/channels":
            return send(200, {"channels": []})
        if path == "/api/jira/projects":
            return send(200, {"projects": []})
        if path == "/api/people/handles":
            return send(200, {"people": []})
        if path == "/api/github/repos":
            return send(200, {"repos": [{"name": "payments"}] if self.added else []})
        if path == "/api/github/repos/payments/folders":
            return send(200, {"folders": ["src/", "src/refunds/"]})
        if path == "/api/admin/repos" and method == "GET":
            return send(200, self.repos_body())
        if path == f"/api/admin/repos/{REPO_ID}/add":
            self.added = True
            return send(202, {"started": True})
        if path == f"/api/admin/repos/{REPO_ID}/map":
            return send(200, {"map_status": "ready", "map_updated_at": None, "updates": [], "lines": [
                {"path": "", "line": "Payments service: refunds and limits.", "edited": False,
                 "file_changed": False, "updated_at": "2026-12-14T09:00:00+00:00"},
                {"path": "src/refunds/service.py", "line": "Checks a refund against the daily limit.",
                 "edited": False, "file_changed": False, "updated_at": "2026-12-14T09:00:00+00:00"}]})
        if path == "/api/ask":
            self.asked.append(json.loads(request.post_data or "{}").get("question", ""))
            return send(200, {
                "request_id": "3f9c2a1b7d4e", "status": "ok",
                "answer": "The refund limit is checked in src/refunds/service.py before the refund is sent.",
                "sources": [{"id": f"github:{REPO_ID}:src/refunds/service.py:1-3", "source": "github",
                             "channel": "payments", "author": "", "time": "2026-12-14T09:00:00+00:00",
                             "text": "if amount > limit:\n    return False", "path": "src/refunds/service.py",
                             "start_line": 1, "end_line": 3}],
                "removed_messages": [], "security": {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False}})
        if path == "/api/assistant/feed":
            show = self.added and self.who == "ali" and bool(self.asked) and not self.cancelled
            return send(200, {"notifications": [], "suggestions": [SUGGESTION] if show else []})
        if path == f"/api/actions/{ACTION_ID}/cancel":
            self.cancel_calls.append(json.loads(request.post_data or "{}").get("reason"))
            self.cancelled = True
            return send(204)
        if path.startswith("/api/admin/"):
            return send(404, {})  # parts this scenario does not need: the screens show "not connected yet"
        return send(404, {"error": {"code": "NOT_FOUND", "message": "mock: not used by this scenario"}})


def step(name, func):
    try:
        func()
    except (PlaywrightError, AssertionError, Failed) as error:
        first = str(error).strip().splitlines()[0] if str(error).strip() else type(error).__name__
        raise Failed(f"Step failed: {name} ({first[:120]})") from None
    print(f"ok   {name}")


def run(base_url):
    backend = Backend()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_context(viewport={"width": 1280, "height": 900}).new_page()
        page.set_default_timeout(8000)
        page.route(re.compile(r".*/api/.*"), backend.handle)

        def admin_adds_repo():
            page.goto(f"{base_url}/security/repositories")
            page.get_by_text("acme/payments").first.wait_for()
            page.get_by_role("button", name="Add", exact=True).click()
            page.get_by_test_id("repo-notice").wait_for()
            assert backend.added, "the add call was not sent"

        def map_is_ready():
            page.get_by_test_id("repo-open-map").click()
            page.get_by_test_id("map-line").first.wait_for()
            assert page.get_by_test_id("map-error-warning").count() == 0, "no warning expected for a ready map"
            assert "Checks a refund against the daily limit." in page.content()

        def user_asks_repo_question():
            backend.who = "ali"
            page.goto(f"{base_url}/")
            box = page.locator('input[aria-label="Your question"]')
            box.wait_for()
            box.fill("repo:payments where is the refund limit checked?")
            page.get_by_role("button", name="Send").click()
            page.get_by_text("The refund limit is checked in src/refunds/service.py").first.wait_for()
            assert backend.asked == ["repo:payments where is the refund limit checked?"], backend.asked

        def robot_shows_suggestion():
            # The robot reads its feed every minute and when the tab becomes visible again: do that now.
            page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            page.get_by_test_id("assistant-badge").wait_for()
            page.get_by_test_id("assistant-robot").click()
            page.get_by_test_id("action-diff").wait_for()
            assert "RefundLimitError" in page.get_by_test_id("action-diff-new").inner_text()

        def cancel_removes_it():
            page.get_by_role("button", name="Cancel", exact=True).click()
            page.get_by_text("Cancelled.").wait_for()
            assert backend.cancel_calls == ["cancel"], backend.cancel_calls
            page.keyboard.press("Escape")
            page.get_by_test_id("assistant-robot").click()
            page.get_by_test_id("assistant-empty").wait_for()
            assert page.get_by_test_id("action-diff").count() == 0, "the suggestion is still there"

        try:
            step("admin adds a repository", admin_adds_repo)
            step("the repo map is ready", map_is_ready)
            step("user asks a repo: question", user_asks_repo_question)
            step("the robot shows a code suggestion", robot_shows_suggestion)
            step("Cancel removes the suggestion", cancel_removes_it)
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base-url", default="http://localhost:5173")
    args = parser.parse_args()
    try:
        run(args.base_url.rstrip("/"))
    except Failed as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception as error:  # the page did not open at all, a browser problem, ...
        print(f"Step failed: could not run the browser scenario ({type(error).__name__})", file=sys.stderr)
        return 1
    print("All steps passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
