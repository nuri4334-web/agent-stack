"""S6-07 acceptance tests (server side): the two ready-made question sentences and the map that keeps its lines in error.

Written from the card and S6-07-TEKNIK-ARAYUZ (sections 1.1 and 1.6) before the code exists.
- 1.6: notification_question: mentioned -> "#<channel> What did <author> write to me?",
       task_assigned -> "@<project key> Summarize <item key> and tell me what I need to do."
       (checked directly and through GET /api/assistant/feed).
- 1.1: a repo map whose status is 'error' keeps its lines in GET /api/admin/repos/{repo_id}/map (no server change expected).
All data is synthetic and built here; nothing comes from demo-data. No test goes to Slack, Jira, GitHub or an AI.
"""
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from app import settings
from app.database.schema import connect
from tests.test_s6_03_acceptance import NOW, PAYMENTS, built, edit_files, fake_ai, fake_gh, update  # noqa: F401

FEED = "/api/assistant/feed"
ALI = "U0CA5HH3M1V"
DENIZ = "U0TESTDENIZ07"
CH_OK, CH_OK_NAME = "C0T07OK", "t07dev"
MARKER = "QZXWV-secret-marker-7712"
REPO = "7001"


class Clock(datetime):
    def __call__(self):
        return self


def clock() -> Clock:
    base = datetime.now(timezone.utc).replace(microsecond=0)
    return Clock(base.year, base.month, base.day, base.hour, base.minute, base.second, tzinfo=timezone.utc)


def ago(**kwargs) -> str:
    return (datetime.now(timezone.utc).replace(microsecond=0) - timedelta(**kwargs)).isoformat()


def rows(sql: str, params=()) -> list[tuple]:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql: str, params=()) -> None:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def generate():
    from app.assistant import notifications

    connection = connect(settings.DATABASE_PATH)
    try:
        return notifications.generate_notifications(connection, clock())
    finally:
        connection.close()


def add_slack_user(slack_id: str, real_name: str | None) -> None:
    execute("INSERT OR IGNORE INTO slack_users (slack_id, display_name, real_name, is_bot) VALUES (?, NULL, ?, 0)",
            (slack_id, real_name))


def add_message(text: str) -> None:
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES (?, ?, 0, 'allowed')", (CH_OK, CH_OK_NAME))
    for member in (ALI, DENIZ):
        execute("INSERT OR IGNORE INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES (?, ?, ?)",
                (CH_OK, member, ago(hours=1)))
    execute(
        "INSERT INTO messages (channel_id, ts, author_id, sent_at, clean_text) VALUES (?, '1790000001.000100', ?, ?, ?)",
        (CH_OK, DENIZ, ago(hours=1), text),
    )


def add_issue(key: str, text: str) -> None:
    execute(
        "INSERT INTO jira_items (project_id, item_key, kind, author_id, sent_at, clean_text, assignee_id) "
        "VALUES ('10001', ?, 'issue', 'acc-mert', ?, ?, 'acc-ali')",
        (key, ago(hours=1), text),
    )


@pytest.fixture
def world(fixture_accounts, monkeypatch):
    add_slack_user(DENIZ, "Deniz Test")
    monkeypatch.setattr(settings, "ALLOWED_CHANNELS", [CH_OK])
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [])


# --- 1.6: the two sentences ----------------------------------------------------------------------------------------

def test_k1_6_the_mentioned_question_asks_what_the_author_wrote_to_me():
    from app.assistant import notifications

    question = notifications.notification_question("mentioned", author="Deniz Test", channel_name="dev")
    assert question == "#dev What did Deniz Test write to me?"


def test_k1_6_the_task_question_asks_for_a_summary_and_what_to_do():
    from app.assistant import notifications

    question = notifications.notification_question("task_assigned", item_key="DEV-11", project_key="DEV")
    assert question == "@DEV Summarize DEV-11 and tell me what I need to do."


def test_k1_6_the_old_sentences_are_gone():
    from app.assistant import notifications

    mentioned = notifications.notification_question("mentioned", author="A B", channel_name="dev")
    task = notifications.notification_question("task_assigned", item_key="DEV-1", project_key="DEV")
    assert "ask me" not in mentioned and "What do I need to do for" not in task


def test_k1_6_other_values_fill_the_same_templates():
    from app.assistant import notifications

    assert notifications.notification_question("mentioned", author="denizd", channel_name="t07dev") == (
        "#t07dev What did denizd write to me?")
    assert notifications.notification_question("task_assigned", item_key="OPS-204", project_key="OPS") == (
        "@OPS Summarize OPS-204 and tell me what I need to do.")


def test_k1_6_an_unknown_kind_is_still_an_error():
    from app.assistant import notifications

    with pytest.raises(ValueError):
        notifications.notification_question("something_else")


def test_k1_6_the_feed_has_the_new_sentences_and_the_labels_are_unchanged(world, client_as):
    add_message(f"<@{ALI}> hello")
    add_issue("DEV-11", MARKER)
    generate()
    r = client_as("ali").get(FEED)
    assert r.status_code == 200, r.text
    items = {n["kind"]: n for n in r.json()["notifications"]}
    assert set(items) == {"task_assigned", "mentioned"}
    assert items["task_assigned"]["question"] == "@DEV Summarize DEV-11 and tell me what I need to do."
    assert items["mentioned"]["question"] == f"#{CH_OK_NAME} What did Deniz Test write to me?"
    assert items["task_assigned"]["label"] == "You have a new task: DEV-11"
    assert items["mentioned"]["label"] == f"Deniz Test mentioned you in #{CH_OK_NAME}"
    assert MARKER not in r.text, "no issue text in the feed"


def test_k1_6_the_feed_question_uses_the_names_of_now(world, client_as):
    add_message(f"<@{ALI}> hello")
    generate()
    execute("UPDATE channels SET name = 't07renamed' WHERE slack_id = ?", (CH_OK,))
    execute("UPDATE slack_users SET real_name = 'Deniz Renamed' WHERE slack_id = ?", (DENIZ,))
    [n] = client_as("ali").get(FEED).json()["notifications"]
    assert n["question"] == "#t07renamed What did Deniz Renamed write to me?"


def test_k1_6_the_author_falls_back_to_the_slack_id(world, client_as):
    execute("UPDATE slack_users SET real_name = NULL, display_name = NULL WHERE slack_id = ?", (DENIZ,))
    add_message(f"<@{ALI}> hello")
    generate()
    [n] = client_as("ali").get(FEED).json()["notifications"]
    assert n["question"] == f"#{CH_OK_NAME} What did {DENIZ} write to me?"


# --- 1.1 (server): a map in error keeps its lines -------------------------------------------------------------------

def add_repo(map_status: str, status: str = "allowed") -> None:
    execute(
        "INSERT INTO github_repos (repo_id, full_name, name, status, default_branch, map_status, map_updated_at) "
        "VALUES (?, 'acme-test/ledger', 'ledger', ?, 'main', ?, ?)",
        (REPO, status, map_status, ago(hours=2)),
    )


def add_map_line(path: str, line: str, edited_by=None) -> None:
    execute("INSERT INTO repo_map (repo_id, path, line, edited_by, updated_at) VALUES (?, ?, ?, ?, ?)",
            (REPO, path, line, edited_by, ago(hours=3)))


def map_body(client_as):
    r = client_as("admin").get(f"/api/admin/repos/{REPO}/map")
    assert r.status_code == 200, r.text
    return r.json()


def test_k1_1_a_map_in_error_keeps_all_its_lines_in_the_response(fixture_accounts, client_as):
    add_repo("error")
    add_map_line("", "A demo ledger service.")
    add_map_line("src/", "Source code.")
    add_map_line("src/ledger.py", "Books the entries.")
    body = map_body(client_as)
    assert body["map_status"] == "error"
    assert [x["path"] for x in body["lines"]] == ["", "src/", "src/ledger.py"]
    assert [x["line"] for x in body["lines"]] == ["A demo ledger service.", "Source code.", "Books the entries."]
    assert set(body) == {"map_status", "map_updated_at", "lines", "updates"}


def test_k1_1_an_edited_line_and_the_history_survive_an_error_too(fixture_accounts, client_as):
    add_repo("error")
    admin_id = rows("SELECT id FROM people WHERE username = 'admin'")[0][0]
    add_map_line("src/", "Edited by the admin.", edited_by=admin_id)
    execute(
        "INSERT INTO repo_map_updates (repo_id, created_at, trigger, files_new, files_changed, files_deleted, result, "
        "ai_calls) VALUES (?, ?, 'auto', 0, 1, 0, 'error', 1)", (REPO, ago(hours=1)))
    body = map_body(client_as)
    assert body["map_status"] == "error"
    assert [(x["path"], x["edited"]) for x in body["lines"]] == [("src/", True)]
    assert [u["result"] for u in body["updates"]] == ["error"]


@pytest.mark.parametrize("status", ["none", "building", "ready", "error"])
def test_k1_1_the_lines_come_back_whatever_the_map_status(fixture_accounts, client_as, status):
    add_repo(status)
    add_map_line("", "One line.")
    body = map_body(client_as)
    assert body["map_status"] == status
    assert [x["line"] for x in body["lines"]] == ["One line."]


def test_k1_1_a_blocked_repo_still_shows_no_lines_even_in_error(fixture_accounts, client_as, monkeypatch):
    add_repo("error")
    add_map_line("", "Must stay hidden.")
    monkeypatch.setattr(settings, "BLOCKED_GITHUB_REPOS", [REPO])
    body = map_body(client_as)
    assert body["lines"] == []


def test_k1_1_the_map_endpoint_is_still_admin_only(fixture_accounts, client_as):
    add_repo("error")
    add_map_line("", "A line.")
    assert client_as("ali").get(f"/api/admin/repos/{REPO}/map").status_code == 403


def test_k1_1_a_real_failed_update_leaves_status_error_and_the_last_good_lines(client_as, monkeypatch, fake_ai, fake_gh):
    """The real path: a first build made the lines, a later automatic update fails (AI error)."""
    built(fake_gh)
    before = map_body_for(client_as, PAYMENTS)
    assert before["map_status"] == "ready" and len(before["lines"]) >= 5
    edit_files(monkeypatch, {"src/new_module.py": "def f():\n    return 1\n"})
    fake_ai.fail_at = len(fake_ai.calls) + 1
    assert update(fake_gh, now=NOW + timedelta(minutes=5)).result == "error"
    after = map_body_for(client_as, PAYMENTS)
    assert after["map_status"] == "error"
    assert after["lines"] == before["lines"], "the last good version stays"
    assert after["updates"][0]["result"] == "error"


def map_body_for(client_as, repo_id):
    r = client_as("admin").get(f"/api/admin/repos/{repo_id}/map")
    assert r.status_code == 200, r.text
    return r.json()


# --- 7 (S6-K30): the mention shows the message ---------------------------------------------------------------------

MARTA = "U0TESTMARTA07"
TEXT_MAX = 2000


def mention_world():
    add_slack_user(MARTA, "Marta Test")
    add_slack_user(ALI, "Ali Kaya")
    execute("UPDATE slack_users SET real_name = 'Ali Kaya', display_name = NULL WHERE slack_id = ?", (ALI,))
    execute("INSERT OR IGNORE INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES (?, ?, ?)",
            (CH_OK, MARTA, ago(hours=1)))


def mentioned_items(client_as):
    r = client_as("ali").get(FEED)
    assert r.status_code == 200, r.text
    return [n for n in r.json()["notifications"] if n["kind"] == "mentioned"]


def test_k7_the_mentioned_item_carries_the_resolved_stripped_text(world, client_as):
    add_message(f"  <@{ALI}> can you review <@{MARTA}> change in <#{CH_OK}>? key is [REDACTED]\n ")
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    assert n["text"] == f"@Ali Kaya can you review @Marta Test change in #{CH_OK_NAME}? key is [REDACTED]"
    assert n["label"] == f"Deniz Test mentioned you in #{CH_OK_NAME}"
    assert MARKER not in n["question"] and "review" not in n["question"], "the question never has the text"


def test_k7_redacted_stays_redacted_and_nothing_is_unmasked(world, client_as):
    add_message(f"<@{ALI}> the token is [REDACTED] and the key [REDACTED]")
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    assert n["text"].count("[REDACTED]") == 2


def test_k7_task_assigned_has_text_null_and_the_key_is_there(world, client_as):
    add_issue("DEV-11", MARKER)
    generate()
    r = client_as("ali").get(FEED)
    [n] = r.json()["notifications"]
    assert n["kind"] == "task_assigned"
    assert "text" in n and n["text"] is None
    assert MARKER not in r.text, "an issue text never goes into the feed"


def test_k7_the_notification_has_exactly_the_documented_fields(world, client_as):
    add_message(f"<@{ALI}> hello")
    add_issue("DEV-12", "x")
    generate()
    for n in client_as("ali").get(FEED).json()["notifications"]:
        assert set(n) == {"id", "kind", "source", "label", "question", "ref", "created_at", "text"}


def test_k7_a_long_text_is_cut_at_2000_characters_with_an_ellipsis(world, client_as):
    add_message(f"<@{ALI}> " + "y" * 2100)
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    expected = ("@Ali Kaya " + "y" * 2100)[:TEXT_MAX] + "…"
    assert n["text"] == expected
    assert len(n["text"]) == TEXT_MAX + 1


def test_k7_the_cut_is_measured_after_the_mentions_are_resolved(world, client_as):
    # The raw text is 5 characters longer than the resolved one (<@U0CA5HH3M1V> is 14, @Ali Kaya is 9): after resolving
    # it is exactly 2000 and stays whole; the cut must be measured on the resolved text.
    body_len = TEXT_MAX - len("@Ali Kaya ")
    add_message(f"<@{ALI}> " + "z" * body_len)
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    assert n["text"] == "@Ali Kaya " + "z" * body_len and len(n["text"]) == TEXT_MAX
    assert not n["text"].endswith("…")


def test_k7_a_text_of_2001_characters_is_cut_and_one_of_2000_is_not(world, client_as):
    add_message(f"<@{ALI}> " + "q" * (TEXT_MAX + 1 - len("@Ali Kaya ")))
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    assert len(n["text"]) == TEXT_MAX + 1 and n["text"].endswith("q…")


def test_k7_the_text_is_computed_at_read_time_with_the_names_of_now(world, client_as):
    add_message(f"<@{ALI}> ping <@{MARTA}>")
    mention_world()
    generate()
    assert mentioned_items(client_as)[0]["text"] == "@Ali Kaya ping @Marta Test"
    execute("UPDATE slack_users SET real_name = 'Marta Renamed' WHERE slack_id = ?", (MARTA,))
    assert mentioned_items(client_as)[0]["text"] == "@Ali Kaya ping @Marta Renamed"


def test_k7_html_looking_text_is_passed_on_as_it_is_for_the_screen_to_escape(world, client_as):
    add_message(f"<@{ALI}> <img src=x onerror=alert(1)> https://evil.example/x")
    mention_world()
    generate()
    [n] = mentioned_items(client_as)
    assert n["text"] == "@Ali Kaya <img src=x onerror=alert(1)> https://evil.example/x"


@pytest.mark.parametrize("how", ["not_a_member", "blocked", "not_allowed", "excluded", "unlinked"])
def test_k7_when_access_is_lost_the_notification_and_its_text_are_hidden(world, client_as, monkeypatch, how):
    add_message(f"<@{ALI}> {MARKER}")
    mention_world()
    generate()
    assert len(mentioned_items(client_as)) == 1
    if how == "not_a_member":
        execute("DELETE FROM channel_memberships WHERE channel_id = ? AND slack_user_id = ?", (CH_OK, ALI))
    elif how == "blocked":
        monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [CH_OK])
    elif how == "not_allowed":
        monkeypatch.setattr(settings, "ALLOWED_CHANNELS", [])
    elif how == "excluded":
        execute("UPDATE channels SET status = 'excluded' WHERE slack_id = ?", (CH_OK,))
    else:
        execute("DELETE FROM linked_accounts WHERE source = 'slack' AND source_account_id = ?", (ALI,))
    r = client_as("ali").get(FEED)
    assert r.status_code == 200
    assert r.json()["notifications"] == []
    assert MARKER not in r.text


def test_k7_the_text_comes_back_when_access_comes_back(world, client_as, monkeypatch):
    add_message(f"<@{ALI}> {MARKER}")
    mention_world()
    generate()
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [CH_OK])
    assert mentioned_items(client_as) == []
    monkeypatch.setattr(settings, "BLOCKED_CHANNELS", [])
    assert mentioned_items(client_as)[0]["text"].endswith(MARKER)


def test_k7_somebody_else_never_gets_the_text(world, client_as):
    add_message(f"<@{ALI}> {MARKER}")
    mention_world()
    generate()
    r = client_as("ayse").get(FEED)
    assert r.status_code == 200 and MARKER not in r.text


def test_k7_nothing_is_stored_or_logged_for_the_text(world, client_as, caplog):
    add_message(f"<@{ALI}> {MARKER}")
    mention_world()
    generate()
    client = client_as("ali")
    assert len(client.get(FEED).json()["notifications"]) == 1  # the login and a first read are done
    audit_before = rows("SELECT count(*) FROM audit_events")[0][0]
    ai_before = rows("SELECT count(*) FROM ai_calls")[0][0]
    columns = {row[1] for row in rows("PRAGMA table_info(assistant_notifications)")}
    with caplog.at_level("DEBUG"):
        for _ in range(2):
            [n] = client.get(FEED).json()["notifications"]
            assert n["text"].endswith(MARKER)
    assert rows("SELECT count(*) FROM audit_events")[0][0] == audit_before, "no new audit row"
    assert rows("SELECT count(*) FROM ai_calls")[0][0] == ai_before, "no AI call"
    assert columns == {"id", "person_id", "kind", "source", "ref", "created_at", "dismissed"}, "no text column"
    assert MARKER not in caplog.text, "the text is not written to a log"
    assert not any(MARKER in str(row) for row in rows("SELECT * FROM assistant_notifications"))
