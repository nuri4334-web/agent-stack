"""S6-29 tests: GET /api/slack/search, /api/jira/search and /api/github/search (K1-K4 of the card).

Every forbidden source holds the word "zebra" (all texts are synthetic): the search of a person must never show it.
Everything runs on the temporary seeded database with the fake providers; the AI and every real network connection
fail loudly, so the tests also prove that a search never calls them.
"""
import socket
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from app import ai, main, settings
from tests import fake_github

NOW = datetime.now(timezone.utc)
ALI_GH, AYSE_GH = "7001", "7002"
PAYMENTS, INFRA, HR_TOOLS, VAULT = "5001", "5002", "5003", "5004"
DEV, GENEL, YONETIM = "C0C83M051QD", "C0C6ZG6N1V5", "C0CB44VUCF2"
ALI_SLACK = "U0CA5HH3M1V"
SECRET_VALUE = "EXAMPLE-not-a-real-secret-4711"


def rows(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def message(channel, text, *, offset=10, suspicious=0, days=0, author=ALI_SLACK):
    sent = NOW - timedelta(days=days, seconds=offset)
    ts = f"{int(sent.timestamp()):010d}.{offset % 1000000:06d}"
    execute(
        "INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text, is_suspicious) VALUES (?,?,?,?,?,?)",
        (channel, ts, author, sent.isoformat(), text, suspicious),
    )
    return ts


def issue(key, text, *, project="10001", offset=10, suspicious=0, days=0, kind="issue", author="acc-ali"):
    sent = (NOW - timedelta(days=days, seconds=offset)).replace(microsecond=0).isoformat()
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious) "
        "VALUES (?,?,?,?,?,?,?)", (project, key, kind, author, sent, text, suspicious),
    )


def put_repo(repo_id, name, status):
    execute(
        "INSERT OR REPLACE INTO github_repos (repo_id, full_name, name, status, default_branch, map_status) "
        "VALUES (?, ?, ?, ?, 'main', 'ready')", (repo_id, f"{fake_github.ORG}/{name}", name, status),
    )


def put_file(repo_id, path, text, *, skipped=None, suspicious=0):
    execute(
        "INSERT OR REPLACE INTO github_files (repo_id, path, blob_sha, size, skipped, clean_text, is_suspicious) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)", (repo_id, path, "a" * 40, len(text or ""), skipped, text, suspicious),
    )


def link_github(username, github_id):
    execute(
        "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
        "SELECT id, 'github', ?, 'admin', '2026-12-17T09:00:00+00:00' FROM people WHERE username = ?",
        (github_id, username),
    )


@pytest.fixture(autouse=True)
def world(monkeypatch, fixture_accounts):
    for name, value in {
        "GITHUB_TOKEN": fake_github.TOKEN, "GITHUB_ORG": fake_github.ORG, "BLOCKED_GITHUB_REPOS": [],
        "SLACK_BOT_TOKEN": "", "JIRA_BASE_URL": "",
    }.items():
        monkeypatch.setattr(settings, name, value)
    calls = []

    def no_ai(*args, **kwargs):
        calls.append(1)
        raise AssertionError("the AI was called")

    monkeypatch.setattr(ai, "ask", no_ai)
    real_connect = socket.socket.connect

    def refuse(self, address, *args, **kwargs):
        host = address[0] if isinstance(address, tuple) else address
        if host in ("127.0.0.1", "::1", "localhost"):
            return real_connect(self, address, *args, **kwargs)
        raise AssertionError("a test tried to open a real network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    main.browse_search_limiter.reset()
    execute("DELETE FROM messages")
    execute("DELETE FROM jira_items")
    for github_id, login in ((ALI_GH, "ali-dev"), (AYSE_GH, "ayse-dev")):
        execute("INSERT OR REPLACE INTO github_users (github_id, login) VALUES (?, ?)", (github_id, login))
    for repo_id, name, status in (
        (PAYMENTS, "payments", "allowed"), (INFRA, "infra", "allowed"), (HR_TOOLS, "hr-tools", "excluded"),
        (VAULT, "vault", "blocked"),
    ):
        put_repo(repo_id, name, status)
    for repo_id, github_id in (
        (PAYMENTS, ALI_GH), (PAYMENTS, AYSE_GH), (INFRA, AYSE_GH), (HR_TOOLS, ALI_GH), (VAULT, ALI_GH),
    ):
        execute("INSERT OR REPLACE INTO github_collaborators (repo_id, github_id, permission) VALUES (?, ?, 'write')",
                (repo_id, github_id))
    link_github("ali", ALI_GH)
    link_github("ayse", AYSE_GH)
    yield calls


def search(client, tab, q="zebra"):
    return client.get(f"/api/{tab}/search", params={"q": q})


# --- K1: the scope is the scope of the tab -----------------------------------------------------------------------------

def test_slack_only_channels_the_person_can_open(client_as):
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0EXCL', 'secretlab', 0, 'excluded')")
    execute("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES ('C0EXCL', ?, 'x')",
            (ALI_SLACK,))
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0NOTMEM', 'lab', 0, 'allowed')")
    message(DEV, "zebra in dev")
    message(YONETIM, "zebra in yonetim")  # ali is not a member
    message("C0EXCL", "zebra in an excluded channel")
    message("C0NOTMEM", "zebra in a channel without ali")
    message("C0CADED74MA", "zebra in the blocked channel")
    ali = search(client_as("ali"), "slack").json()
    assert [(r["channel"], r["text"]) for r in ali["results"]] == [("dev", "zebra in dev")]
    ayse = search(client_as("ayse"), "slack").json()
    assert {r["channel"] for r in ayse["results"]} == {"dev", "yonetim"}
    assert search(client_as("admin"), "slack").json()["results"] == []
    assert search(client_as("unlinked"), "slack").json()["results"] == []


def test_slack_blocked_wins_even_when_listed_as_allowed_and_member(client_as, monkeypatch):
    message(DEV, "zebra in dev")
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [DEV])
    assert search(client_as("ali"), "slack").json()["results"] == []


def test_slack_channel_name_matches_and_the_window(client_as):
    message(DEV, "old zebra", days=31)
    body = search(client_as("ali"), "slack", "dev").json()
    assert {"type": "channel", "channel": "dev"} in body["results"]
    assert search(client_as("ali"), "slack").json()["results"] == []  # older than the tab's 30 days


def test_jira_only_projects_the_person_can_open(client_as):
    issue("DEV-901", "zebra in dev\nbody")
    issue("OPS-901", "zebra in ops\nbody", project="10002")
    issue("HR-901", "zebra in hr (blocked)\nbody", project="10003")
    issue("OLD-901", "zebra in old (excluded)\nbody", project="10004")
    ali = search(client_as("ali"), "jira").json()
    assert [r["key"] for r in ali["results"]] == ["DEV-901"]
    assert {r["key"] for r in search(client_as("ayse"), "jira").json()["results"]} == {"DEV-901", "OPS-901"}
    assert search(client_as("admin"), "jira").json()["results"] == []
    assert search(client_as("unlinked"), "jira").json()["results"] == []


def test_jira_matches_title_description_and_key_but_not_comments(client_as):
    issue("DEV-902", "Plain title\nthe description has a zebra")
    issue("DEV-903", "Zebra title\nnothing", offset=20)
    issue("DEV-904", "other\nother", offset=30)
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious) "
        "VALUES ('10001', 'DEV-904#c1', 'comment', 'acc-ali', ?, 'comment about zebra', 0)", (NOW.isoformat(),),
    )
    keys = [r["key"] for r in search(client_as("ali"), "jira").json()["results"]]
    assert keys == ["DEV-902", "DEV-903"]
    by_key = [r["key"] for r in search(client_as("ali"), "jira", "dev-904").json()["results"]]
    assert by_key == ["DEV-904"]
    top = search(client_as("ali"), "jira", "dev-904").json()["results"][0]
    assert set(top) == {"key", "project", "title", "status", "updated_at"} and top["project"] == "DEV"


def test_github_only_repositories_the_person_can_open(client_as):
    for repo_id in (PAYMENTS, INFRA, HR_TOOLS, VAULT):
        put_file(repo_id, "src/app.py", "x = 'zebra'\n")
    ali = search(client_as("ali"), "github").json()
    assert {r["repo"] for r in ali["results"]} == {"payments"}
    ayse = search(client_as("ayse"), "github").json()
    assert {r["repo"] for r in ayse["results"]} == {"payments", "infra"}
    assert search(client_as("unlinked"), "github").json()["results"] == []
    execute("DELETE FROM github_collaborators WHERE repo_id = ? AND github_id = ?", (PAYMENTS, ALI_GH))
    assert search(client_as("ali"), "github").json()["results"] == []


def test_github_file_name_and_line_matches(client_as):
    put_file(PAYMENTS, "zebra/notes.md", "nothing here\n")
    put_file(PAYMENTS, "src/a.py", "a = 1\nb = 'Zebra'\n")
    results = search(client_as("ali"), "github").json()["results"]
    assert results == [  # path order
        {"type": "line", "repo": "payments", "path": "src/a.py", "line_no": 2, "text": "b = 'Zebra'"},
        {"type": "file", "repo": "payments", "path": "zebra/notes.md"},
    ]


# --- K2: held back records and masked text -----------------------------------------------------------------------------

def test_suspicious_and_not_cleared_records_never_appear(client_as):
    message(DEV, "zebra suspicious", suspicious=1)
    message(DEV, "zebra not cleared", suspicious=None, offset=20)
    message(DEV, "zebra fine", offset=30)
    issue("DEV-910", "zebra suspicious\nx", suspicious=1)
    issue("DEV-911", "zebra not cleared\nx", suspicious=None, offset=20)
    issue("DEV-912", "zebra fine\nx", offset=30)
    ali = client_as("ali")
    assert [r["text"] for r in search(ali, "slack").json()["results"]] == ["zebra fine"]
    assert [r["key"] for r in search(ali, "jira").json()["results"]] == ["DEV-912"]


def test_withheld_and_skipped_files_never_appear(client_as):
    put_file(PAYMENTS, "src/zebra_trap.py", "zebra trap", suspicious=1)
    put_file(PAYMENTS, "src/zebra_unscanned.py", "zebra", suspicious=None)
    put_file(PAYMENTS, "assets/zebra.png", None, skipped="binary")
    put_file(PAYMENTS, "deploy/zebra_keys.txt", None, skipped="secret_file")
    put_file(PAYMENTS, "data/zebra_big.csv", None, skipped="too_large")
    put_file(PAYMENTS, "src/ok.py", "zebra = 1\n")
    results = search(client_as("ali"), "github").json()["results"]
    assert [(r["type"], r["path"]) for r in results] == [("line", "src/ok.py")]


def test_masked_text_is_shown_and_the_secret_is_not_found(client_as):
    message(DEV, "the password is [REDACTED] for now")
    put_file(PAYMENTS, "src/conf.py", "api_key = [REDACTED]\n")
    ali = client_as("ali")
    slack = search(ali, "slack", "[REDACTED]").json()["results"]
    assert slack and slack[0]["text"] == "the password is [REDACTED] for now"
    github = search(ali, "github", "[REDACTED]").json()["results"]
    assert github[0]["text"] == "api_key = [REDACTED]"
    assert search(ali, "slack", SECRET_VALUE).json()["results"] == []
    assert search(ali, "github", SECRET_VALUE).json()["results"] == []


def test_a_mention_is_searched_as_the_person_sees_it_not_by_its_id(client_as):
    message(DEV, f"ping <@{ALI_SLACK}> now")
    ali = client_as("ali")
    assert search(ali, "slack", ALI_SLACK).json()["results"] == []
    shown = search(ali, "slack", "ping").json()["results"][0]["text"]
    assert ALI_SLACK not in shown and shown.startswith("ping @")


def test_answers_have_only_the_fixed_fields(client_as):
    message(DEV, "zebra here")
    issue("DEV-920", "zebra title\nx")
    put_file(PAYMENTS, "a.py", "zebra\n")
    ali = client_as("ali")
    slack = search(ali, "slack")
    assert set(slack.json()) == {"query", "results", "truncated"}
    assert set(slack.json()["results"][0]) == {"type", "channel", "ts", "author", "sent_at", "text"}
    assert set(search(ali, "github").json()["results"][0]) == {"type", "repo", "path", "line_no", "text"}
    for tab in ("slack", "jira", "github"):
        text = search(ali, tab).text
        assert ALI_SLACK not in text and DEV not in text and "@example" not in text and "5001" not in text


# --- K3: query rules, escaping, limits ---------------------------------------------------------------------------------

@pytest.mark.parametrize("tab", ["slack", "jira", "github"])
@pytest.mark.parametrize("q", ["", " ", "a", " a ", "x" * 101])
def test_bad_query_is_422(client_as, tab, q):
    r = search(client_as("ali"), tab, q)
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_REQUEST"


@pytest.mark.parametrize("tab", ["slack", "jira", "github"])
def test_missing_or_repeated_query_is_422(client_as, tab):
    ali = client_as("ali")
    assert ali.get(f"/api/{tab}/search").status_code == 422
    assert ali.get(f"/api/{tab}/search?q=ab&q=cd").status_code == 422


def test_query_is_trimmed_and_the_limits_are_inclusive(client_as):
    message(DEV, "zebra here")
    ali = client_as("ali")
    body = search(ali, "slack", "  zebra  ").json()
    assert body["query"] == "zebra" and len(body["results"]) == 1
    assert search(ali, "slack", "ze").status_code == 200
    assert search(ali, "slack", "z" * 100).status_code == 200


def test_search_is_case_insensitive(client_as):
    message(DEV, "Zebra Crossing")
    issue("DEV-930", "Zebra Crossing\nx")
    put_file(PAYMENTS, "a.py", "Zebra Crossing\n")
    ali = client_as("ali")
    for tab in ("slack", "jira", "github"):
        assert len(search(ali, tab, "zEBRA").json()["results"]) == 1


@pytest.mark.parametrize("q", ["%%", "__", "100%", "a_b", "z\\", "z%a", "'; DROP TABLE messages; --"])
def test_wildcards_and_quotes_are_plain_text(client_as, q):
    message(DEV, "zebra and plain words")
    issue("DEV-940", "zebra and plain words\nx")
    put_file(PAYMENTS, "a.py", "zebra and plain words\n")
    ali = client_as("ali")
    for tab in ("slack", "jira", "github"):
        r = search(ali, tab, q)
        assert r.status_code == 200 and r.json()["results"] == []
    assert rows("SELECT count(*) FROM messages")[0][0] == 1


def test_percent_underscore_and_backslash_match_themselves(client_as):
    message(DEV, "growth of 100% in a_b and c:\\d", offset=10)
    message(DEV, "growth of 1000 in axb", offset=20)
    ali = client_as("ali")
    for q, expected in (("100%", 1), ("a_b", 1), ("c:\\d", 1)):
        assert len(search(ali, "slack", q).json()["results"]) == expected, q


def test_at_most_50_results_and_truncated(client_as):
    for i in range(50):
        message(DEV, f"zebra {i}", offset=10 + i)
    ali = client_as("ali")
    body = search(ali, "slack").json()
    assert len(body["results"]) == 50 and body["truncated"] is False
    message(DEV, "zebra extra", offset=200)
    body = search(ali, "slack").json()
    assert len(body["results"]) == 50 and body["truncated"] is True
    assert body["results"][0]["text"] == "zebra 0"  # newest first
    for i in range(51):
        issue(f"DEV-{1000 + i}", f"zebra {i}\nx", offset=10 + i)
    assert len(search(ali, "jira").json()["results"]) == 50 and search(ali, "jira").json()["truncated"] is True
    put_file(PAYMENTS, "big.py", "".join(f"zebra {i}\n" for i in range(51)))
    github = search(ali, "github").json()
    assert len(github["results"]) == 50 and github["truncated"] is True


def test_no_session_is_401_and_writes_no_audit(anonymous_client):
    before = rows("SELECT count(*) FROM audit_events")
    for tab in ("slack", "jira", "github"):
        assert search(anonymous_client(), tab).status_code == 401
        assert anonymous_client().get(f"/api/{tab}/search").status_code == 401  # the session before the query
    assert rows("SELECT count(*) FROM audit_events") == before


def test_61st_search_in_a_minute_is_429_per_person(client_as):
    ali = client_as("ali")
    for _ in range(60):
        assert search(ali, "slack").status_code == 200
    limited = search(ali, "jira")  # one limit for the three tabs together
    assert limited.status_code == 429 and limited.json()["error"]["code"] == "TOO_MANY_REQUESTS"
    assert int(limited.headers["Retry-After"]) >= 1
    assert search(client_as("ayse"), "slack").status_code == 200


def test_bad_queries_do_not_use_up_the_limit(client_as):
    ali = client_as("ali")
    for _ in range(70):
        assert search(ali, "slack", "a").status_code == 422
    assert search(ali, "slack").status_code == 200


# --- K4: no AI, no external call, no query text in the audit log -------------------------------------------------------

def test_no_ai_no_audit_row_and_no_query_text_stored(client_as, world, sent_to_ai):
    message(DEV, "zebra here")
    issue("DEV-950", "zebra\nx")
    put_file(PAYMENTS, "a.py", "zebra\n")
    ali = client_as("ali")
    tables = ("audit_events", "messages", "jira_items", "github_files", "actions", "masked_texts")
    before = [rows(f"SELECT count(*) FROM {t}") for t in tables]
    for tab in ("slack", "jira", "github"):
        assert search(ali, tab, "zebra").status_code == 200
    assert [rows(f"SELECT count(*) FROM {t}") for t in tables] == before
    assert world == [] and sent_to_ai == []
    assert not [r for r in rows("SELECT * FROM audit_events") if "zebra" in repr(r)]
