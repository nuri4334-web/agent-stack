"""S6-09 (implementer's own tests): Slack and Jira browse endpoints, access, paging, refresh limit."""
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from app import main, settings, sync_scheduler
from app.browse import read as browse_read
from app.browse.refresh_limit import RefreshLimiter

DEV, YONETIM = "C0C83M051QD", "C0CB44VUCF2"
ALI = "U0CA5HH3M1V"
NOW = datetime.now(timezone.utc)


def _db():
    return sqlite3.connect(settings.DATABASE_PATH)


def _run(sql, params=()):
    c = _db()
    try:
        with c:
            c.execute(sql, params)
    finally:
        c.close()


def _rows(sql, params=()):
    c = _db()
    try:
        return c.execute(sql, params).fetchall()
    finally:
        c.close()


def _ts(offset_seconds: int, base=None) -> str:
    moment = (base or NOW) - timedelta(seconds=offset_seconds)
    return f"{int(moment.timestamp()):010d}.000001"


def _msg(channel, offset, text, suspicious=None, author=ALI, days=0):
    sent = NOW - timedelta(days=days, seconds=offset)
    ts = f"{int(sent.timestamp()):010d}.{offset % 1000000:06d}"
    _run(
        "INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text, is_suspicious) VALUES (?,?,?,?,?,?)",
        (channel, ts, author, sent.isoformat(), text, suspicious),
    )
    return ts


@pytest.fixture
def clear_messages(client_as):
    _run("DELETE FROM messages")
    main.browse_refresh_limiter.reset()


def _get(client, name="dev", **query):
    return client.get(f"/api/slack/channels/{name}/messages", params=query)


def test_slack_messages_newest_first_and_shape(client_as, clear_messages):
    first = _msg(DEV, 300, "old one")
    second = _msg(DEV, 10, "new one with [REDACTED] and <@U0CA5HH3M1V>", suspicious=1)
    r = _get(client_as("ali"))
    assert r.status_code == 200
    body = r.json()
    assert body["channel"] == {"name": "dev"}
    assert [m["ts"] for m in body["messages"]] == [second, first]
    top = body["messages"][0]
    assert set(top) == {"ts", "sent_at", "author", "text", "suspicious", "masked"}
    assert top["suspicious"] is True and top["masked"] == 1
    assert top["text"].endswith("@" + top["author"]) and "<@" not in top["text"]
    assert body["messages"][1]["suspicious"] is None
    assert body["next_before"] is None
    assert ALI not in r.text and DEV not in r.text


def test_unknown_author_and_leftover_mentions(client_as, clear_messages):
    _run("PRAGMA foreign_keys = OFF")
    _run("UPDATE slack_users SET real_name = NULL, display_name = ' ' WHERE slack_id = ?", (ALI,))
    _msg(DEV, 5, "hi <@U9ZZZZZZZ|bob> in <#C9ZZZZZZZ|x> and <#C0C83M051QD>")
    top = _get(client_as("ali")).json()["messages"][0]
    assert top["author"] == "Unknown"
    assert top["text"] == "hi @unknown in #unknown and #dev"


def test_paging_limit_and_window(client_as, clear_messages):
    stamps = [_msg(DEV, 10 + i, f"m{i}") for i in range(5)]
    _msg(DEV, 5, "too old", days=31)
    ali = client_as("ali")
    page = _get(ali, limit=2).json()
    assert [m["text"] for m in page["messages"]] == ["m0", "m1"]
    assert page["next_before"] == page["messages"][-1]["ts"]
    page2 = _get(ali, limit=2, before=page["next_before"]).json()
    assert [m["text"] for m in page2["messages"]] == ["m2", "m3"]
    page3 = _get(ali, limit=2, before=page2["next_before"]).json()
    assert [m["text"] for m in page3["messages"]] == ["m4"] and page3["next_before"] is None
    assert stamps


@pytest.mark.parametrize("query", [
    {"limit": "0"}, {"limit": "101"}, {"limit": "5.0"}, {"limit": "abc"}, {"limit": ""}, {"before": "123"},
    {"before": "1700000000.12345"},
])
def test_slack_invalid_query_is_422(client_as, query):
    r = _get(client_as("ali"), **query)
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_REQUEST"


def test_repeated_limit_is_422(client_as):
    r = client_as("ali").get("/api/slack/channels/dev/messages?limit=1&limit=2")
    assert r.status_code == 422


def test_validation_before_access(client_as):
    assert _get(client_as("ali"), name="yonetim", limit="0").status_code == 422


def test_no_session_is_401_and_writes_no_audit(anonymous_client):
    before = _rows("SELECT count(*) FROM audit_events")
    assert anonymous_client().get("/api/slack/channels/dev/messages").status_code == 401
    assert anonymous_client().get("/api/jira/projects/DEV/items").status_code == 401
    assert anonymous_client().post("/api/browse/refresh", json={"source": "slack", "target": "dev"}).status_code == 401
    assert _rows("SELECT count(*) FROM audit_events") == before


def test_slack_same_404_for_every_refusal(client_as, monkeypatch):
    _run("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C0EXCL', 'secret', 0, 'excluded')")
    _run("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES ('C0EXCL', ?, 'x')", (ALI,))
    _run("INSERT INTO channels (slack_id, name, is_private, status) VALUES ('C_IK', 'ik', 0, 'allowed')")
    _run("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES ('C_IK', ?, 'x')", (ALI,))
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", list(settings.ALLOWED_CHANNELS) + ["C_IK"])
    ali = client_as("ali")
    bodies = set()
    for name in ("yonetim", "secret", "ik", "%23ik", "nothere", "dev kanal", "12"):
        r = _get(ali, name=name)
        assert r.status_code == 404, name
        bodies.add(r.text)
    assert bodies == {'{"error":{"code":"NOT_FOUND","message":"Not found."}}'}
    for who in ("admin", "unlinked"):
        assert _get(client_as(who)).status_code == 404
    assert _get(ali, name="DEV").status_code == 200


def test_slack_endpoint_calls_no_ai_and_writes_no_rows(client_as, clear_messages, sent_to_ai):
    _msg(DEV, 5, "hello", suspicious=0)
    ali = client_as("ali")
    tables = ("audit_events", "ai_calls", "detector_scores", "suspicious_messages")
    before = [_rows(f"SELECT count(*) FROM {t}") for t in tables]
    assert _get(ali).status_code == 200
    assert [_rows(f"SELECT count(*) FROM {t}") for t in tables] == before
    assert sent_to_ai == []


# --- Jira ---

def _issue(key, offset, text, project="10001", author="acc-ali", assignee=None, suspicious=None, days=0):
    sent = (NOW - timedelta(days=days, seconds=offset)).replace(microsecond=0).isoformat()
    _run(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, is_suspicious, "
        "assignee_id) VALUES (?, ?, 'issue', ?, ?, ?, ?, ?)",
        (project, key, author, sent, text, suspicious, assignee),
    )
    return sent


def _comment(key, n, offset, text, project="10001", author="acc-ayse", days=0):
    sent = (NOW - timedelta(days=days, seconds=offset)).replace(microsecond=0).isoformat()
    _run(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text) "
        "VALUES (?, ?, 'comment', ?, ?, ?)",
        (project, f"{key}#c{n}", author, sent, text),
    )


@pytest.fixture
def jira_clean(client_as):
    _run("DELETE FROM jira_items")
    main.browse_refresh_limiter.reset()


def _items(client, key="DEV", **query):
    return client.get(f"/api/jira/projects/{key}/items", params=query)


def test_jira_items_shape_and_comments(client_as, jira_clean):
    sent = _issue("DEV-1", 100, "Fix login\nIt breaks with [REDACTED]", assignee="acc-ayse", suspicious=0)
    _issue("DEV-2", 50, "Single line")
    for n in range(1, 4):
        _comment("DEV-1", n, 90 - n, f"c{n}")
    _comment("DEV-10", 1, 40, "other issue comment")
    r = _items(client_as("ali"))
    assert r.status_code == 200
    body = r.json()
    assert body["project"] == {"key": "DEV"} and body["next_before"] is None
    assert [i["key"] for i in body["items"]] == ["DEV-2", "DEV-1"]
    one = body["items"][1]
    assert set(one) == {"key", "title", "text", "author", "sent_at", "status", "assignee", "suspicious", "masked",
                        "comments"}
    assert one["title"] == "Fix login" and one["text"] == "It breaks with [REDACTED]" and one["masked"] == 1
    assert one["author"] == "Ali Kaya" and one["assignee"] == "Ayşe Demir" and one["status"] is None
    assert one["sent_at"] == sent and one["suspicious"] is False
    assert [c["text"] for c in one["comments"]] == ["c1", "c2", "c3"]
    assert set(one["comments"][0]) == {"author", "sent_at", "text", "suspicious", "masked"}
    assert body["items"][0]["text"] == "" and body["items"][0]["assignee"] is None
    assert "acc-" not in r.text and "10001" not in r.text


def test_jira_comments_newest_50_oldest_first(client_as, jira_clean):
    _issue("DEV-1", 1000, "T")
    for n in range(60):
        _comment("DEV-1", n, 900 - n, f"c{n}")
    comments = _items(client_as("ali")).json()["items"][0]["comments"]
    assert len(comments) == 50
    assert comments[0]["text"] == "c10" and comments[-1]["text"] == "c59"


def test_jira_paging_and_window(client_as, jira_clean):
    for i in range(3):
        _issue(f"DEV-{i + 1}", 10 + i, f"t{i}")
    _issue("DEV-9", 5, "old", days=40)
    ali = client_as("ali")
    page = _items(ali, limit=2).json()
    assert len(page["items"]) == 2 and page["next_before"] == page["items"][-1]["sent_at"]
    page2 = _items(ali, limit=2, before=page["next_before"]).json()
    assert [i["title"] for i in page2["items"]] == ["t2"] and page2["next_before"] is None
    # a "+" offset written with %2B and a Z are both fine
    assert _items(ali, before="2999-01-01T00:00:00Z").status_code == 200


@pytest.mark.parametrize("query", [
    {"before": "2026-01-01T00:00:00"}, {"before": "nonsense"}, {"limit": "0"}, {"limit": "101"},
])
def test_jira_invalid_query_is_422(client_as, query):
    assert _items(client_as("ali"), **query).status_code == 422


def test_jira_same_404(client_as):
    ali = client_as("ali")
    bodies = {_items(ali, key=k).text for k in ("OPS", "HR", "OLD", "XYZ", "dev x")}
    assert len(bodies) == 1 and '"Not found."' in bodies.pop()
    for who in ("admin", "unlinked"):
        assert _items(client_as(who)).status_code == 404
    assert _items(ali, key="dev").status_code == 200
    assert _items(client_as("ayse"), key="OPS").status_code == 200
    assert _items(client_as("ayse"), key="HR").status_code == 404


# --- refresh ---

def _refresh(client, source="slack", target="dev"):
    return client.post("/api/browse/refresh", json={"source": source, "target": target})


@pytest.fixture
def started(monkeypatch):
    calls = []
    monkeypatch.setattr(sync_scheduler, "start_source_sync", lambda source, **k: calls.append(source) or True)
    main.browse_refresh_limiter.reset()
    return calls


def test_refresh_accepts_then_limits(client_as, started):
    ali = client_as("ali")
    r = _refresh(ali)
    assert r.status_code == 202 and r.json() == {"started": True}
    r = _refresh(ali)
    assert r.status_code == 429 and r.json()["error"]["code"] == "TOO_MANY_REQUESTS"
    assert 1 <= int(r.headers["Retry-After"]) <= 30
    assert started == ["slack"]
    assert _refresh(client_as("ayse"), "jira", "OPS").status_code == 202


def test_refresh_404_and_422_do_not_use_the_slot(client_as, started):
    ali = client_as("ali")
    assert _refresh(ali, "slack", "yonetim").status_code == 404
    assert _refresh(ali, "jira", "OPS").status_code == 404
    assert ali.post("/api/browse/refresh", json={"source": "x", "target": "dev"}).status_code == 422
    assert ali.post("/api/browse/refresh", json={"source": "slack", "target": "dev", "more": 1}).status_code == 422
    assert ali.post("/api/browse/refresh", json={"source": "slack", "target": ""}).status_code == 422
    assert ali.post("/api/browse/refresh", content="source=slack",
                    headers={"content-type": "text/plain"}).status_code == 422
    assert _refresh(ali).status_code == 202


def test_refresh_busy_sync_is_started_false(client_as, monkeypatch):
    main.browse_refresh_limiter.reset()
    monkeypatch.setattr(sync_scheduler, "start_source_sync", lambda source, **k: False)
    assert _refresh(client_as("ali")).json() == {"started": False}


def test_limiter_clock_and_seconds():
    now = [100.0]
    limiter = RefreshLimiter(lambda: now[0], 30)
    assert limiter.take("a") is None
    now[0] = 110.5
    assert limiter.take("a") == 20
    now[0] = 129.99
    assert limiter.take("a") == 1
    now[0] = 130.0
    assert limiter.take("a") is None


def test_start_source_sync_runs_step_and_reports_busy(monkeypatch):
    ran = []
    monkeypatch.setattr(sync_scheduler, "slack_step", lambda trigger, now: ran.append(("slack", trigger)))
    monkeypatch.setattr(sync_scheduler, "jira_step", lambda trigger, now: ran.append(("jira", trigger)))
    assert sync_scheduler.start_source_sync("jira") is True
    sync_scheduler.wait_idle()
    assert sync_scheduler.start_source_sync("slack") is True
    sync_scheduler.wait_idle()
    assert ran == [("jira", "command"), ("slack", "command")]
    assert sync_scheduler._lock.acquire(blocking=False)
    try:
        assert sync_scheduler.start_source_sync("slack") is False
    finally:
        sync_scheduler._lock.release()
    with pytest.raises(ValueError):
        sync_scheduler.start_source_sync("github")


def test_status_column_is_read_when_present(client_as, jira_clean):
    _run("ALTER TABLE jira_items ADD COLUMN status TEXT")
    _issue("DEV-1", 10, "T")
    _run("UPDATE jira_items SET status = 'In Progress'")
    assert _items(client_as("ali")).json()["items"][0]["status"] == "In Progress"
    assert browse_read.BROWSE_DAYS == 30


def test_blank_assignee_name_is_unknown_and_no_assignee_is_null(client_as, jira_clean):
    _run("INSERT INTO jira_users (account_id, display_name, is_active) VALUES ('acc-blank', '  ', 1)")
    _issue("DEV-1", 10, "T", assignee="acc-blank")
    _issue("DEV-2", 5, "T")
    items = {i["key"]: i for i in _items(client_as("ali")).json()["items"]}
    assert items["DEV-1"]["assignee"] == "Unknown" and items["DEV-2"]["assignee"] is None


def test_limiter_default_clock_follows_patched_time_monotonic(monkeypatch):
    import time
    now = [1000.0]
    monkeypatch.setattr(time, "monotonic", lambda: now[0])
    limiter = RefreshLimiter()
    assert limiter.take("a") is None and limiter.take("a") == 30
    now[0] += 30
    assert limiter.take("a") is None
