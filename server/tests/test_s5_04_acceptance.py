"""S5-04 acceptance tests (targets in a question: channel words, Turkish folding, needs_target, new no_access sentence).

Written before the code by the test chat (A) from the card S5-04 and the fixed interface v6 (9i).
Black-box through /api/ask and the database, plus the two functions the card names
(`normalize_channel_name`, `channel_words_in_question`).

Technical rule fixed by A (it is in the Claude Code prompt as well): the word form ("dev kanalı") recognizes only the
names of channels whose status is `allowed`. An excluded or a blocked channel name is treated like an unknown name
(not a target), so "ik kanalı" and "xyz kanalı" get exactly the same answer and the existence of a blocked or excluded
channel never shows. The "#name" form is unchanged: every refused "#name" gets the same no_access body.
"""
import sqlite3

import pytest

from app import settings

NEEDS_TARGET_ANSWER = "Which channel, project or repository? Pick one with #, @ or repo:."
NO_ACCESS_ANSWER = "There is no channel, project or repository you can ask about with this name."
OLD_NO_ACCESS_ANSWER = "There is no channel you can ask about with this name."
ZERO_SECURITY = {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}


# --- helpers -----------------------------------------------------------------------------------------------------

def rows(sql: str, params=()) -> list[tuple]:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def execute(sql: str, params=()) -> None:
    connection = sqlite3.connect(settings.DATABASE_PATH)
    try:
        with connection:
            connection.execute(sql, params)
    finally:
        connection.close()


def ask(client, question: str) -> dict:
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200, r.text
    return r.json()


def without_id(body: dict) -> dict:
    return {k: v for k, v in body.items() if k != "request_id"}


def source_ids(body: dict) -> list:
    return sorted(s["id"] for s in body["sources"])


def channels_of(body: dict) -> set:
    return {s["channel"] for s in body["sources"]}


def events_of(request_id: str) -> list[tuple]:
    return rows("SELECT step, decision, reason_code FROM audit_events WHERE request_id = ? ORDER BY id", (request_id,))


def add_channel(slack_id: str, name: str, status: str, members: tuple[str, ...] = ()) -> None:
    execute("INSERT INTO channels (slack_id, name, is_private, status) VALUES (?, ?, 0, ?)", (slack_id, name, status))
    for username in members:
        slack_user = rows(
            "SELECT l.source_account_id FROM linked_accounts l JOIN people p ON p.id = l.person_id "
            "WHERE p.username = ? AND l.source = 'slack'", (username,))[0][0]
        execute("INSERT INTO channel_memberships (channel_id, slack_user_id, updated_at) VALUES (?, ?, ?)",
                (slack_id, slack_user, "2026-11-30T00:00:00+00:00"))


def assert_needs_target(body: dict) -> None:
    assert body["status"] == "needs_target", body
    assert body["answer"] == NEEDS_TARGET_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY


def assert_no_access(body: dict) -> None:
    assert body["status"] == "no_access", body
    assert body["answer"] == NO_ACCESS_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == ZERO_SECURITY


# --- the two named functions --------------------------------------------------------------------------------------

@pytest.mark.parametrize("raw, folded", [
    ("#Şirket ", "sirket"), ("Yönetim", "yonetim"), ("IŞIK", "isik"), ("İK", "ik"), ("çağrı", "cagri"),
    ("Üretim", "uretim"), (" #dev", "dev"), ("ĞÜŞİÖÇ", "gusioc"),
])
def test_k2_normalize_channel_name_folds_turkish_letters(raw, folded):
    from app.database.rules import normalize_channel_name

    assert normalize_channel_name(raw) == folded


@pytest.mark.parametrize("question, expected", [
    ("dev kanalını özetle", ["dev"]),
    ("Dev kanalında ne var?", ["dev"]),
    ("DEV KANALINI özetle", ["dev"]),
    ("Yönetim kanalı ne dedi?", ["yonetim"]),
    ("yönetim kanalinda neler oldu", ["yonetim"]),
    ("genel kanalın son durumu", ["genel"]),
    ("summarize the dev channel", ["dev"]),
    ("dev kanalı ve genel kanalını karşılaştır", ["dev", "genel"]),
    ("genel kanalı ve dev kanalı ve yine genel kanalı", ["genel", "dev"]),
    ("xyz kanalı ne dedi?", []),
    ("devops kanalı ne dedi?", []),
    ("bu kanalda ne konuşuldu?", []),
    ("dev'i özetle", []),
    ("kanal dev", []),
    ("dev", []),
])
def test_k1_channel_words_in_question(question, expected):
    from app.data_selection.rules import channel_words_in_question

    assert channel_words_in_question(question, ["dev", "genel", "yonetim"]) == expected


# --- K1 "dev kanalını özetle" = "#dev'i özetle" -------------------------------------------------------------------

@pytest.mark.parametrize("question", ["dev kanalını özetle", "Dev kanalında ne konuşuldu?", "summarize the dev channel"])
def test_k1_channel_word_gives_the_same_sources_as_hash(client_as, question):
    ali = client_as("ali")
    with_hash = ask(ali, "#dev'i özetle")
    with_word = ask(ali, question)
    assert with_word["status"] == with_hash["status"] == "ok"
    assert channels_of(with_word) == {"dev"}
    assert source_ids(with_word) == source_ids(with_hash)


def test_k1_two_channels_by_word_and_hash(client_as):
    body = ask(client_as("ali"), "#dev ve genel kanalını karşılaştır")
    assert body["status"] == "ok" and channels_of(body) == {"dev", "genel"}


def test_k1_an_unknown_word_next_to_a_hash_target_is_ignored(client_as):
    ali = client_as("ali")
    assert source_ids(ask(ali, "#dev ve xyz kanalı")) == source_ids(ask(ali, "#dev'i özetle"))


# --- K2 Turkish letters -------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question", ["#yönetim özetle", "#Yönetim özetle", "Yönetim kanalı ne dedi?",
                                      "YÖNETİM KANALINDA ne var?"])
def test_k2_yonetim_is_recognized_answer_for_ayse_refusal_for_ali(client_as, question):
    ayse_body = ask(client_as("ayse"), question)
    assert ayse_body["status"] == "ok" and channels_of(ayse_body) == {"yonetim"}
    ali_body = ask(client_as("ali"), question)
    assert_no_access(ali_body)
    reason = [e for e in events_of(ali_body["request_id"]) if e[1] == "stopped"]
    assert reason and reason[0][2] == "NOT_CHANNEL_MEMBER"


def test_k2_hash_name_with_capitals_is_folded(client_as):
    ali = client_as("ali")
    assert source_ids(ask(ali, "#GENEL özetle")) == source_ids(ask(ali, "#genel özetle"))


def test_k2_two_channels_with_the_same_folded_name_are_refused(client_as):
    add_channel("C0DUPYONETIM", "yönetim", "allowed", members=("ayse",))
    ayse = client_as("ayse")
    for question in ("#yonetim özetle", "#yönetim özetle", "yönetim kanalı ne dedi?"):
        body = ask(ayse, question)
        assert_no_access(body)


# --- K3 blocked channel name = unknown name -----------------------------------------------------------------------

def test_k3_blocked_channel_with_hash_is_the_same_as_an_unknown_one(client_as):
    add_channel("C_IK", "ik", "blocked")
    ali = client_as("ali")
    blocked, unknown = ask(ali, "#ik özetle"), ask(ali, "#yok özetle")
    assert_no_access(blocked)
    assert without_id(blocked) == without_id(unknown)


@pytest.mark.parametrize("status", ["blocked", "excluded"])
def test_k3_blocked_or_excluded_channel_by_word_is_the_same_as_an_unknown_one(client_as, sent_to_ai, status):
    add_channel("C_IK" if status == "blocked" else "C0EXCLUDED1", "ik", status)
    ali = client_as("ali")
    known, unknown = ask(ali, "ik kanalını özetle"), ask(ali, "xyz kanalını özetle")
    assert without_id(known) == without_id(unknown)
    assert known["status"] in ("needs_target", "no_access")
    assert sent_to_ai == []
    assert rows("SELECT count(*) FROM ai_calls") == [(0,)]


# --- K4 no target -------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question", [
    "bu hafta ne konuşuldu?", "dev'i özetle", "@Ali ne dedi?", "ali@example.com kimin adresi?",
    "bu kanalda ne konuşuldu?", "<@U0CA5HH3M1V> ne yazdı?",
])
def test_k4_no_target_asks_which_channel(client_as, sent_to_ai, question):
    body = ask(client_as("ali"), question)
    assert_needs_target(body)
    assert sent_to_ai == []
    rid = body["request_id"]
    events = events_of(rid)
    assert ("data_selection", "stopped", "NO_TARGET") in events
    assert not {e[0] for e in events} & {"sanitization", "ask_ai", "response_check", "presentation"}
    assert rows("SELECT count(*) FROM ai_calls") == [(0,)]
    assert rows("SELECT count(*) FROM masked_texts WHERE request_id = ?", (rid,)) == [(0,)]


def test_k4_no_target_for_every_signed_in_person(client_as):
    for who in ("ali", "ayse", "admin_linked"):
        assert_needs_target(ask(client_as(who), "son durum ne?"))


def test_k4_a_jira_target_is_a_target(client_as):
    for question in ("@DEV özetle", "@OPS'ta ne var?"):
        assert ask(client_as("ali"), question)["status"] != "needs_target"


# --- K5 digits after "#" ------------------------------------------------------------------------------------------

@pytest.mark.parametrize("question", ["PR #17 neden kırıldı?", "#1 numaralı iş ne oldu?", "Sorun #2024 tekrarladı"])
def test_k5_digits_are_not_a_channel(client_as, sent_to_ai, question):
    assert_needs_target(ask(client_as("ali"), question))
    assert sent_to_ai == []


def test_k5_digits_next_to_a_channel(client_as):
    ali = client_as("ali")
    assert source_ids(ask(ali, "#dev PR #17 neden kırıldı?")) == source_ids(ask(ali, "#dev'i özetle"))


# --- K6 unknown name with the word "kanal" ------------------------------------------------------------------------

@pytest.mark.parametrize("question", ["xyz kanalı ne dedi?", "xyz kanalında ne var?", "summarize the xyz channel"])
def test_k6_unknown_name_with_kanal_is_not_a_target(client_as, sent_to_ai, question):
    assert_needs_target(ask(client_as("ali"), question))
    assert sent_to_ai == []


# --- K7 the new sentence for every refusal ------------------------------------------------------------------------

@pytest.mark.parametrize("who, question", [
    ("ali", "#yonetim özetle"),         # not a member
    ("ali", "#yok özetle"),             # does not exist
    ("unlinked", "#dev özetle"),        # no Slack account
    ("ali", "yonetim kanalını özetle"), # not a member, word form
    ("ali", "@HR özetle"),              # Jira project refused
])
def test_k7_one_refusal_body(client_as, sent_to_ai, who, question):
    body = ask(client_as(who), question)
    assert_no_access(body)
    assert OLD_NO_ACCESS_ANSWER not in body["answer"]
    assert sent_to_ai == []


def test_k7_refusal_bodies_are_identical(client_as):
    add_channel("C0EXCLUDED2", "arsiv", "excluded")
    bodies = [
        without_id(ask(client_as(who), question)) for who, question in (
            ("ali", "#yonetim özetle"), ("ali", "#yok özetle"), ("ali", "#arsiv özetle"),
            ("unlinked", "#dev özetle"), ("ali", "@HR özetle"),
        )
    ]
    assert all(b == bodies[0] for b in bodies)
