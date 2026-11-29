"""S5-08 K6: Atlassian Document Format -> plain text, and Jira issues/comments -> item rows."""
from app.jira_connector.transform import adf_to_text, comment_item, issue_item, iso_utc, project_row, user_row


def doc(*content):
    return {"type": "doc", "version": 1, "content": list(content)}


def p(*content):
    return {"type": "paragraph", "content": list(content)}


def t(text, **extra):
    return {"type": "text", "text": text, **extra}


def test_k6_paragraphs_and_hard_breaks():
    assert adf_to_text(doc(p(t("first line")), p(t("second"), {"type": "hardBreak"}, t("third")))) == (
        "first line\nsecond\nthird"
    )


def test_k6_bullet_and_ordered_lists():
    bullets = {"type": "bulletList", "content": [
        {"type": "listItem", "content": [p(t("one"))]},
        {"type": "listItem", "content": [p(t("two")), {"type": "bulletList", "content": [
            {"type": "listItem", "content": [p(t("nested"))]},
        ]}]},
    ]}
    ordered = {"type": "orderedList", "attrs": {"order": 3}, "content": [
        {"type": "listItem", "content": [p(t("three"))]},
        {"type": "listItem", "content": [p(t("four"))]},
    ]}
    assert adf_to_text(doc(bullets, ordered)) == "- one\n- two\n  - nested\n3. three\n4. four"


def test_k6_code_block_keeps_its_lines():
    code = {"type": "codeBlock", "attrs": {"language": "bash"}, "content": [t("make test\nmake deploy")]}
    assert adf_to_text(doc(p(t("Run:")), code)) == "Run:\nmake test\nmake deploy"


def test_k6_links_keep_only_the_visible_text():
    link = t("the runbook", marks=[{"type": "link", "attrs": {"href": "https://evil.example.com/x"}}])
    text = adf_to_text(doc(p(t("See "), link, t("."))))
    assert text == "See the runbook."
    assert "evil.example.com" not in text


def test_k6_mentions_emojis_and_cards_give_their_visible_text():
    content = p(
        {"type": "mention", "attrs": {"id": "acc-ali", "text": "@Ali Kaya"}}, t(" fixed it "),
        {"type": "emoji", "attrs": {"shortName": ":tada:", "text": "🎉"}},
    )
    card = {"type": "inlineCard", "attrs": {"url": "https://example.com/doc"}}
    assert adf_to_text(doc(content, p(card))) == "@Ali Kaya fixed it 🎉\nhttps://example.com/doc"


def test_k6_images_and_attachments_are_dropped():
    media = {"type": "mediaSingle", "content": [{"type": "media", "attrs": {"id": "file-1", "type": "file"}}]}
    assert adf_to_text(doc(p(t("Screenshot:")), media, p(t("end")))) == "Screenshot:\nend"


def test_k6_an_unknown_node_is_skipped_but_its_text_is_not_lost():
    unknown = {"type": "fancyNewNode", "attrs": {"x": 1}, "content": [p(t("inside the new node"))]}
    leaf = {"type": "anotherUnknown"}
    assert adf_to_text(doc(p(t("before")), unknown, leaf, p(t("after")))) == "before\ninside the new node\nafter"


def test_k6_tables_panels_and_tasks():
    table = {"type": "table", "content": [
        {"type": "tableRow", "content": [
            {"type": "tableHeader", "content": [p(t("Name"))]}, {"type": "tableHeader", "content": [p(t("Owner"))]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "content": [p(t("backup"))]}, {"type": "tableCell", "content": [p(t("Mert"))]},
        ]},
    ]}
    panel = {"type": "panel", "attrs": {"panelType": "warning"}, "content": [p(t("Careful"))]}
    tasks = {"type": "taskList", "content": [
        {"type": "taskItem", "attrs": {"state": "DONE"}, "content": [t("renew")]},
        {"type": "taskItem", "attrs": {"state": "TODO"}, "content": [t("rotate")]},
    ]}
    assert adf_to_text(doc(table, panel, tasks)) == "Name | Owner\nbackup | Mert\nCareful\n[x] renew\n[ ] rotate"


def test_k6_broken_input_never_raises():
    assert adf_to_text(None) == ""
    assert adf_to_text(42) == ""
    assert adf_to_text("plain text body") == "plain text body"
    assert adf_to_text({"type": "doc", "content": "not a list"}) == ""
    assert adf_to_text(doc(p({"type": "text", "text": None}), "junk", p(t("ok")))) == "ok"
    deep = t("deep")
    for _ in range(200):
        deep = {"type": "paragraph", "content": [deep]}
    assert adf_to_text(doc(deep)) == ""  # beyond the depth limit: nothing, but no crash


def test_rows_issue_comment_project_user():
    issue = {"key": "DEV-12", "fields": {
        "summary": "Login page", "description": doc(p(t("Build it"))), "created": "2026-10-21T09:00:00.000+0300",
        "reporter": {"accountId": "acc-ali", "displayName": "Ali Kaya"}, "creator": {"accountId": "acc-x"},
    }}
    row, reason = issue_item(issue, "10001")
    assert reason is None
    assert row == {"project_id": "10001", "item_key": "DEV-12", "kind": "issue", "author_id": "acc-ali",
                   "author_name": "Ali Kaya", "sent_at": "2026-10-21T06:00:00+00:00", "text": "Login page\nBuild it"}
    comment, reason = comment_item({"id": "10023", "author": {"accountId": "acc-ayse"},
                                    "created": "2026-10-22T10:00:00+00:00", "body": doc(p(t("Done")))}, "DEV-12", "10001")
    assert (comment["item_key"], comment["kind"], comment["text"]) == ("DEV-12#c10023", "comment", "Done")
    assert issue_item({"key": "DEV-1", "fields": {"summary": "x", "created": "2026-10-21T09:00:00+00:00"}},
                      "10001") == (None, "no_author")
    assert issue_item({"key": "../etc", "fields": {}}, "10001") == (None, "invalid")
    assert project_row({"id": "10001", "key": "DEV", "name": "Development"}) == {
        "jira_id": "10001", "key": "DEV", "name": "Development"}
    assert project_row({"id": "DEV", "key": "DEV", "name": "x"}) is None
    assert user_row({"accountId": "acc-1"}) == {"account_id": "acc-1", "display_name": ""}
    assert iso_utc("not a time") is None and iso_utc("2026-10-21T09:00:00") is None
