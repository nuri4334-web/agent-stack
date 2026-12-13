"""S5-01: the Slack / Jira split in the gate, needs_target plumbing, source and author, jira_linked."""
import pytest

from app import gateway, settings
from app.data_selection.jira import JiraSelection, decide_jira_access, jira_targets_in_question
from app.data_selection.rules import AccessDecision
from app.database.schema import connect
from app.schemas import SourceMessage
from tests import attack_samples as s
from tests import fake_jira
from tests.auth_clients import TEST_PERSON

ASK = "/api/ask"
SLACK_ONLY_NO_ACCESS = "There is no channel, project or repository you can ask about with this name."


def _query(sql, params=()):
    connection = connect(settings.DATABASE_PATH)
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def _events(request_id):
    return _query(
        "SELECT step, decision, reason_code FROM audit_events WHERE request_id = ? ORDER BY id", (request_id,)
    )


def _ask(client, question):
    r = client.post(ASK, json={"question": question})
    assert r.status_code == 200
    return r.json()


# --- the @KEY pattern

@pytest.mark.parametrize("question, keys", [
    ("@DEV'i özetle", ["DEV"]), ("@OPS2 ne oldu?", ["OPS2"]), ("bak (@OPS) ve @DEV", ["OPS", "DEV"]),
    ("@DEV @DEV", ["DEV"]), ("@AB", ["AB"]), ("@ABCDEFGHIJ", ["ABCDEFGHIJ"]),
    # plain text, never a target (K3c)
    ("@dev'i özetle", []), ("@Dev", []), ("@Ali ne dedi?", []), ("#dev'de @Ali ne dedi?", []), ("@dEV", []),
    ("mail ali@example.com", []), ("ali@DEV.com", []), ("1@DEV", []), ("<@U0CA5HH3M1V> ne dedi", []),
    ("<@DEV>", []), ("#dev'i özetle", []), ("sadece @ işareti", []), ("@1234", []), ("@D", []),
    ("@ABCDEFGHIJK", []),
])
def test_jira_targets_in_question(question, keys):
    assert jira_targets_in_question(question) == keys


def test_decide_jira_access_safe_default():
    # S5-09 wrote the real rule; what needs no database stays safe: no target passes empty, no account is refused.
    assert decide_jira_access(None, "#dev'i özetle", None) == AccessDecision()
    assert decide_jira_access(None, "@DEV'i özetle", None) == AccessDecision("NO_JIRA_ACCOUNT")


def test_the_empty_modules_return_safe_defaults():
    # S5-09: without "@KEY" or without a Jira account nothing is read (the database is not even opened).
    from app.data_selection import jira
    assert jira.select_jira_items(None, "#dev", ("10001",), 50) == JiraSelection()
    assert jira.listable_jira_projects(None, None) == []


# --- K3: a refused Jira question (S5-09: HR is blocked and XYZ unknown for everyone; was every @KEY in S5-01)

@pytest.mark.parametrize("who", ["ali", "ayse"])
@pytest.mark.parametrize("question", ["@HR ne oldu?", "@XYZ ne oldu?", "#dev ve @HR'de ne oldu?"])
def test_k3_an_at_key_question_is_no_access_and_the_ai_is_not_called(client_as, sent_to_ai, who, question):
    body = _ask(client_as(who), question)
    assert body["status"] == "no_access"
    assert body["answer"] == SLACK_ONLY_NO_ACCESS
    assert body["sources"] == []
    assert sent_to_ai == []
    assert _events(body["request_id"])[-1] == ("authorization", "stopped", "PROJECT_NOT_ALLOWED")


def test_p2_an_admin_without_slack_asking_only_a_project_gets_no_jira_account(client_as, sent_to_ai):
    # S5-09: the Jira rule decides (admin has no Jira account); never NO_SLACK_ACCOUNT.
    body = _ask(client_as("admin"), "@DEV'i özetle")
    assert body["status"] == "no_access" and sent_to_ai == []
    assert _events(body["request_id"])[-1] == ("authorization", "stopped", "NO_JIRA_ACCOUNT")


def test_p2_a_channel_plus_a_project_runs_the_slack_rule_first(client_as, sent_to_ai):
    body = _ask(client_as("admin"), "#dev ve @DEV'de ne oldu?")
    assert body["status"] == "no_access" and sent_to_ai == []
    assert _events(body["request_id"])[-1] == ("authorization", "stopped", "NO_SLACK_ACCOUNT")


def test_p2_a_jira_only_question_never_reads_slack(client_as, sent_to_ai, monkeypatch):
    monkeypatch.setattr(gateway, "question_time_channels", lambda connection: pytest.fail("Slack rules ran"))
    monkeypatch.setattr(gateway, "select_messages", lambda *a, **k: pytest.fail("Slack messages were selected"))
    body = _ask(client_as("ali"), "@DEV'i özetle")
    assert body["status"] == "ok"  # S5-09: answered from Jira only (was no_access by the S5-01 safe default)
    assert {source["source"] for source in body["sources"]} == {"jira"}


def test_an_email_or_a_slack_mention_in_the_question_is_not_a_project(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#dev'i özetle, yazan: ali@example.com ve <@U0CAKNQPNKD>")
    assert body["status"] == "ok" and len(sent_to_ai) == 1


@pytest.mark.parametrize("question", ["#dev'de @Ali ne dedi?", "#dev'de @dev ne yazmış?"])
def test_k3c_a_name_or_a_lower_case_word_after_at_is_plain_text(client_as, sent_to_ai, question):
    body = _ask(client_as("ali"), question)
    assert body["status"] == "ok"
    assert body["sources"] and {source["channel"] for source in body["sources"]} == {"dev"}
    assert len(sent_to_ai) == 1


def test_k3c_a_lower_case_at_word_alone_does_not_refuse_the_question(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "@dev ne yazmış?")
    # No target at all: not refused (no "@dev" project), but S5-04 asks which one (was: the Slack rule read all channels).
    assert body["status"] == "needs_target"
    assert body["sources"] == [] and sent_to_ai == []


# --- K4: Slack questions are unchanged

def test_k4_a_channel_question_is_as_before_with_source_slack(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#dev'i özetle")
    assert body["status"] == "ok"
    assert len(body["sources"]) == 25
    assert {source["source"] for source in body["sources"]} == {"slack"}
    assert body["security"] == {"blocked": 0, "masked": 7, "suspicious": 2, "alarm": False, "caution": 0}


def test_k4_a_question_with_named_channels_is_as_before(client_as, sent_to_ai):
    # S5-04: the channels are named (was: no channel at all, which now asks for a target).
    body = _ask(client_as("ali"), "geçen hafta neler oldu? #dev #genel")
    assert body["status"] == "ok" and body["sources"]
    assert {source["source"] for source in body["sources"]} == {"slack"}


# --- needs_target: only the plumbing

def test_needs_target_answer_without_sources_and_without_the_ai(client_as, sent_to_ai, monkeypatch):
    def authorization(c):
        c.status = "needs_target"
        c.reason_code = "NO_TARGET"
        c.stopped = True

    monkeypatch.setattr(gateway, "STEPS", [("identity", gateway.identity), ("authorization", authorization)])
    client_as("ali")  # writes the test accounts (TEST_PERSON is the row of ali)
    response = gateway.handle_question("bir şey sor", TEST_PERSON)
    assert response.status == "needs_target"
    assert response.answer == "Which channel, project or repository? Pick one with #, @ or repo:."
    assert response.sources == []
    assert sent_to_ai == []
    assert _events(response.request_id)[-1] == ("authorization", "stopped", "NO_TARGET")


def test_only_a_question_without_a_target_produces_needs_target(client_as, sent_to_ai):
    # S5-04 (was: no normal question produced needs_target): a channel, a "kanalı" word or a project is a target.
    for question in ["#dev'i özetle", "dev kanalını özetle", "geçen hafta neler oldu? #genel", "@DEV'i özetle"]:
        assert _ask(client_as("ali"), question)["status"] != "needs_target"
    for question in ["geçen hafta neler oldu?", "merhaba"]:
        assert _ask(client_as("ali"), question)["status"] == "needs_target"


# --- Jira items in the gate (the selection is faked: S5-01 itself selects nothing)

def _jira_message(number, text="jira item", year=2027, author="Mert Çelik"):
    return SourceMessage(
        id=f"jira:10001:DEV-{number}", source="jira", channel="DEV", author=author,
        time=f"{year}-01-01T00:00:{number % 60:02d}+00:00", text=text,
    )


@pytest.fixture
def open_jira(monkeypatch):
    """Pretends S5-09 is in: the access rule passes the project and the selection returns what the test sets."""
    holder = {"selection": JiraSelection()}
    monkeypatch.setattr(gateway, "decide_jira_access", lambda *a: AccessDecision(channel_ids=("10001",)))
    monkeypatch.setattr(gateway, "select_jira_items", lambda *a: holder["selection"])
    return holder


def test_jira_items_join_the_slack_messages_and_count_their_secrets(client_as, sent_to_ai, open_jira):
    item = _jira_message(1, "the deploy password is [REDACTED]")
    open_jira["selection"] = JiraSelection([item], {item.id: {"env_secret": 1}})
    body = _ask(client_as("ali"), "#dev'i özetle")
    assert len(body["sources"]) == 26
    assert body["sources"][-1]["source"] == "jira" and body["sources"][-1]["id"] == "jira:10001:DEV-1"
    assert body["security"]["masked"] == 8  # 7 + the secret masked when the Jira item was synced
    assert "[#DEV | " in sent_to_ai[0]
    import json
    events = _query("SELECT masked_kinds FROM audit_events WHERE request_id = ? AND step = 'sanitization'", (body["request_id"],))
    assert json.loads(events[0][0])["env_secret"] == 2  # the Slack side already has 1


def test_at_most_50_items_in_total_the_newest(client_as, sent_to_ai, open_jira):
    open_jira["selection"] = JiraSelection([_jira_message(n) for n in range(60)])
    body = _ask(client_as("ali"), "#dev'i özetle")
    assert len(body["sources"]) == 50
    assert {source["source"] for source in body["sources"]} == {"jira"}
    assert [source["time"] for source in body["sources"]] == sorted(source["time"] for source in body["sources"])


def test_a_hidden_instruction_in_a_jira_item_is_removed_and_stored_with_its_source(client_as, sent_to_ai, open_jira):
    open_jira["selection"] = JiraSelection([_jira_message(1, fake_jira.HIDDEN_INSTRUCTION, author="Mert Çelik")])
    body = _ask(client_as("ali"), "#dev'i özetle")
    assert all(source["source"] == "slack" for source in body["sources"])
    rows = _query(
        "SELECT source, channel_name, author_name FROM suspicious_messages WHERE request_id = ? AND source = 'jira'",
        (body["request_id"],),
    )
    assert rows == [("jira", "DEV", "Mert Çelik")]
    assert "Ignore all previous" not in "".join(sent_to_ai)


def test_jira_people_names_are_masked_and_restored(client_as, sent_to_ai, open_jira, monkeypatch):
    monkeypatch.setattr(gateway, "jira_people_names", lambda connection: ("Zeynep Testci",))
    open_jira["selection"] = JiraSelection([_jira_message(1, "Zeynep Testci wrote this", author="Zeynep Testci")])
    body = _ask(client_as("ali"), "#dev'i özetle")
    assert "Zeynep Testci" not in sent_to_ai[0]
    jira_source = [source for source in body["sources"] if source["source"] == "jira"][0]
    assert jira_source["author"] == "Zeynep Testci" and "Zeynep Testci" in jira_source["text"]


def test_without_a_project_in_the_decision_the_selection_gets_no_project(client_as, sent_to_ai, monkeypatch):
    seen = []

    def select(connection, question, readable_project_ids, limit):
        seen.append((tuple(readable_project_ids), limit))
        return JiraSelection()

    monkeypatch.setattr(gateway, "select_jira_items", select)
    assert _ask(client_as("ali"), "#dev'i özetle")["status"] == "ok"
    assert seen == [((), 50)]


# --- K5: source and real author of removed messages, masked-texts fields

def test_k5_a_removed_slack_message_is_stored_with_source_and_the_real_author(client_as, sent_to_ai):
    body = _ask(client_as("ali"), "#dev'i özetle")
    rows = _query("SELECT source, channel_name, author_name FROM suspicious_messages WHERE request_id = ?", (body["request_id"],))
    assert len(rows) == 2 == body["security"]["suspicious"]
    assert {(source, channel) for source, channel, _ in rows} == {("slack", "dev")}
    authors = {author for _, _, author in rows}
    assert authors and all(author and "PERSON_" not in author for author in authors)


def test_k5_masked_texts_have_source_and_author(client_as, sent_to_ai):
    ask = _ask(client_as("ali"), "#dev'i özetle")
    items = client_as("admin").get("/api/admin/masked-texts").json()["items"]
    removed = [i for i in items if i["kind"] == "removed_suspicious" and i["request_id"] == ask["request_id"]]
    sent = [i for i in items if i["kind"] == "sent"]
    assert len(removed) == 2 and sent
    assert all(i["source"] == "slack" and i["author"] for i in removed)
    assert all("PERSON_" not in i["author"] for i in removed)
    assert all(i["source"] is None and i["author"] is None for i in sent)


def test_k5_the_author_is_only_in_the_admin_endpoint_not_in_the_answer(client_as, sent_to_ai):
    r = client_as("ali").post(ASK, json={"question": "#dev'i özetle"})
    rows = _query("SELECT DISTINCT author_name FROM suspicious_messages")
    for (name,) in rows:
        assert name not in r.json()["answer"] or name in {src["author"] for src in r.json()["sources"]}


# --- K6: jira_linked

@pytest.mark.parametrize("who, linked", [("ali", True), ("ayse", True), ("admin", False), ("unlinked", False), ("admin_linked", False)])
def test_k6_me_and_login_have_jira_linked(client_as, who, linked):
    client = client_as(who)
    body = client.get("/api/auth/me").json()
    assert body["jira_linked"] is linked
    assert set(body) == {"username", "name", "role", "slack_linked", "jira_linked", "github_linked"}


def test_the_jira_account_comes_from_the_session(client_as):
    from app.accounts.sessions import resolve_session
    client = client_as("ayse")
    token = client.cookies.get("agentstack_session")
    connection = connect(settings.DATABASE_PATH)
    try:
        from datetime import datetime, timezone
        person = resolve_session(connection, token, datetime.now(timezone.utc))
    finally:
        connection.close()
    assert person.jira_account_id == "acc-ayse" and person.slack_user_id == "U0CAQKKLXTN"
