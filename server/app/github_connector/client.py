"""GitHub REST client (S6-01): read-only calls, Link paging and rate-limit waiting.

The token lives only in the `Authorization` header; it never goes into a URL, a query, a log, the screen or an error
message. The body of an error answer is never read (it may echo request details): only the status code goes into
GitHubError. This file reads from GitHub only; the one HTTP method used here is GET. The writes of S6-06 (a branch, a
file change, a pull request) are written in their own module by that card. Tests never go to the real GitHub: they pass
the transport of tests/fake_github.FakeGitHub.
"""
import base64
import binascii
import math
import re
import time
from collections.abc import Callable
from typing import Protocol
from urllib.parse import urlsplit

import httpx

from ..slack_connector.transform import sanitize_error_code

API_URL = "https://api.github.com"
TIMEOUT_SECONDS = 30.0
MAX_ATTEMPTS = 3
PAGE_SIZE = 100

# Against an endless loop: at most this many requests are made for one list.
MAX_PAGES = 1000

# Rate limit (429, or 403 with no calls left): wait when no valid hint is sent, and the upper limit of one wait.
DEFAULT_WAIT_SECONDS = 5.0
MAX_WAIT_SECONDS = 60.0

PERMISSIONS = ("read", "triage", "write", "maintain", "admin")
_LEGACY_PERMISSIONS = {"pull": "read", "read": "read", "push": "write", "write": "write", "admin": "admin", "triage": "triage", "maintain": "maintain"}

_FULL_NAME = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.ASCII)
_ORG = re.compile(r"[A-Za-z0-9_.-]{1,100}", re.ASCII)
_LOGIN = re.compile(r"[A-Za-z0-9_.-]{1,100}", re.ASCII)
_REPO_ID = re.compile(r"[0-9]{1,18}", re.ASCII)
_SHA = re.compile(r"[0-9a-f]{40}", re.ASCII)
_BRANCH = re.compile(r"[A-Za-z0-9_./-]{1,255}", re.ASCII)
_EPOCH = re.compile(r"[0-9]{1,15}", re.ASCII)


class GitHubError(Exception):
    """A GitHub call failed. Carries only a sanitized code (e.g. "http_404", "rate_limited"), never a body or a value."""

    def __init__(self, code: object):
        self.code = sanitize_error_code(code)
        super().__init__(self.code)

    def __str__(self) -> str:
        return self.code


class GitHubClient(Protocol):
    def org_repos(self, org: str) -> list[dict]: ...

    def repo(self, repo_id: str) -> dict: ...

    def branch_head(self, full_name: str, branch: str) -> str: ...

    def tree(self, full_name: str, sha: str, recursive: bool = True) -> list[dict]: ...

    def blob(self, full_name: str, sha: str) -> bytes: ...

    def collaborators(self, full_name: str) -> list[dict]: ...

    def collaborator_permission(self, full_name: str, login: str) -> str: ...

    def path_last_commit_author(self, full_name: str, path: str) -> str | None: ...


def _check(pattern: re.Pattern[str], value: object) -> str:
    """The value when it is a text that matches the pattern completely; otherwise GitHubError, before any request.

    A part made only of dots ("." or "..") never passes: it would change the address that is called.
    """
    if not isinstance(value, str) or not pattern.fullmatch(value) or any(set(p) == {"."} for p in value.split("/")):
        raise GitHubError("invalid_argument")
    return value


def _is_id(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def permission_of(item: dict) -> str:
    """One of PERMISSIONS, or "none". `role_name` decides when it is present; else the older fields are mapped."""
    role = item.get("role_name")
    if role is not None:
        return role if isinstance(role, str) and role in PERMISSIONS else "none"
    legacy = item.get("permission")
    if isinstance(legacy, str):
        return _LEGACY_PERMISSIONS.get(legacy, "none")
    flags = item.get("permissions")
    if isinstance(flags, dict):
        for flag, name in (("admin", "admin"), ("maintain", "maintain"), ("push", "write"), ("triage", "triage"),
                           ("pull", "read")):
            if flags.get(flag) is True:
                return name
    return "none"


def _wait_seconds(headers: httpx.Headers) -> float:
    """Seconds to wait: Retry-After if a valid number, else X-RateLimit-Reset minus now, else the default; clamped."""
    seconds: float | None = None
    retry_after = headers.get("Retry-After")
    if retry_after is not None:
        try:
            value = float(retry_after.strip())
        except ValueError:
            value = math.nan
        if math.isfinite(value) and value >= 0:
            seconds = value
    if seconds is None:
        reset = (headers.get("X-RateLimit-Reset") or "").strip()
        if _EPOCH.fullmatch(reset):
            seconds = int(reset) - time.time()
    if seconds is None:
        seconds = DEFAULT_WAIT_SECONDS
    return float(min(max(seconds, 0.0), MAX_WAIT_SECONDS))


class HttpxGitHubClient:
    """Real GitHub client with httpx (Bearer token). Reads only. On a rate limit it waits and repeats."""

    def __init__(
        self,
        token: str,
        sleep: Callable[[float], None],
        *,
        max_attempts: int = MAX_ATTEMPTS,
        page_size: int = PAGE_SIZE,
        max_pages: int = MAX_PAGES,
        transport: httpx.BaseTransport | None = None,
        base_url: str = API_URL,
    ):
        self._sleep = sleep
        self._max_attempts = max_attempts
        self._page_size = page_size
        self._max_pages = max_pages
        self._base_url = base_url.rstrip("/")
        parts = urlsplit(self._base_url)
        self._origin = (parts.scheme, parts.netloc)
        self._http = httpx.Client(
            base_url=self._base_url,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            timeout=TIMEOUT_SECONDS,
            transport=transport,
        )

    def __repr__(self) -> str:
        return "HttpxGitHubClient(token=<secret>)"

    # -- one request -------------------------------------------------------------------------------------------
    def _get(self, target: str, *, params: dict | None = None, none_on_404: bool = False):
        """GET one URL or path. Returns (parsed JSON, next page URL or None); (None, None) for an accepted 404."""
        for attempt in range(1, self._max_attempts + 1):
            response = None
            try:
                response = self._http.send(self._http.build_request("GET", target, params=params), stream=True)
                status = response.status_code
                if status == 404 and none_on_404:
                    return None, None
                limited = status == 429 or (status == 403 and response.headers.get("X-RateLimit-Remaining", "").strip() == "0")
                if limited:
                    if attempt == self._max_attempts:
                        break
                    wait = _wait_seconds(response.headers)
                elif not 200 <= status < 300:
                    # The body of an error answer is never read.
                    raise GitHubError(f"http_{status}")
                else:
                    response.read()
                    next_url = response.links.get("next", {}).get("url")
                    try:
                        return response.json(), next_url
                    except ValueError:
                        raise GitHubError("invalid_response") from None
            except httpx.HTTPError:
                # The original exception is not chained: it may contain request details.
                raise GitHubError("connection_error") from None
            except httpx.InvalidURL:
                raise GitHubError("invalid_response") from None
            finally:
                if response is not None:
                    response.close()
            self._sleep(wait)
        raise GitHubError("rate_limited")

    def _next_page_url(self, url: str) -> str:
        """The next page URL of a Link header, only when it stays on the same server (the token goes only there)."""
        try:
            parts = urlsplit(url)
        except ValueError:
            raise GitHubError("invalid_response") from None
        if (parts.scheme, parts.netloc) != self._origin:
            raise GitHubError("invalid_response")
        return url

    def _list(self, path: str, params: dict | None = None) -> list:
        """Every item of a paged list (the Link header rel="next" is followed), at most max_pages requests."""
        items: list = []
        target = path
        query = {"per_page": self._page_size} | (params or {})
        for _ in range(self._max_pages):
            body, next_url = self._get(target, params=query)
            if not isinstance(body, list):
                raise GitHubError("invalid_response")
            items.extend(body)
            if not next_url:
                return items
            target = self._next_page_url(next_url)
            query = None
        raise GitHubError("page_limit")

    # -- reads -------------------------------------------------------------------------------------------------
    def org_repos(self, org: str) -> list[dict]:
        """Every repository of the organization the token can see, all pages."""
        _check(_ORG, org)
        repos = self._list(f"/orgs/{org}/repos", {"type": "all"})
        if not all(isinstance(r, dict) for r in repos):
            raise GitHubError("invalid_response")
        return repos

    def repo(self, repo_id: str) -> dict:
        """One repository by its numeric id."""
        _check(_REPO_ID, repo_id)
        body, _ = self._get(f"/repositories/{repo_id}")
        if not isinstance(body, dict):
            raise GitHubError("invalid_response")
        return body

    def branch_head(self, full_name: str, branch: str) -> str:
        """The commit sha at the head of a branch."""
        _check(_FULL_NAME, full_name)
        if ".." in _check(_BRANCH, branch) or branch.startswith("/") or branch.endswith("/"):
            raise GitHubError("invalid_argument")
        body, _ = self._get(f"/repos/{full_name}/branches/{branch}")
        commit = body.get("commit") if isinstance(body, dict) else None
        sha = commit.get("sha") if isinstance(commit, dict) else None
        if not isinstance(sha, str) or not _SHA.fullmatch(sha):
            raise GitHubError("invalid_response")
        return sha

    def tree(self, full_name: str, sha: str, recursive: bool = True) -> list[dict]:
        """The entries of a git tree. An answer GitHub had to cut (truncated) is an error, never half a tree."""
        _check(_FULL_NAME, full_name)
        _check(_SHA, sha)
        body, _ = self._get(f"/repos/{full_name}/git/trees/{sha}", params={"recursive": "1"} if recursive else None)
        entries = body.get("tree") if isinstance(body, dict) else None
        if not isinstance(entries, list) or not all(isinstance(e, dict) for e in entries):
            raise GitHubError("invalid_response")
        if body.get("truncated") is True:
            raise GitHubError("tree_truncated")
        return entries

    def blob(self, full_name: str, sha: str) -> bytes:
        """The content of one blob, decoded from base64."""
        _check(_FULL_NAME, full_name)
        _check(_SHA, sha)
        body, _ = self._get(f"/repos/{full_name}/git/blobs/{sha}")
        content = body.get("content") if isinstance(body, dict) else None
        if not isinstance(content, str) or body.get("encoding") != "base64":
            raise GitHubError("invalid_response")
        try:
            return base64.b64decode(content, validate=False)
        except (binascii.Error, ValueError):
            raise GitHubError("invalid_response") from None

    def collaborators(self, full_name: str) -> list[dict]:
        """People with access to a repository (affiliation all): [{id (digits text), login, permission}], all pages.

        An entry without a numeric id, a login or a known permission is left out (less access, never more).
        """
        _check(_FULL_NAME, full_name)
        result: list[dict] = []
        for item in self._list(f"/repos/{full_name}/collaborators", {"affiliation": "all"}):
            if not isinstance(item, dict):
                raise GitHubError("invalid_response")
            permission = permission_of(item)
            if _is_id(item.get("id")) and isinstance(item.get("login"), str) and permission != "none":
                result.append({"id": str(item["id"]), "login": item["login"], "permission": permission})
        return result

    def collaborator_permission(self, full_name: str, login: str) -> str:
        """One person's permission on a repository: one of PERMISSIONS, or "none" (not a collaborator, or unknown)."""
        _check(_FULL_NAME, full_name)
        _check(_LOGIN, login)
        body, _ = self._get(f"/repos/{full_name}/collaborators/{login}/permission", none_on_404=True)
        if body is None:
            return "none"
        if not isinstance(body, dict):
            raise GitHubError("invalid_response")
        return permission_of(body)

    def path_last_commit_author(self, full_name: str, path: str) -> str | None:
        """The GitHub id (digits text) of the author of the newest commit that touched `path`, or None."""
        _check(_FULL_NAME, full_name)
        if (
            not isinstance(path, str) or not path or len(path) > 4096
            or any(ord(c) < 32 or ord(c) == 127 for c in path)
        ):
            raise GitHubError("invalid_argument")
        body, _ = self._get(f"/repos/{full_name}/commits", params={"path": path, "per_page": 1})
        if not isinstance(body, list):
            raise GitHubError("invalid_response")
        if not body:
            return None
        first = body[0]
        if not isinstance(first, dict):
            raise GitHubError("invalid_response")
        author = first.get("author")
        if isinstance(author, dict) and _is_id(author.get("id")):
            return str(author["id"])
        return None

    def close(self) -> None:
        self._http.close()
