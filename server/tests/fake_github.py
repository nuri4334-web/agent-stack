"""Fake GitHub for tests (S6-01): never goes to the real GitHub, records every request.

`FakeGitHub(...).transport()` answers the read calls of `app.github_connector.client` at the HTTP level
(`httpx.MockTransport`): the organization's repositories, one repository, a branch head, git trees, blobs,
collaborators (with `Link` paging), one person's permission and the last commit author of a path. Every request must
carry the fake token as a Bearer header, else the answer is 401. An unknown path answers 404.

The data is invented and harmless (three repositories, small files, five people with mixed permissions); it is not read
from demo-data or showcase files. Fake secrets contain EXAMPLE.

S6-06: the three write endpoints of the approved pull request (a branch, one file on it, a pull request) are answered
too; nothing is ever changed in FILES ("main" stays as it is). Every non-GET request is recorded in `writes`.

S6-03: the head sha and the trees are computed from FILES at request time, so a test may change FILES
(monkeypatch.setitem(fake_github.FILES, "payments", {...})) and the next sync sees new, changed and deleted files.
"""
import base64
import hashlib
import json
import re
from urllib.parse import parse_qs

import httpx

TOKEN = "github-token-EXAMPLE-0000"
ORG = "acme-test"
API_URL = "https://api.github.com"
FIRST_PR_NUMBER = 12  # S6-06: the first pull request the fake opens is #12

# (repo_id, name). Full name is "acme-test/<name>"; every repository is private and has the default branch "main".
REPOS = [("5001", "payments"), ("5002", "infra"), ("5003", "hr-tools")]

# repo name -> {path: text, or bytes for a binary file}
FILES: dict[str, dict[str, str | bytes]] = {
    "payments": {
        "README.md": "# Payments\nSmall demo service for refunds.\n",
        "src/payments/charge.py": "def charge(amount):\n    return amount\n",
        "src/refunds/service.py": "def refund(order):\n    return {\"order\": order, \"state\": \"refunded\"}\n",
        "tests/test_charge.py": "def test_charge():\n    assert True\n",
        "assets/logo.png": b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR",
    },
    "infra": {
        "README.md": "# Infra\nDeploy scripts of the demo shop.\n",
        "deploy/deploy.sh": "#!/bin/sh\necho deploying\n",
        "terraform/main.tf": "# no resources in the test data\n",
    },
    "hr-tools": {
        "README.md": "# HR tools\nPayroll helpers.\n",
        "src/payroll.py": "def monthly(salary):\n    return salary / 12\n",
    },
}

# (github_id, login)
USERS = [
    (7001, "ali-dev"), (7002, "ayse-dev"), (7003, "mert-ops"), (7004, "deniz-hr"), (7005, "outside-guest"),
]

# repo name -> {login: role_name}
COLLABORATORS: dict[str, dict[str, str]] = {
    "payments": {"ali-dev": "admin", "ayse-dev": "write", "mert-ops": "read", "outside-guest": "triage"},
    "infra": {"ali-dev": "read", "ayse-dev": "maintain", "mert-ops": "write"},
    "hr-tools": {"deniz-hr": "admin"},
}

# (repo name, path) -> GitHub id of the newest commit author (None: the commit has no linked GitHub account).
# A path that is not listed has no commit at all.
LAST_AUTHORS: dict[tuple[str, str], int | None] = {
    ("payments", "src/refunds/service.py"): 7002,
    ("payments", "src/payments/charge.py"): 7001,
    ("payments", "README.md"): None,
    ("infra", "deploy/deploy.sh"): 7003,
}

_LEGACY = {"read": "pull", "triage": "triage", "write": "push", "maintain": "maintain", "admin": "admin"}


def _sha(kind: str, data: bytes) -> str:
    return hashlib.sha1(kind.encode() + b" " + data).hexdigest()


def _bytes(content: str | bytes) -> bytes:
    return content.encode() if isinstance(content, str) else content


def blob_sha(repo: str, path: str) -> str:
    """The blob sha the fake reports for a file (a content hash, so a changed file gets a new sha)."""
    return _sha("blob", _bytes(FILES[repo][path]))


def head_sha(repo: str) -> str:
    """The head commit sha of "main". S6-03: it depends on the files (paths and contents), so a test that changes
    FILES (monkeypatch.setitem) gets a new head, like a real push."""
    listing = "\n".join(f"{path}\0{blob_sha(repo, path)}" for path in sorted(FILES[repo]))
    return _sha("commit", f"{repo}:head\n{listing}".encode())


def _user_by_login(login: str) -> tuple[int, str] | None:
    return next((u for u in USERS if u[1] == login), None)


def _tree_entries(repo: str, prefix: str, recursive: bool) -> list[dict]:
    """The tree entries below `prefix` ("" = root); paths are relative to the tree, like git's API."""
    entries: dict[str, dict] = {}
    for path in sorted(FILES[repo]):
        if not path.startswith(prefix):
            continue
        rest = path[len(prefix):]
        parts = rest.split("/")
        if recursive:
            for i in range(1, len(parts)):
                folder = "/".join(parts[:i])
                entries.setdefault(folder, {
                    "path": folder, "mode": "040000", "type": "tree", "sha": _tree_sha(repo, prefix + folder + "/"),
                })
            entries[rest] = {
                "path": rest, "mode": "100644", "type": "blob", "sha": blob_sha(repo, path),
                "size": len(_bytes(FILES[repo][path])),
            }
        elif len(parts) > 1:
            entries.setdefault(parts[0], {
                "path": parts[0], "mode": "040000", "type": "tree", "sha": _tree_sha(repo, prefix + parts[0] + "/"),
            })
        else:
            entries[rest] = {
                "path": rest, "mode": "100644", "type": "blob", "sha": blob_sha(repo, path),
                "size": len(_bytes(FILES[repo][path])),
            }
    return list(entries.values())


def _tree_sha(repo: str, prefix: str) -> str:
    return _sha("tree", f"{repo}:{prefix}".encode())


class FakeGitHub:
    """Answers the GitHub REST reads at the HTTP level. `page_size` forces small pages to test the paging."""

    def __init__(self, *, page_size: int | None = None):
        self.page_size = page_size
        self.requests: list[httpx.Request] = []
        # S6-06: the writes. `writes`: every non-GET request ({"method", "path", "json"}); `branches`: (repo, branch) ->
        # head sha of a branch made by a POST; `branch_files`: (repo, branch) -> {path: bytes written there};
        # `pulls`: the opened pull requests; `fail_writes`: "refs" / "contents" / "pulls" -> HTTP status to answer.
        self.writes: list[dict] = []
        self.branches: dict[tuple[str, str], str] = {}
        self.branch_files: dict[tuple[str, str], dict[str, bytes]] = {}
        self.pulls: list[dict] = []
        self.fail_writes: dict[str, int] = {}

    def _trees(self) -> dict[str, tuple[str, str]]:
        """tree or commit sha -> (repo, folder prefix), from the current FILES (S6-03: read at request time)."""
        trees: dict[str, tuple[str, str]] = {}
        for _, name in REPOS:
            trees[head_sha(name)] = (name, "")
            trees[_tree_sha(name, "")] = (name, "")
            for path in FILES[name]:
                parts = path.split("/")
                for i in range(1, len(parts)):
                    prefix = "/".join(parts[:i]) + "/"
                    trees[_tree_sha(name, prefix)] = (name, prefix)
        return trees

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    # -- helpers -------------------------------------------------------------------------------------------------
    @staticmethod
    def _json(body, status: int = 200, headers: dict | None = None) -> httpx.Response:
        return httpx.Response(status, json=body, headers=headers)

    @staticmethod
    def _not_found() -> httpx.Response:
        return httpx.Response(404, json={"message": "Not Found"})

    def _repo_json(self, repo_id: str, name: str) -> dict:
        return {
            "id": int(repo_id), "name": name, "full_name": f"{ORG}/{name}", "private": True,
            "default_branch": "main", "owner": {"login": ORG}, "archived": False,
        }

    def _paged(self, request: httpx.Request, rows: list[dict]) -> httpx.Response:
        query = parse_qs(request.url.query.decode())
        asked = int(query.get("per_page", ["30"])[0])
        size = min(asked, self.page_size) if self.page_size else asked
        page = int(query.get("page", ["1"])[0])
        chunk = rows[(page - 1) * size: page * size]
        headers = {}
        if page * size < len(rows):
            headers["Link"] = f'<{request.url.copy_set_param("page", str(page + 1))}>; rel="next"'
        return self._json(chunk, headers=headers)

    # -- the endpoints -------------------------------------------------------------------------------------------
    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.method != "GET":
            return self._write(request)
        if request.headers.get("Authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401, json={"message": "Bad credentials"})
        path = request.url.path
        query = parse_qs(request.url.query.decode())

        if path == f"/orgs/{ORG}/repos":
            return self._paged(request, [self._repo_json(i, n) for i, n in REPOS])
        found = re.fullmatch(r"/repositories/([0-9]+)", path)
        if found:
            name = next((n for i, n in REPOS if i == found.group(1)), None)
            return self._json(self._repo_json(found.group(1), name)) if name else self._not_found()

        found = re.fullmatch(rf"/repos/{ORG}/([^/]+)(/.*)?", path)
        if not found or found.group(1) not in FILES:
            return self._not_found()
        repo, rest = found.group(1), found.group(2) or ""
        return self._repo_endpoint(request, query, repo, rest)

    # -- S6-06: the writes ---------------------------------------------------------------------------------------
    def _write(self, request: httpx.Request) -> httpx.Response:
        try:
            body = json.loads(request.content) if request.content else None
        except ValueError:
            body = None
        self.writes.append({"method": request.method, "path": request.url.path, "json": body})
        found = re.fullmatch(rf"/repos/{ORG}/([^/]+)/(git/refs|contents/.+|pulls)", request.url.path)
        route = None
        if found and found.group(1) in FILES:
            kind = found.group(2)
            if request.method == "POST" and kind == "git/refs":
                route = "refs"
            elif request.method == "PUT" and kind.startswith("contents/"):
                route = "contents"
            elif request.method == "POST" and kind == "pulls":
                route = "pulls"
        if route is None:
            return httpx.Response(405, json={"message": "Method Not Allowed"})
        if request.headers.get("Authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401, json={"message": "Bad credentials"})
        if route in self.fail_writes:
            return httpx.Response(self.fail_writes[route], json={"message": "Forced failure"})
        repo = found.group(1)
        if not isinstance(body, dict):
            return httpx.Response(422, json={"message": "Validation Failed"})
        if route == "refs":
            return self._create_ref(repo, body)
        if route == "contents":
            return self._put_contents(repo, found.group(2)[len("contents/"):], body)
        return self._open_pull(repo, body)

    def _create_ref(self, repo: str, body: dict) -> httpx.Response:
        ref, sha = body.get("ref"), body.get("sha")
        if not isinstance(ref, str) or not ref.startswith("refs/heads/") or not isinstance(sha, str):
            return httpx.Response(422, json={"message": "Validation Failed"})
        branch = ref[len("refs/heads/"):]
        if branch == "main" or (repo, branch) in self.branches:
            return httpx.Response(422, json={"message": "Reference already exists"})
        self.branches[(repo, branch)] = sha
        return self._json({"ref": ref, "object": {"sha": sha}}, 201)

    def _put_contents(self, repo: str, path: str, body: dict) -> httpx.Response:
        branch, sha, content = body.get("branch"), body.get("sha"), body.get("content")
        if not isinstance(branch, str) or branch == "main" or (repo, branch) not in self.branches:
            return httpx.Response(422, json={"message": "Branch not found"})
        if path not in FILES[repo]:
            return self._not_found()
        current = self.branch_files.get((repo, branch), {}).get(path)
        current_sha = _sha("blob", current) if current is not None else blob_sha(repo, path)
        if sha != current_sha:
            return httpx.Response(409, json={"message": "Conflict"})
        try:
            data = base64.b64decode(content, validate=True)
        except (TypeError, ValueError):
            return httpx.Response(422, json={"message": "Validation Failed"})
        self.branch_files.setdefault((repo, branch), {})[path] = data
        commit = _sha("commit", f"{repo}:{branch}:{path}:{len(self.writes)}".encode())
        self.branches[(repo, branch)] = commit
        return self._json({"commit": {"sha": commit}, "content": {"path": path}})

    def _open_pull(self, repo: str, body: dict) -> httpx.Response:
        head, base = body.get("head"), body.get("base")
        if not isinstance(head, str) or (repo, head) not in self.branches or base != "main":
            return httpx.Response(422, json={"message": "Validation Failed"})
        number = FIRST_PR_NUMBER + len(self.pulls)
        url = f"https://github.com/{ORG}/{repo}/pull/{number}"
        self.pulls.append({
            "number": number, "repo": repo, "title": body.get("title"), "head": head, "base": base,
            "body": body.get("body"), "html_url": url,
        })
        return self._json({"number": number, "html_url": url}, 201)

    def _repo_endpoint(self, request: httpx.Request, query: dict, repo: str, rest: str) -> httpx.Response:
        if rest == "/branches/main":
            return self._json({"name": "main", "commit": {"sha": head_sha(repo)}})
        found = re.fullmatch(r"/git/trees/([0-9a-f]{40})", rest)
        if found:
            where = self._trees().get(found.group(1))
            if where is None or where[0] != repo:
                return self._not_found()
            recursive = query.get("recursive") == ["1"]
            return self._json({
                "sha": found.group(1), "tree": _tree_entries(repo, where[1], recursive), "truncated": False,
            })
        found = re.fullmatch(r"/git/blobs/([0-9a-f]{40})", rest)
        if found:
            for path, content in FILES[repo].items():
                if blob_sha(repo, path) == found.group(1):
                    raw = _bytes(content)
                    encoded = base64.b64encode(raw).decode()
                    lines = "\n".join(encoded[i:i + 60] for i in range(0, len(encoded), 60)) + "\n"
                    return self._json({"sha": found.group(1), "size": len(raw), "encoding": "base64", "content": lines})
            return self._not_found()
        if rest == "/collaborators":
            rows = []
            for login, role in COLLABORATORS[repo].items():
                user_id = _user_by_login(login)[0]
                rows.append({
                    "id": user_id, "login": login, "role_name": role,
                    "permissions": {
                        "pull": True, "triage": role != "read", "push": role in ("write", "maintain", "admin"),
                        "maintain": role in ("maintain", "admin"), "admin": role == "admin",
                    },
                })
            return self._paged(request, rows)
        found = re.fullmatch(r"/collaborators/([^/]+)/permission", rest)
        if found:
            role = COLLABORATORS[repo].get(found.group(1))
            user = _user_by_login(found.group(1))
            if role is None or user is None:
                return self._not_found()
            return self._json({
                "permission": _LEGACY[role], "role_name": role, "user": {"id": user[0], "login": user[1]},
            })
        if rest == "/commits":
            wanted = (query.get("path") or [""])[0]
            if (repo, wanted) not in LAST_AUTHORS:
                return self._json([])
            author_id = LAST_AUTHORS[(repo, wanted)]
            author = None if author_id is None else {"id": author_id, "login": dict(USERS)[author_id]}
            return self._json([{"sha": _sha("commit", wanted.encode()), "author": author}])
        return self._not_found()
