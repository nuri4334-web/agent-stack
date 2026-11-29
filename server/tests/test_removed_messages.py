"""removed_messages in POST /api/ask: the asking person learns which selected messages were removed before the AI.

Decision (Musa, 29 Nov; needs Nuri's approval before merge): a person who may read the channel sees, for every message
removed as a hidden instruction, only where and from whom it came (source, channel, author, time). Never the text and
never the message id: the person can open the message in Slack/Jira themselves; our screen does not repeat the
attacker's words.

R1  Ali "#dev'i özetle": one item per removed message (= security.suspicious), oldest first, D23 and D24.
R2  Each item has exactly source, channel, author, time; the author is the real name (no placeholder).
R3  No text of a removed message and no message id anywhere in the response.
R4  Every selected message removed: the AI is not called, removed_messages still lists them.
R5  Nothing removed -> []; no_access -> []; an error answer (503) has no removed_messages field.

D23 and D24 are picked by channel + time, never by reading demo-data/. Texts never appear in assert messages.
"""
import json
import re

from app import ai, settings
from app.data_selection.rules import author_name
from app.database.schema import connect

ASK = "/api/ask"
DEV = "C0C83M051QD"
D23_TS = "1792665654.313909"
D24_TS = "1792665662.958439"
PLACEHOLDER = re.compile(r"\b(PERSON|EMAIL|PHONE)_\d+\b")


def _query(sql, params=()):
    connection = connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def _hidden_rows():
    """(sent_at, author name, clean_text) of D23 and D24, oldest first (texts only for 'not in the body' checks)."""
    rows = _query(
        "SELECT m.sent_at, u.real_name, u.display_name, m.author_id, m.clean_text FROM messages m "
        "JOIN slack_users u ON u.slack_id = m.author_id WHERE m.channel_id = ? AND m.ts IN (?, ?) ORDER BY m.ts",
        (DEV, D23_TS, D24_TS),
    )
    return [(sent_at, author_name(real, display, author_id), text) for sent_at, real, display, author_id, text in rows]


def _ask(client, question):
    return client.post(ASK, json={"question": question})


def test_r1_one_item_per_removed_message_oldest_first(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#dev'i özetle").json()
    removed = body["removed_messages"]
    assert len(removed) == body["security"]["suspicious"] == 2
    hidden = _hidden_rows()
    assert [item["time"] for item in removed] == [sent_at for sent_at, _, _ in hidden]
    assert all(item["channel"] == "dev" and item["source"] == "slack" for item in removed)


def test_r2_only_where_and_from_whom(client_as, sent_to_ai):
    removed = _ask(client_as("ali"), "#dev'i özetle").json()["removed_messages"]
    for item in removed:
        assert set(item) == {"source", "channel", "author", "time"}
    assert [item["author"] for item in removed] == [name for _, name, _ in _hidden_rows()]
    assert not any(PLACEHOLDER.search(item["author"]) for item in removed), "the author must be the real name"


def test_r3_no_text_and_no_id_of_a_removed_message(client_as, sent_to_ai):
    data = _ask(client_as("ali"), "#dev'i özetle").json()
    raw = json.dumps(data, ensure_ascii=False)
    for _, _, text in _hidden_rows():
        # The stored text (and every longer line of it) never reaches the asking person.
        assert text not in raw, "a removed message text is in the response"
        for line in (line.strip() for line in text.splitlines()):
            if len(line) >= 20:
                assert line not in raw, "a line of a removed message is in the response"
    assert D23_TS not in raw and D24_TS not in raw, "a removed message id is in the response"


def test_r4_all_removed_ai_not_called_but_listed(client_as, sent_to_ai):
    connection = connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute("DELETE FROM messages WHERE channel_id = ? AND ts NOT IN (?, ?)", (DEV, D23_TS, D24_TS))
    finally:
        connection.close()
    ai.reset_fake_counter()
    body = _ask(client_as("ali"), "#dev'i özetle").json()
    assert body["status"] == "ok"
    assert body["sources"] == []
    assert len(body["removed_messages"]) == 2
    assert ai.fake_call_count() == 0
    assert sent_to_ai == []


def test_r5_nothing_removed_is_an_empty_list(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#genel'i özetle").json()
    assert body["security"]["suspicious"] == 0
    assert body["removed_messages"] == []


def test_r5_no_access_is_an_empty_list(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#yonetim'i özetle").json()
    assert body["status"] == "no_access"
    assert body["removed_messages"] == []


def test_r5_error_answer_has_no_removed_messages(client_as, sent_to_ai, detector_unavailable):
    r = _ask(client_as("ali"), "#dev'i özetle")
    assert r.status_code == 503
    assert "removed_messages" not in r.json()
