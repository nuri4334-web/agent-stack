"""S5-04 own tests: Turkish folding, the word form of a channel, the one target decision and the gate answers."""
import pytest

from app import settings
from app.audit.log import list_events
from app.data_selection.rules import (
    AccessDecision, channel_words_in_question, channels_in_question, decide_access, find_target_channels,
    named_channel_id, slack_targets_in_question,
)
from app.database.rules import normalize_channel_name
from app.database.schema import connect
from app.gateway import NEEDS_TARGET_ANSWER, NO_ACCESS_ANSWER

KNOWN = ["dev", "genel", "yonetim"]
ROWS = [("C_DEV", "dev", "allowed"), ("C_GEN", "genel", "allowed"), ("C_YON", "yonetim", "allowed"),
        ("C_BUG", "bugs", "excluded"), ("C_IK", "ik", "blocked")]


@pytest.mark.parametrize("raw, folded", [
    ("İK", "ik"), ("IŞIK", "isik"), ("ıı", "ii"), ("Yönetim", "yonetim"), ("#Çağrı", "cagri"), ("ĞÜŞÖÇİ", "gusoci"),
    (" #Dev ", "dev"), ("yönetim".encode("utf-8").decode("utf-8"), "yonetim"), ("dev", "dev"),
])
def test_turkish_folding(raw, folded):
    assert normalize_channel_name(raw) == folded
    assert normalize_channel_name(folded) == folded  # idempotent


def test_decomposed_letters_are_folded_too():
    assert normalize_channel_name("yönetim") == "yonetim"  # o + combining diaeresis


@pytest.mark.parametrize("question, expected", [
    ("dev kanalını özetle", ["dev"]),
    ("DEV KANALI nedir", ["dev"]),
    ("Yönetim kanalı", ["yonetim"]),
    ("yonetim kanalinda ne var", ["yonetim"]),
    ("yönetim kanalında ne var", ["yonetim"]),
    ("genel kanalın özeti", ["genel"]),
    ("dev channel summary", ["dev"]),
    ("genel kanalı ve dev kanalını, bir de genel kanalı", ["genel", "dev"]),
    ("devops kanalı", []),
    ("dev'i özetle", []),
    ("kanal dev", []),
    ("dev  \n kanalı", ["dev"]),
    ("xyz kanalı", []),
    ("dev kanalıx", []),
])
def test_channel_words(question, expected):
    assert channel_words_in_question(question, KNOWN) == expected


def test_digits_only_name_is_never_a_target():
    assert channel_words_in_question("17 kanalı", ["17"]) == []


def test_only_allowed_names_are_known_to_the_word_form():
    assert slack_targets_in_question("bugs kanalı", ROWS) == []
    assert slack_targets_in_question("ik kanalını özetle", ROWS) == []
    assert slack_targets_in_question("#ik", ROWS) == ["ik"]  # "#name" is unchanged; it is refused later
    assert slack_targets_in_question("#genel ve dev kanalı ve genel kanalı", ROWS) == ["genel", "dev"]
    assert named_channel_id("dev kanalını özetle", ROWS) == "C_DEV"
    assert named_channel_id("dev kanalı ve genel kanalı", ROWS) is None


def test_one_decision_for_hash_and_word_form():
    for question in ("#dev'i özetle", "dev kanalını özetle"):
        assert find_target_channels(question, ROWS) == ("ok", ["C_DEV"])
        assert decide_access(question, ROWS, {"C_DEV"}, slack_linked=True) == AccessDecision(channel_ids=("C_DEV",))
    assert decide_access("yönetim kanalı", ROWS, {"C_DEV"}, slack_linked=True) == AccessDecision("NOT_CHANNEL_MEMBER")
    assert decide_access("#İK", ROWS, {"C_IK"}, slack_linked=True) == AccessDecision("CHANNEL_NOT_ALLOWED")


def test_two_channels_with_the_same_folded_name_are_refused_in_both_forms():
    rows = [("C_A", "yonetim", "allowed"), ("C_B", "yönetim", "allowed")]
    for question in ("#yönetim", "#yonetim", "yönetim kanalı", "yonetim kanalı"):
        assert find_target_channels(question, rows) == ("channel_not_allowed", [])
        assert decide_access(question, rows, {"C_A", "C_B"}, slack_linked=True) == AccessDecision("CHANNEL_NOT_ALLOWED")


def test_hash_names_are_still_the_same():
    assert channels_in_question("#İK ve #Yönetim'de") == ["ik", "yonetim"]
    assert channels_in_question("PR #17 ve #1") == []


# --- through the gate

def _ask(client, question):
    r = client.post("/api/ask", json={"question": question})
    assert r.status_code == 200
    return r.json()


def _events(request_id):
    c = connect(settings.DATABASE_PATH)
    try:
        return [(e["step"], e["decision"], e["reason_code"]) for e in reversed(list_events(c, 100))
                if e["request_id"] == request_id]
    finally:
        c.close()


def test_word_form_gives_the_same_sources_as_hash(client_as, sent_to_ai):
    ali = client_as("ali")
    hashed = _ask(ali, "#dev'i özetle")
    worded = _ask(ali, "dev kanalını özetle")
    assert worded["status"] == "ok"
    assert [s["id"] for s in worded["sources"]] == [s["id"] for s in hashed["sources"]]


def test_yonetim_in_both_forms_ali_refused_ayse_answered(client_as, sent_to_ai):
    for question in ("#yönetim", "Yönetim kanalı"):
        refused = _ask(client_as("ali"), question)
        assert (refused["status"], refused["answer"], refused["sources"]) == ("no_access", NO_ACCESS_ANSWER, [])
        assert _ask(client_as("ayse"), question)["status"] == "ok"
    assert len(sent_to_ai) == 2


def test_blocked_and_unknown_word_form_get_the_same_answer(client_as, sent_to_ai):
    ali = client_as("ali")
    bodies = []
    for question in ("ik kanalını özetle", "xyz kanalı"):
        body = _ask(ali, question)
        body.pop("request_id")
        bodies.append(body)
    assert bodies[0] == bodies[1]
    assert bodies[0]["status"] == "needs_target"
    hashed = []
    for question in ("#ik", "#xyz"):
        body = _ask(ali, question)
        body.pop("request_id")
        hashed.append(body)
    assert hashed[0] == hashed[1] and hashed[0]["answer"] == NO_ACCESS_ANSWER
    assert sent_to_ai == []


@pytest.mark.parametrize("question", [
    "bu hafta ne konuşuldu?", "PR #17 neden kırıldı?", "#1 öncelik ne?", "@Ali ne dedi?", "ali@example.test yazdı",
    "<@U0CA5HH3M1V> ne dedi?", "xyz kanalı ne yapıyor", "dev'i özetle", "kanal dev",
])
def test_no_target_asks_which_one(client_as, sent_to_ai, question):
    body = _ask(client_as("ali"), question)
    assert body["status"] == "needs_target" and body["answer"] == NEEDS_TARGET_ANSWER
    assert body["sources"] == [] and body["removed_messages"] == []
    assert body["security"] == {"blocked": 0, "masked": 0, "suspicious": 0, "alarm": False, "caution": 0}
    assert sent_to_ai == []
    assert _events(body["request_id"]) == [
        ("identity", "passed", None), ("authorization", "passed", None), ("data_selection", "stopped", "NO_TARGET"),
    ]
    c = connect(settings.DATABASE_PATH)
    try:
        assert c.execute("SELECT COUNT(*) FROM masked_texts").fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM ai_calls").fetchone()[0] == 0
    finally:
        c.close()


def test_person_without_slack_gets_no_slack_account_before_the_target_check(client_as, sent_to_ai):
    body = _ask(client_as("unlinked"), "bu hafta ne konuşuldu?")
    assert body["status"] == "no_access"
    assert _events(body["request_id"])[-1] == ("authorization", "stopped", "NO_SLACK_ACCOUNT")


def test_jira_only_question_with_a_word_form_unknown_name_stays_jira_only(client_as, sent_to_ai):
    body = _ask(client_as("admin"), "xyz kanalı ve @DEV")
    # No Slack rule: no NO_SLACK_ACCOUNT. S5-09: the Jira rule refuses (admin has no Jira account; was PROJECT_NOT_ALLOWED).
    assert _events(body["request_id"])[-1][2] == "NO_JIRA_ACCOUNT"


def test_word_form_with_a_jira_key_runs_the_slack_rule_first(client_as, sent_to_ai):
    body = _ask(client_as("admin"), "dev kanalı ve @DEV")
    assert _events(body["request_id"])[-1][2] == "NO_SLACK_ACCOUNT"


def test_channel_event_names_the_word_form_channel(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "dev kanalını özetle")
    c = connect(settings.DATABASE_PATH)
    try:
        events = [e for e in list_events(c, 100) if e["request_id"] == body["request_id"]]
    finally:
        c.close()
    assert {e["channel"] for e in events if e["step"] != "identity"} == {"dev"}
