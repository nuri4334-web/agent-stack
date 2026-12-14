"""Jira Cloud client (S5-08): REST v3 calls, 429 wait and paging.

The e-mail and the API token live only in the Basic auth header; they never go into a URL, a log, the screen or an
error message. The body of an error answer is never read (it may echo request details): only the status code goes
into JiraError. The only writes are `create_issue` (S6-16), `transition_issue` and `add_comment` (S6-10), called only by
approved actions: there is no delete and no edit of a summary, a description or an assignee. Tests never go to a real
Jira: they pass the transport of tests/fake_jira.FakeJira.
"""
import re
from collections.abc import Callable, Iterable
from typing import Protocol

import httpx

from ..slack_connector.transform import sanitize_error_code

TIMEOUT_SECONDS = 30.0
PAGE_SIZE = 100

# 429 (too many requests): wait when Retry-After is missing or invalid, and the upper limit of one wait.
DEFAULT_WAIT_SECONDS = 5.0
MAX_WAIT_SECONDS = 60.0
MAX_ATTEMPTS = 3

# Against an endless loop: at most this many pages are read in one list.
MAX_PAGES = 1000

# S6-14: "security" (an issue with a security level is never stored). A comment's "visibility" comes with every
# comment answer by default (GET .../comment has no field list), so the comment request needs no change.
ISSUE_FIELDS = ["summary", "description", "reporter", "creator", "created", "project", "assignee", "security", "status"]
_ISSUE_REF = re.compile(r"[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}")
_PROJECT_ID = re.compile(r"[0-9]{1,18}")
_TRANSITION_ID = re.compile(r"[0-9]{1,10}")


class JiraError(Exception):
    """A Jira call failed. Carries only a sanitized code (e.g. "http_401", "rate_limited"), never a body or a value."""

    def __init__(self, code: object):
        self.code = sanitize_error_code(code)
        super().__init__(self.code)

    def __str__(self) -> str:
        return self.code


class JiraClient(Protocol):
    def list_projects(self) -> list[dict]: ...

    def list_users(self) -> list[dict]: ...

    def browsable_project_ids(self, account_id: str, project_ids: Iterable[str]) -> set[str]: ...

    def search_issues(self, project_id: str, days: int) -> list[dict]: ...

    def issue_comments(self, issue_key: str) -> list[dict]: ...

    def issue_types(self, project_id: str) -> list[dict]: ...

    def create_issue(self, fields: dict) -> dict: ...

    def issue_transitions(self, issue_key: str) -> list[dict]: ...

    def transition_issue(self, issue_key: str, transition_id: str) -> None: ...

    def add_comment(self, issue_key: str, body: dict) -> dict: ...


def _wait_seconds(retry_after: str | None) -> float:
    try:
        seconds = int(retry_after)
    except (TypeError, ValueError):
        return DEFAULT_WAIT_SECONDS
    if seconds < 0:
        return DEFAULT_WAIT_SECONDS
    return float(min(seconds, MAX_WAIT_SECONDS))


class HttpxJiraClient:
    """Real Jira client with httpx (Basic auth). On 429 it waits for Retry-After and repeats, at most 3 attempts."""

    def __init__(
        self,
        base_url: str,
        email: str,
        token: str,
        sleep: Callable[[float], None],
        *,
        max_attempts: int = MAX_ATTEMPTS,
        page_size: int = PAGE_SIZE,
        transport: httpx.BaseTransport | None = None,
    ):
        self._sleep = sleep
        self._max_attempts = max_attempts
        self._page_size = page_size
        self._http = httpx.Client(
            base_url=base_url,
            auth=(email, token),
            headers={"Accept": "application/json"},
            timeout=TIMEOUT_SECONDS,
            transport=transport,
        )

    def __repr__(self) -> str:
        return "HttpxJiraClient(email=<secret>, token=<secret>)"

    # -- one request -------------------------------------------------------------------------------------------
    def _request(
        self, method: str, path: str, *, params: dict | None = None, body: dict | None = None,
        expected: tuple[int, ...] = (200,),
    ):
        for attempt in range(1, self._max_attempts + 1):
            try:
                response = self._http.request(method, path, params=params, json=body)
            except httpx.HTTPError:
                # The original exception is not chained: it may contain request details.
                raise JiraError("connection_error") from None
            if response.status_code == 429:
                if attempt == self._max_attempts:
                    break
                self._sleep(_wait_seconds(response.headers.get("Retry-After")))
                continue
            if response.status_code not in expected:
                raise JiraError(f"http_{response.status_code}")
            if response.status_code == 204:  # no content: nothing to parse
                return None
            try:
                return response.json()
            except ValueError:
                raise JiraError("invalid_response") from None
        raise JiraError("rate_limited")

    # -- lists -------------------------------------------------------------------------------------------------
    def list_projects(self) -> list[dict]:
        """Every project the read account can see (id, key, name), all pages."""
        projects: list[dict] = []
        start = 0
        for _ in range(MAX_PAGES):
            body = self._request(
                "GET", "/rest/api/3/project/search", params={"startAt": start, "maxResults": self._page_size},
            )
            page = body.get("values") if isinstance(body, dict) else None
            if not isinstance(page, list):
                raise JiraError("invalid_response")
            projects.extend(page)
            if body.get("isLast") is True or not page:
                return projects
            start += len(page)
        raise JiraError("page_limit")

    def list_users(self) -> list[dict]:
        """Active people (accountType "atlassian"); app and customer accounts are left out. All pages."""
        users: list[dict] = []
        start = 0
        for _ in range(MAX_PAGES):
            page = self._request(
                "GET", "/rest/api/3/users/search", params={"startAt": start, "maxResults": self._page_size},
            )
            if not isinstance(page, list):
                raise JiraError("invalid_response")
            if not page:
                return [
                    u for u in users
                    if isinstance(u, dict) and u.get("accountType") == "atlassian" and u.get("active") is True
                ]
            users.extend(page)
            start += len(page)
        raise JiraError("page_limit")

    def browsable_project_ids(self, account_id: str, project_ids: Iterable[str]) -> set[str]:
        """Which of `project_ids` the account may browse (BROWSE_PROJECTS). Only the given ids are ever sent."""
        ids = sorted({str(p) for p in project_ids})
        if not ids:
            return set()
        if not all(_PROJECT_ID.fullmatch(i) for i in ids):
            raise JiraError("invalid_project_id")
        body = self._request("POST", "/rest/api/3/permissions/check", body={
            "accountId": account_id,
            "projectPermissions": [{"permissions": ["BROWSE_PROJECTS"], "projects": [int(i) for i in ids]}],
        })
        entries = body.get("projectPermissions") if isinstance(body, dict) else None
        if not isinstance(entries, list):
            raise JiraError("invalid_response")
        allowed: set[str] = set()
        for entry in entries:
            if isinstance(entry, dict) and entry.get("permission") == "BROWSE_PROJECTS":
                projects = entry.get("projects")
                if not isinstance(projects, list):
                    raise JiraError("invalid_response")
                allowed.update(str(p) for p in projects)
        return allowed & set(ids)  # an answer about a project we did not ask about is ignored

    def search_issues(self, project_id: str, days: int) -> list[dict]:
        """Issues of one project updated in the last `days` days (fields: summary, description, author, created)."""
        if not _PROJECT_ID.fullmatch(str(project_id)):
            raise JiraError("invalid_project_id")
        jql = f"project = {project_id} AND updated >= -{int(days)}d ORDER BY updated DESC"
        issues: list[dict] = []
        token: str | None = None
        for _ in range(MAX_PAGES):
            request = {"jql": jql, "fields": ISSUE_FIELDS, "maxResults": self._page_size}
            if token:
                request["nextPageToken"] = token
            body = self._request("POST", "/rest/api/3/search/jql", body=request)
            page = body.get("issues") if isinstance(body, dict) else None
            if not isinstance(page, list):
                raise JiraError("invalid_response")
            issues.extend(page)
            token = body.get("nextPageToken")
            if not token or not isinstance(token, str) or body.get("isLast") is True:
                return issues
        raise JiraError("page_limit")

    def issue_comments(self, issue_key: str) -> list[dict]:
        """Every comment of one issue, all pages."""
        if not _ISSUE_REF.fullmatch(str(issue_key)):
            raise JiraError("invalid_issue_key")
        comments: list[dict] = []
        start = 0
        for _ in range(MAX_PAGES):
            body = self._request(
                "GET", f"/rest/api/3/issue/{issue_key}/comment",
                params={"startAt": start, "maxResults": self._page_size},
            )
            page = body.get("comments") if isinstance(body, dict) else None
            if not isinstance(page, list):
                raise JiraError("invalid_response")
            comments.extend(page)
            total = body.get("total")
            start += len(page)
            if not page or (isinstance(total, int) and start >= total):
                return comments
        raise JiraError("page_limit")

    # -- S6-16: the issue types of a project and the only write ---------------------------------------------------
    def issue_types(self, project_id: str) -> list[dict]:
        """The issue types of one project ({id, name, ...}), for looking up JIRA_TASK_ISSUE_TYPE by name."""
        if not _PROJECT_ID.fullmatch(str(project_id)):
            raise JiraError("invalid_project_id")
        body = self._request("GET", "/rest/api/3/issuetype/project", params={"projectId": str(project_id)})
        if not isinstance(body, list):
            raise JiraError("invalid_response")
        return [t for t in body if isinstance(t, dict)]

    def create_issue(self, fields: dict) -> dict:
        """POST /rest/api/3/issue with these fields -> {id, key, self}. The only write to Jira (S6-16).

        Called only by the jira_task executor of an approved action. A 429 is repeated (Jira did not take it);
        anything else but 201 is a JiraError with the status code only.
        """
        body = self._request("POST", "/rest/api/3/issue", body={"fields": fields}, expected=(201,))
        if not isinstance(body, dict) or not isinstance(body.get("key"), str):
            raise JiraError("invalid_response")
        return body

    # -- S6-10: status change and comment (the other two writes) -------------------------------------------------
    def issue_transitions(self, issue_key: str) -> list[dict]:
        """The transitions the account may do on this issue now ({id, name, to: {name}, ...})."""
        if not _ISSUE_REF.fullmatch(str(issue_key)):
            raise JiraError("invalid_issue_key")
        body = self._request("GET", f"/rest/api/3/issue/{issue_key}/transitions")
        transitions = body.get("transitions") if isinstance(body, dict) else None
        if not isinstance(transitions, list):
            raise JiraError("invalid_response")
        return [t for t in transitions if isinstance(t, dict)]

    def transition_issue(self, issue_key: str, transition_id: str) -> None:
        """POST .../transitions with {"transition": {"id": ...}}; Jira answers 204. Only an approved action calls it."""
        if not _ISSUE_REF.fullmatch(str(issue_key)):
            raise JiraError("invalid_issue_key")
        if not _TRANSITION_ID.fullmatch(str(transition_id)):
            raise JiraError("invalid_transition_id")
        path = f"/rest/api/3/issue/{issue_key}/transitions"
        self._request("POST", path, body={"transition": {"id": str(transition_id)}}, expected=(204,))

    def add_comment(self, issue_key: str, body: dict) -> dict:
        """POST .../comment with {"body": <ADF document>} (no visibility, no other key); Jira answers 201."""
        if not _ISSUE_REF.fullmatch(str(issue_key)):
            raise JiraError("invalid_issue_key")
        path = f"/rest/api/3/issue/{issue_key}/comment"
        created = self._request("POST", path, body={"body": body}, expected=(201,))
        if not isinstance(created, dict):
            raise JiraError("invalid_response")
        return created

    def close(self) -> None:
        self._http.close()
