"""GitHub writes of S6-06: a new branch, one file change on it, and a pull request. Nothing else.

This is the only place that sends a write to GitHub, and it is called only by the `github_pr` executor
(app/actions/github_pr.py) after an approval. It never touches the default branch, never merges, never force-pushes,
never deletes and never patches: the only HTTP methods here are POST and PUT. A write is not repeated after a
connection error (it could be done twice); only a rate-limit refusal (nothing was done) waits and repeats.
The token is only in the header (see client.py); the body of an error answer is never read.
"""
import base64
import re
from typing import Protocol
from urllib.parse import quote

import httpx

from .client import (
    GitHubError, HttpxGitHubClient, _FULL_NAME, _SHA, _check, _wait_seconds,
)

BRANCH_PREFIX = "agent-stack/"
_WRITE_METHODS = frozenset({"POST", "PUT"})
_BRANCH_NAME = re.compile(r"agent-stack/[A-Za-z0-9][A-Za-z0-9_.-]{0,100}", re.ASCII)
_BASE_BRANCH = re.compile(r"[A-Za-z0-9_./-]{1,255}", re.ASCII)


class GitHubWriter(Protocol):
    def create_branch(self, full_name: str, branch: str, sha: str) -> None: ...

    def update_file(self, full_name: str, path: str, *, content: bytes, blob_sha: str, branch: str, message: str) -> str: ...

    def open_pull_request(self, full_name: str, *, title: str, head: str, base: str, body: str) -> dict: ...


def _own_branch(branch: object) -> str:
    """A branch this code may write: agent-stack/<name>, a plain name, no "..", no ".lock" ending, no trailing "/"."""
    if (
        not isinstance(branch, str) or not _BRANCH_NAME.fullmatch(branch) or ".." in branch
        or branch.endswith((".lock", "/", "."))
    ):
        raise GitHubError("invalid_argument")
    return branch


def _base_branch(base: object) -> str:
    if (
        not isinstance(base, str) or not _BASE_BRANCH.fullmatch(base) or ".." in base or base.startswith(("/", "-"))
        or base.endswith(("/", ".lock"))
    ):
        raise GitHubError("invalid_argument")
    return base


def _file_path(path: object) -> str:
    if (
        not isinstance(path, str) or not path or len(path) > 4096 or path.startswith("/") or path.endswith("/")
        or any(ord(c) < 32 or ord(c) == 127 for c in path)
        or any(part in ("", ".", "..") for part in path.split("/"))
    ):
        raise GitHubError("invalid_argument")
    return path


class HttpxGitHubWriter(HttpxGitHubClient):
    """The reads of HttpxGitHubClient plus the three writes of the approved pull request."""

    def __repr__(self) -> str:
        return "HttpxGitHubWriter(token=<secret>)"

    def _write(self, method: str, target: str, payload: dict) -> dict:
        """One POST or PUT with a JSON body; the parsed JSON object of the answer."""
        if method not in _WRITE_METHODS:
            raise GitHubError("invalid_argument")
        for attempt in range(1, self._max_attempts + 1):
            response = None
            try:
                response = self._http.send(self._http.build_request(method, target, json=payload), stream=True)
                status = response.status_code
                limited = status == 429 or (status == 403 and response.headers.get("X-RateLimit-Remaining", "").strip() == "0")
                if limited:
                    if attempt == self._max_attempts:
                        break
                    wait = _wait_seconds(response.headers)
                elif not 200 <= status < 300:
                    raise GitHubError(f"http_{status}")  # the body of an error answer is never read
                else:
                    response.read()
                    try:
                        body = response.json()
                    except ValueError:
                        raise GitHubError("invalid_response") from None
                    if not isinstance(body, dict):
                        raise GitHubError("invalid_response")
                    return body
            except httpx.HTTPError:
                raise GitHubError("connection_error") from None
            except httpx.InvalidURL:
                raise GitHubError("invalid_response") from None
            finally:
                if response is not None:
                    response.close()
            self._sleep(wait)
        raise GitHubError("rate_limited")

    def create_branch(self, full_name: str, branch: str, sha: str) -> None:
        """A new branch `agent-stack/...` at the commit `sha` (POST /git/refs). An existing branch is an error (422)."""
        _check(_FULL_NAME, full_name)
        _own_branch(branch)
        _check(_SHA, sha)
        self._write("POST", f"/repos/{full_name}/git/refs", {"ref": f"refs/heads/{branch}", "sha": sha})

    def update_file(
        self, full_name: str, path: str, *, content: bytes, blob_sha: str, branch: str, message: str,
    ) -> str:
        """One file changed on `branch` (PUT /contents/{path}); `blob_sha` is the blob that is replaced. -> commit sha."""
        _check(_FULL_NAME, full_name)
        _file_path(path)
        _own_branch(branch)
        _check(_SHA, blob_sha)
        if not isinstance(content, bytes) or not isinstance(message, str) or not message.strip():
            raise GitHubError("invalid_argument")
        body = self._write("PUT", f"/repos/{full_name}/contents/{quote(path, safe='/')}", {
            "message": message, "content": base64.b64encode(content).decode("ascii"), "sha": blob_sha,
            "branch": branch,
        })
        commit = body.get("commit")
        sha = commit.get("sha") if isinstance(commit, dict) else None
        if not isinstance(sha, str) or not _SHA.fullmatch(sha):
            raise GitHubError("invalid_response")
        return sha

    def open_pull_request(self, full_name: str, *, title: str, head: str, base: str, body: str) -> dict:
        """A pull request from `head` (agent-stack/...) to `base` (POST /pulls). -> {"number": int, "html_url": str}."""
        _check(_FULL_NAME, full_name)
        _own_branch(head)
        _base_branch(base)
        if head == base or not isinstance(title, str) or not title.strip() or not isinstance(body, str):
            raise GitHubError("invalid_argument")
        answer = self._write("POST", f"/repos/{full_name}/pulls", {"title": title, "head": head, "base": base, "body": body})
        number, url = answer.get("number"), answer.get("html_url")
        if (
            not isinstance(number, int) or isinstance(number, bool) or number <= 0
            or not isinstance(url, str) or not url.startswith("https://")
        ):
            raise GitHubError("invalid_response")
        return {"number": number, "html_url": url}
