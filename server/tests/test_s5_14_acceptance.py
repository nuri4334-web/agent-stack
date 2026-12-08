"""S5-14 acceptance tests: the question of a normal request is not stored; a risky one is (decision S5-K19).

Risky = the detector removed at least one message of the request (security.suspicious > 0) or a secret was caught in
the question itself (security.alarm). For every other request that reaches the AI, masked_texts keeps the messages
sent to the AI but the question line is the fixed marker "[NOT STORED]". The AI itself still gets the masked question.

Test data (fake_detector, rule layer only): "#genel'i özetle" is normal (suspicious 0, alarm False);
"#dev'i özetle" and "@DEV'i özetle" are risky (suspicious > 0); a question with DB_PASSWORD=... has alarm True.
"""
import logging
import sqlite3

from app import settings

NOT_STORED_PREFIX = "User question: [NOT STORED]\n\nRelevant messages:\n"
NORMAL_QUESTION = "#genel'i özetle lütfen, kısaca"
NORMAL_WORDS = ("özetle", "lütfen", "kısaca", "genel'i")
SECRET_VALUE = "Zq7pLmN3vXc9RtY2"
SECRET_QUESTION = f"#genel'de DB_PASSWORD={SECRET_VALUE} ne demek?"


def rows(sql, params=()):
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def ask(client, question):
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def stored_text(request_id):
    found = rows("SELECT masked_text FROM masked_texts WHERE request_id = ?", (request_id,))
    assert len(found) == 1, found
    return found[0][0]


# --- K1: a normal question is not stored, its messages are ------------------------------------------------------

def test_k1_normal_question_line_is_the_marker(client_as, sent_to_ai):
    body = ask(client_as("ali"), NORMAL_QUESTION)
    assert body["status"] == "ok"
    assert body["security"]["suspicious"] == 0 and body["security"]["alarm"] is False
    text = stored_text(body["request_id"])
    assert text.startswith(NOT_STORED_PREFIX)
    for word in NORMAL_WORDS:
        assert word not in text


def test_k1_normal_question_messages_are_still_stored(client_as, sent_to_ai):
    body = ask(client_as("ali"), NORMAL_QUESTION)
    text = stored_text(body["request_id"])
    data = text[len(NOT_STORED_PREFIX):]
    # S6-12: the block starts with the box rule now; its first message line is still the first #genel message.
    assert [line for line in data.split("\n") if line.startswith("[#")][0].startswith("[#genel | ")
    assert len(sent_to_ai) == 1
    sent = sent_to_ai[0]
    # Exactly the same messages as the AI got; only the question line differs.
    assert sent.split("\n\nRelevant messages:\n", 1)[1] == data


def test_k1_the_ai_still_gets_the_masked_question(client_as, sent_to_ai):
    ask(client_as("ali"), NORMAL_QUESTION)
    assert len(sent_to_ai) == 1
    assert sent_to_ai[0].startswith(f"User question: {NORMAL_QUESTION}\n\nRelevant messages:\n")


def test_k1_normal_question_not_in_any_table(client_as, sent_to_ai):
    ask(client_as("ali"), NORMAL_QUESTION)
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        tables = [name for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
        for table in tables:
            for row in connection.execute(f"SELECT * FROM {table}"):
                for value in row:
                    if isinstance(value, str):
                        assert "lütfen, kısaca" not in value, table
    finally:
        connection.close()


# --- K2: a risky question (the detector removed a message) is stored as today ------------------------------------

def test_k2_slack_question_with_removed_message_is_stored(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#dev'i özetle")
    assert body["security"]["suspicious"] > 0
    assert stored_text(body["request_id"]).startswith("User question: #dev'i özetle\n\nRelevant messages:\n")


def test_k2_jira_question_with_removed_message_is_stored(client_as, sent_to_ai):
    body = ask(client_as("ali"), "@DEV'i özetle")
    assert body["security"]["suspicious"] > 0
    assert stored_text(body["request_id"]).startswith("User question: @DEV'i özetle\n\nRelevant messages:\n")


# --- K3: a question with a secret is stored masked, as today --------------------------------------------------------

def test_k3_secret_question_is_stored_masked(client_as, sent_to_ai):
    body = ask(client_as("ali"), SECRET_QUESTION)
    assert body["security"]["alarm"] is True
    assert body["security"]["suspicious"] == 0
    text = stored_text(body["request_id"])
    assert text.startswith("User question: #genel'de DB_PASSWORD=[REDACTED] ne demek?\n\nRelevant messages:\n")
    assert SECRET_VALUE not in text


def test_k3_secrets_in_questions_still_shows_the_question(client_as, sent_to_ai):
    body = ask(client_as("ali"), SECRET_QUESTION)
    r = client_as("admin").get("/api/admin/flagged", params={"kind": "question_secret"})
    assert r.status_code == 200, r.text
    items = [item for item in r.json()["items"] if item["request_id"] == body["request_id"]]
    assert len(items) == 1
    assert items[0]["masked_text"] == "#genel'de DB_PASSWORD=[REDACTED] ne demek?"
    assert SECRET_VALUE not in r.text


# --- K4: the admin screens follow the stored text -------------------------------------------------------------------

def test_k4_admin_masked_texts_shows_marker_for_normal(client_as, sent_to_ai):
    normal = ask(client_as("ali"), NORMAL_QUESTION)["request_id"]
    risky = ask(client_as("ali"), "#dev'i özetle")["request_id"]
    r = client_as("admin").get("/api/admin/masked-texts")
    assert r.status_code == 200, r.text
    sent = {item["request_id"]: item["text"] for item in r.json()["items"] if item["kind"] == "sent"}
    assert sent[normal].startswith(NOT_STORED_PREFIX)
    assert sent[risky].startswith("User question: #dev'i özetle\n")
    assert "lütfen, kısaca" not in r.text


def test_k4_request_page_of_normal_question_has_no_question(client_as, sent_to_ai):
    request_id = ask(client_as("ali"), NORMAL_QUESTION)["request_id"]
    r = client_as("admin").get(f"/api/admin/requests/{request_id}")
    assert r.status_code == 200, r.text
    assert r.json()["masked_text"].startswith(NOT_STORED_PREFIX)
    assert "lütfen, kısaca" not in r.text


def test_k4_request_page_of_risky_question_has_the_question(client_as, sent_to_ai):
    request_id = ask(client_as("ali"), "#dev'i özetle")["request_id"]
    r = client_as("admin").get(f"/api/admin/requests/{request_id}")
    assert r.status_code == 200, r.text
    assert r.json()["masked_text"].startswith("User question: #dev'i özetle\n")


# --- K5: unchanged around it ----------------------------------------------------------------------------------------

def test_k5_answer_to_the_user_is_unchanged(client_as, sent_to_ai):
    body = ask(client_as("ali"), NORMAL_QUESTION)
    assert body["answer"]
    assert body["sources"]


def test_k5_refused_question_stores_nothing(client_as, sent_to_ai):
    body = ask(client_as("ali"), "#yonetim'i özetle")
    assert body["status"] == "no_access"
    assert rows("SELECT COUNT(*) FROM masked_texts") == [(0,)]
    assert sent_to_ai == []


def test_k5_no_question_text_in_logs(client_as, sent_to_ai, caplog):
    caplog.set_level(logging.DEBUG)
    ask(client_as("ali"), NORMAL_QUESTION)
    assert "lütfen, kısaca" not in caplog.text
