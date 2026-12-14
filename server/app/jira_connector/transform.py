"""Jira data -> database rows (S5-08): Atlassian Document Format (ADF) to plain text, issues and comments to items.

Only text is kept: the visible text of links, mentions and emojis; never images or attachments (media nodes are
dropped). An unknown node is skipped silently, but the text inside it is not lost (its children are still read).
Nothing here writes, logs or masks: sync.py masks secrets before anything is written.
"""
import re
from datetime import datetime, timezone

MAX_DEPTH = 60

# Nodes that hold blocks (each child starts on its own line). Anything else with children is read as inline text.
_BLOCKS = {
    "doc", "paragraph", "heading", "blockquote", "codeBlock", "bulletList", "orderedList", "listItem", "panel",
    "table", "tableRow", "tableHeader", "tableCell", "expand", "nestedExpand", "taskList", "taskItem",
    "decisionList", "decisionItem", "blockCard", "layoutSection", "layoutColumn",
}
# Images, files and embeds: never turned into text.
_MEDIA = {"media", "mediaSingle", "mediaGroup", "mediaInline", "embedCard", "rule"}

_PROJECT_ID = re.compile(r"[0-9]{1,18}")
_ISSUE_REF = re.compile(r"[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}")
_COMMENT_ID = re.compile(r"[0-9]{1,18}")


# --- ADF ------------------------------------------------------------------------------------------------------

def _children(node: dict) -> list[dict]:
    content = node.get("content")
    return [c for c in content if isinstance(c, dict)] if isinstance(content, list) else []


def _attr(node: dict, name: str) -> str:
    attrs = node.get("attrs")
    value = attrs.get(name) if isinstance(attrs, dict) else None
    return value if isinstance(value, str) else ""


def _is_block(node: dict) -> bool:
    kind = node.get("type")
    if kind in _BLOCKS:
        return True
    return kind not in ("text", "hardBreak", "mention", "emoji", "inlineCard", "status", "date") and bool(
        _children(node)
    )


def _join(children: list[dict], depth: int) -> str:
    """Inline children are written next to each other; a block child starts on a new line.

    A child that gives no text (an image, an empty unknown node) leaves no empty line behind.
    """
    out = ""
    started = False
    previous_block = False
    for child in children:
        block = _is_block(child)
        text = _render(child, depth + 1)
        if not text:
            continue
        if started and (block or previous_block):
            out += "\n"
        out += text
        started = True
        previous_block = block
    return out


def _indent_rest(text: str) -> str:
    """The lines after the first one of a list item, indented under the bullet."""
    first, _, rest = text.partition("\n")
    return first + ("\n" + "\n".join("  " + line for line in rest.split("\n")) if rest else "")


def _render(node: dict, depth: int) -> str:
    if depth > MAX_DEPTH:
        return ""
    kind = node.get("type")
    if kind == "text":
        text = node.get("text")
        return text if isinstance(text, str) else ""  # a link mark keeps only the visible text
    if kind == "hardBreak":
        return "\n"
    if kind in ("mention", "status"):
        return _attr(node, "text")
    if kind == "emoji":
        return _attr(node, "text") or _attr(node, "shortName")
    if kind in ("inlineCard", "blockCard"):
        return _attr(node, "url")
    if kind in _MEDIA:
        return ""
    children = _children(node)
    if kind == "bulletList":
        return "\n".join("- " + _indent_rest(_render(item, depth + 1)) for item in children)
    if kind == "orderedList":
        attrs = node.get("attrs")
        start = attrs.get("order") if isinstance(attrs, dict) else None
        start = start if type(start) is int and start >= 0 else 1
        return "\n".join(
            f"{start + i}. " + _indent_rest(_render(item, depth + 1)) for i, item in enumerate(children)
        )
    if kind == "taskItem":
        attrs = node.get("attrs")
        done = isinstance(attrs, dict) and attrs.get("state") == "DONE"
        return ("[x] " if done else "[ ] ") + _join(children, depth)
    if kind == "tableRow":
        return " | ".join(_render(cell, depth + 1) for cell in children)
    if kind == "codeBlock":
        return "".join(_render(child, depth + 1) for child in children)
    # paragraph, heading, blockquote, listItem, panel, table cells, expand, and any unknown node
    return _join(children, depth)


def adf_to_text(document: object) -> str:
    """The plain text of an ADF document (or a plain string as is). None or anything else gives ""."""
    if isinstance(document, str):
        text = document
    elif isinstance(document, dict):
        text = _render(document, 0)
    else:
        return ""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip("\n")


# --- rows -----------------------------------------------------------------------------------------------------

def iso_utc(value: object) -> str | None:
    """A Jira time ("2026-10-21T09:00:00.000+0300") as ISO 8601 UTC without fractions; None if it is not a time."""
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    if moment.tzinfo is None:
        return None
    return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def project_row(project: object) -> dict | None:
    """{jira_id, key, name} of a project from the project list; None if the id is not digits or a field is missing."""
    if not isinstance(project, dict):
        return None
    jira_id, key, name = str(project.get("id", "")), project.get("key"), project.get("name")
    if not _PROJECT_ID.fullmatch(jira_id) or not isinstance(key, str) or not key or not isinstance(name, str):
        return None
    return {"jira_id": jira_id, "key": key, "name": name}


def user_row(user: object) -> dict | None:
    """{account_id, display_name} of a person; None without an account id."""
    if not isinstance(user, dict):
        return None
    account_id = user.get("accountId")
    if not isinstance(account_id, str) or not account_id:
        return None
    name = user.get("displayName")
    return {"account_id": account_id, "display_name": name if isinstance(name, str) else ""}


def _person(value: object) -> tuple[str | None, str]:
    if isinstance(value, dict) and isinstance(value.get("accountId"), str) and value["accountId"]:
        name = value.get("displayName")
        return value["accountId"], name if isinstance(name, str) else ""
    return None, ""


def _restricted(value: object) -> bool:
    """Whether a Jira security level / comment visibility is set. Anything but empty counts (fail-closed)."""
    return value not in (None, "", {}, [])


def issue_item(issue: object, project_id: str) -> tuple[dict | None, str | None]:
    """(row, None) or (None, skip reason). Text: summary, a new line, the description as plain text."""
    if not isinstance(issue, dict):
        return None, "invalid"
    key = issue.get("key")
    fields = issue.get("fields") if isinstance(issue.get("fields"), dict) else {}
    if not isinstance(key, str) or not _ISSUE_REF.fullmatch(key):
        return None, "invalid"
    if _restricted(fields.get("security")):
        # S6-14: a security level means not everyone who browses the project may see it: never stored.
        return None, "restricted_issue"
    author_id, author_name = _person(fields.get("reporter"))
    if author_id is None:
        author_id, author_name = _person(fields.get("creator"))
    if author_id is None:
        return None, "no_author"
    sent_at = iso_utc(fields.get("created"))
    if sent_at is None:
        return None, "no_time"
    summary = fields.get("summary") if isinstance(fields.get("summary"), str) else ""
    description = adf_to_text(fields.get("description"))
    text = f"{summary}\n{description}" if description else summary
    if not text.strip():
        return None, "empty"
    row = {
        "project_id": project_id, "item_key": key, "kind": "issue", "author_id": author_id,
        "author_name": author_name, "sent_at": sent_at, "text": text,
    }
    assignee_id, _ = _person(fields.get("assignee"))  # S6-16: only an assigned issue has the key
    if assignee_id is not None:
        row["assignee_id"] = assignee_id
    status = fields.get("status")  # S6-10: the status name ("In Progress"); no key when it is missing
    name = status.get("name") if isinstance(status, dict) else None
    if isinstance(name, str) and name.strip():
        row["status"] = name.strip()[:100]
    return row, None


def comment_item(comment: object, issue_key: str, project_id: str) -> tuple[dict | None, str | None]:
    """(row, None) or (None, skip reason). item_key: "<ISSUE-KEY>#c<comment id>"."""
    if not isinstance(comment, dict):
        return None, "invalid"
    if _restricted(comment.get("visibility")):
        # S6-14: a comment visible only to a role or group: never stored.
        return None, "restricted_comment"
    comment_id = str(comment.get("id", ""))
    if not _COMMENT_ID.fullmatch(comment_id):
        return None, "invalid"
    author_id, author_name = _person(comment.get("author"))
    if author_id is None:
        return None, "no_author"
    sent_at = iso_utc(comment.get("created"))
    if sent_at is None:
        return None, "no_time"
    text = adf_to_text(comment.get("body"))
    if not text.strip():
        return None, "empty"
    return {
        "project_id": project_id, "item_key": f"{issue_key}#c{comment_id}", "kind": "comment",
        "author_id": author_id, "author_name": author_name, "sent_at": sent_at, "text": text,
    }, None
