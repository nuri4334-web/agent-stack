"""Writes the Jira demo data (demo-data/jira-seed.json) to the team's Jira site ONCE (S5-08). Developer tool only.

Run (inside server/):
  .venv/Scripts/python -m tools.jira_populate            # dry run: shows what it would write, sends nothing
  .venv/Scripts/python -m tools.jira_populate --apply    # writes

- It uses the read account of .env (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN); that account needs "Create issues"
  and "Add comments" in the demo projects for this one run. Jira writes every issue and comment under that account:
  the seed authors (Ali, Ayşe, ...) are not kept.
- Projects are found by key (DEV, OPS). A project is written ONLY if its real id is on ALLOWED_JIRA_PROJECTS and not
  on BLOCKED_JIRA_PROJECTS: HR (blocked) is never touched.
- Every issue gets the label "agentstack-demo". A project that already has such an issue is skipped, so a second run
  writes nothing.
- The e-mail, the token and error bodies are never printed; only status codes.
The application itself never writes to Jira; this tool is the only writer and is not imported by the server.
"""
import argparse
import sys
import time
from collections.abc import Callable, Iterable
from pathlib import Path

import httpx

from app import settings
from app.jira_connector.rules import ALLOWED, blocked_list_error, project_status
from app.jira_connector.seed import SEED_PATH, SeedError, read_seed

LABEL = "agentstack-demo"
MAX_ATTEMPTS = 3


class PopulateError(Exception):
    """A Jira call of the tool failed; carries only a short code (never a body)."""


def adf(text: str) -> dict:
    """A plain text as an Atlassian Document Format body: one paragraph per line."""
    paragraphs = []
    for line in text.split("\n"):
        paragraphs.append({"type": "paragraph", "content": [{"type": "text", "text": line}]} if line
                          else {"type": "paragraph", "content": []})
    return {"type": "doc", "version": 1, "content": paragraphs}


class JiraWriter:
    """The few write calls of this tool (Basic auth, 429 wait). Not used by the application."""

    def __init__(self, base_url: str, email: str, token: str, sleep: Callable[[float], None],
                 transport: httpx.BaseTransport | None = None):
        self._sleep = sleep
        self._http = httpx.Client(base_url=base_url, auth=(email, token), timeout=30.0, transport=transport,
                                  headers={"Accept": "application/json"})

    def __repr__(self) -> str:
        return "JiraWriter(email=<secret>, token=<secret>)"

    def _call(self, method: str, path: str, body: dict | None = None, ok: Iterable[int] = (200,)) -> dict:
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                response = self._http.request(method, path, json=body)
            except httpx.HTTPError:
                raise PopulateError("connection_error") from None
            if response.status_code == 429 and attempt < MAX_ATTEMPTS:
                try:
                    wait = min(max(int(response.headers.get("Retry-After", "5")), 0), 60)
                except ValueError:
                    wait = 5
                self._sleep(float(wait))
                continue
            if response.status_code not in ok:
                raise PopulateError(f"http_{response.status_code}")
            try:
                return response.json()
            except ValueError:
                raise PopulateError("invalid_response") from None
        raise PopulateError("rate_limited")

    def project_id(self, key: str) -> str | None:
        try:
            body = self._call("GET", f"/rest/api/3/project/{key}")
        except PopulateError as error:
            if str(error) == "http_404":
                return None
            raise
        project_id = str(body.get("id", "")) if isinstance(body, dict) else ""
        return project_id if project_id.isdigit() else None

    def has_demo_issues(self, project_id: str) -> bool:
        body = self._call("POST", "/rest/api/3/search/jql", {
            "jql": f"project = {project_id} AND labels = {LABEL}", "fields": ["summary"], "maxResults": 1,
        })
        return bool(body.get("issues")) if isinstance(body, dict) else False

    def create_issue(self, project_id: str, summary: str, description: str) -> str:
        fields = {"project": {"id": project_id}, "summary": summary, "issuetype": {"name": "Task"},
                  "labels": [LABEL]}
        if description:
            fields["description"] = adf(description)
        body = self._call("POST", "/rest/api/3/issue", {"fields": fields}, ok=(200, 201))
        key = body.get("key") if isinstance(body, dict) else None
        if not isinstance(key, str):
            raise PopulateError("invalid_response")
        return key

    def add_comment(self, issue_key: str, text: str) -> None:
        self._call("POST", f"/rest/api/3/issue/{issue_key}/comment", {"body": adf(text)}, ok=(200, 201))

    def close(self) -> None:
        self._http.close()


def plan(data: dict) -> list[tuple[dict, list[dict], dict[str, list[dict]]]]:
    """(project, issues in order, comments per seed issue key) for every project of the seed."""
    result = []
    for project in data["jira_projects"]:
        items = [i for i in data["jira_items"] if i["project_id"] == project["jira_id"]]
        issues = sorted((i for i in items if i["kind"] == "issue"), key=lambda i: i["sent_at"])
        comments: dict[str, list[dict]] = {}
        for c in sorted((i for i in items if i["kind"] == "comment"), key=lambda i: i["sent_at"]):
            comments.setdefault(c["item_key"].split("#c")[0], []).append(c)
        result.append((project, issues, comments))
    return result


def run(
    argv: list[str], *, base_url: str, email: str, token: str, allowed: Iterable[str], blocked: Iterable[str],
    writer_factory: Callable[[], JiraWriter], write: Callable[[str], None],
) -> int:
    """Exit: 0 ok (or dry run), 1 a Jira call failed, 2 wrong usage or settings."""
    parser = argparse.ArgumentParser(prog="python -m tools.jira_populate",
                                     description="Writes the Jira demo data to the Jira site once.")
    parser.add_argument("--file", type=Path, default=SEED_PATH)
    parser.add_argument("--apply", action="store_true", help="Really write (without it: dry run, nothing is sent).")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exit_:
        return 0 if exit_.code == 0 else 2
    allowed, blocked = list(allowed), list(blocked)
    error = blocked_list_error(blocked)
    if error:
        write(f"ERROR: {error}. Nothing was written.")
        return 2
    try:
        data = read_seed(args.file, token=token, email=email)
    except SeedError as error:
        write(f"ERROR: {error}")
        return 2
    projects = plan(data)

    if not args.apply:
        for project, issues, comments in projects:
            total = sum(len(c) for c in comments.values())
            write(f"{project['key']}: would create {len(issues)} issues and {total} comments (label {LABEL}).")
        write("Dry run: nothing was sent. Run again with --apply to write.")
        return 0
    if not (base_url and email and token):
        write("JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN are needed in .env. Nothing was written.")
        return 2

    writer = writer_factory()
    try:
        for project, issues, comments in projects:
            key = project["key"]
            real_id = writer.project_id(key)
            if real_id is None:
                write(f"{key}: no such project on the site; skipped.")
                continue
            if project_status(real_id, allowed, blocked) != ALLOWED:
                write(f"{key}: its id is not on ALLOWED_JIRA_PROJECTS (or it is blocked); skipped, nothing written.")
                continue
            if writer.has_demo_issues(real_id):
                write(f"{key}: demo issues already exist (label {LABEL}); skipped.")
                continue
            written_comments = 0
            for issue in issues:
                summary, _, description = issue["clean_text"].partition("\n")
                new_key = writer.create_issue(real_id, summary, description)
                for comment in comments.get(issue["item_key"], []):
                    writer.add_comment(new_key, comment["clean_text"])
                    written_comments += 1
            write(f"{key}: {len(issues)} issues and {written_comments} comments written.")
    except PopulateError as error:
        write(f"ERROR: a Jira call failed ({error}). What was written so far stays; run again to see what is left.")
        return 1
    finally:
        writer.close()
    return 0


def main() -> None:
    sys.exit(run(
        sys.argv[1:],
        base_url=settings.JIRA_BASE_URL, email=settings.JIRA_EMAIL, token=settings.JIRA_API_TOKEN,
        allowed=settings.ALLOWED_JIRA_PROJECTS, blocked=settings.BLOCKED_JIRA_PROJECTS,
        writer_factory=lambda: JiraWriter(settings.JIRA_BASE_URL, settings.JIRA_EMAIL, settings.JIRA_API_TOKEN,
                                          time.sleep),
        write=print,
    ))


if __name__ == "__main__":
    main()
