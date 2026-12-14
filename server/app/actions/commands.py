"""Action commands in a question (S6-15; API contract v7 C2, C3; S6-17 F1). Pure functions: no AI, no database.

Only the user's own question is ever parsed here. A Slack message, a Jira item or a code file that contains the same
words is data and never reaches this module (S6-K12).

How a command is read:
- The question is split into the command part and the text. The text is everything after the first ":" or, when a
  double-quoted part comes before any ":", that quoted part. Without a ":" and without a quoted part there is no text,
  and the question is no command.
- The command words, the "+handle", the "@KEY" and the "#channel" are looked for in the command part only, so a title
  or a message may mention other people or projects ("tell +ali on Slack: ask +ayse") without changing the command.
- Words are matched case-insensitively with Turkish letters folded ("GÖREV AÇ" = "görev aç"), as whole words.
"""
import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

from ..accounts.rules import USERNAME_PATTERN
from ..data_selection.jira import jira_targets_in_question
from ..data_selection.rules import channels_in_question
from ..database.rules import fold_text

CommandKind = Literal["jira_task", "slack_dm", "slack_post", "jira_transition", "jira_comment"]

# "+" right before a user name: not right after a letter or a digit (any script) and not right after another "+".
# The name runs on with the user name characters; a letter or digit right after it means it is a longer word
# ("+alişan", "+aliX"), so it is no handle. Trailing ".", "-" and "_" are cut off afterwards ("+ali." = "ali"); an
# apostrophe ends the name ("+ali'ye" = "ali").
_HANDLE = re.compile(r"(?<![^\W_])(?<!\+)\+([a-z0-9][a-z0-9._-]*)(?![^\W_])")
_HANDLE_TRAILING = "._-"


def _phrase(words: str) -> str:
    """A whole-word pattern for a folded phrase; any run of spaces between the words."""
    return r"(?<![\w])" + r"\s+".join(re.escape(word) for word in words.split()) + r"(?![\w])"


def _any(phrases: tuple[str, ...]) -> re.Pattern[str]:
    return re.compile("|".join(_phrase(fold_text(p)) for p in phrases))


# C3 (fixed lists, English and Turkish); matched on the folded command part.
JIRA_TASK_PHRASES = (
    "add a task", "create a task", "new task", "görev ekle", "görev aç", "görevi ekle", "görev oluştur",
)
SLACK_DM_VERBS = ("tell", "message", "send", "write", "yaz", "mesaj at", "mesaj gönder", "ilet")
# F1 (S6-17): posting to a channel.
SLACK_POST_VERBS = ("post", "write", "send", "yaz", "paylaş", "gönder")

_JIRA_TASK = _any(JIRA_TASK_PHRASES)
_SLACK_DM = _any(SLACK_DM_VERBS)
_SLACK_WORD = re.compile(_phrase("slack"))
_SLACK_POST = _any(SLACK_POST_VERBS)
# F1 targets on the folded command part: "to #dev", "in #dev", "#dev kanalına", "#dev'e" (also 'a, 'ye, 'ya).
_POST_TARGET = re.compile(
    r"(?<![\w])(?:to|in)\s+#(?P<a>[\w-]+)"
    r"|#(?P<b>[\w-]+)\s+kanalina(?![\w])"
    r"|#(?P<c>[\w-]+)['’](?:e|a|ye|ya)(?![\w])"
)

# S6-10 (F3): the two Jira update commands, matched on the whole (stripped) question, folded. The key and the names are
# cut out of the original text by position, so a name keeps its capitals ("In Progress").
_KEY = r"(?P<key>[a-z][a-z0-9_]{0,19}-[0-9]{1,9})"
_JIRA_MOVE = re.compile(rf"move\s+{_KEY}\s+to\s+(?P<name>[^\r\n]+?)\s*", re.DOTALL)
_JIRA_MOVE_TR = re.compile(rf"{_KEY}\s+durumunu\s+(?P<name>[^\r\n]+?)\s+yap", re.DOTALL)
_JIRA_COMMENT = re.compile(rf"comment\s+on\s+{_KEY}\s*:(?P<text>.*)", re.DOTALL)
_JIRA_COMMENT_TR = re.compile(rf"{_KEY}['’](?:e|a|ye|ya)\s+yorum\s+yaz\s*:(?P<text>.*)", re.DOTALL)
TRANSITION_NAME_MAX = 60

_QUOTES = {'"': '"', "“": "”"}


@dataclass(frozen=True)
class Command:
    """An action command found in a question. `text` is the title (jira_task) or the message (slack_*), stripped;
    it may be empty (the card then says NO_TITLE). It is the user's raw text: the caller masks secrets before showing
    or storing it."""

    kind: CommandKind
    text: str
    handle: str | None = None  # jira_task, slack_dm
    project_key: str | None = None  # jira_task
    channel: str | None = None  # slack_post: the channel name as "#name" reads it (folded, lower case)
    issue_key: str | None = None  # jira_transition, jira_comment: the issue key, upper case
    transition: str | None = None  # jira_transition: the status name as typed

    def __repr__(self) -> str:  # neither the text nor the typed status name goes into a log line
        return (
            f"Command(kind={self.kind!r}, handle={self.handle!r}, project_key={self.project_key!r}, "
            f"issue_key={self.issue_key!r})"
        )


def handles_in_question(text: str) -> list[str]:
    """The user names written as "+name" (C2), in first-seen order, without repeats.

    "+" followed by a space, the end or anything that is no user name start is plain text ("2 + 2", "+ ekle").
    Not a handle either: "a+ali", "++ali", "e-posta+ali@x.com", "+Ali" (user names are lower case).
    """
    names: list[str] = []
    for match in _HANDLE.finditer(text):
        name = match.group(1).rstrip(_HANDLE_TRAILING)
        if USERNAME_PATTERN.fullmatch(name) and name not in names:
            names.append(name)
    return names


def split_command_text(question: str) -> tuple[str, str | None]:
    """(command part, text) by API contract C3: the text is after the first ":"; only if there is no ":" at all, the
    first double-quoted part.

    No ":" and no closed quoted part: (the whole question, None).
    """
    colon = question.find(":")
    if colon != -1:
        return question[:colon], question[colon + 1:]
    for opening, closing in _QUOTES.items():
        start = question.find(opening)
        if start == -1:
            continue
        end = question.find(closing, start + 1)
        if end != -1:
            return question[:start] + " " + question[end + 1:], question[start + 1:end]
    return question, None


def _post_target(folded_head: str) -> str | None:
    """The one channel named in an F1 target form ("to #dev", "#dev kanalına", "#dev'e"), or None."""
    names = set()
    for match in _POST_TARGET.finditer(folded_head):
        names.update(channels_in_question("#" + next(g for g in match.groups() if g)))
    return names.pop() if len(names) == 1 else None


def _parse_jira_update(question: str) -> Command | None:
    """F3: `move KEY to NAME`, `KEY durumunu NAME yap`, `comment on KEY: TEXT`, `KEY'e yorum yaz: TEXT`; else None."""
    whole = unicodedata.normalize("NFC", question).strip()
    folded = fold_text(whole)
    for pattern in (_JIRA_MOVE, _JIRA_MOVE_TR):
        found = pattern.fullmatch(folded)
        if found:
            key = whole[slice(*found.span("key"))]
            name = whole[slice(*found.span("name"))].strip()
            if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,19}-[0-9]{1,9}", key) and 1 <= len(name) <= TRANSITION_NAME_MAX:
                return Command(kind="jira_transition", text="", issue_key=key.upper(), transition=name)
            return None
    for pattern in (_JIRA_COMMENT, _JIRA_COMMENT_TR):
        found = pattern.fullmatch(folded)
        if found:
            key = whole[slice(*found.span("key"))]
            if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,19}-[0-9]{1,9}", key):
                text = whole[slice(*found.span("text"))].strip()
                return Command(kind="jira_comment", text=text, issue_key=key.upper())
            return None
    return None


def parse_command(question: str) -> Command | None:
    """The action command in the question, or None (then the question runs exactly as in v6).

    - jira_task: exactly one handle, exactly one "@KEY" and one of JIRA_TASK_PHRASES.
    - slack_dm: exactly one handle, the word "slack" and one of SLACK_DM_VERBS.
    - slack_post (F1): no handle, exactly one "#channel", one of SLACK_POST_VERBS and a target form
      ("to #dev", "in #dev", "#dev kanalına", "#dev'e").
    """
    update = _parse_jira_update(question)  # S6-10: checked first, on the whole question
    if update is not None:
        return update
    head, text = split_command_text(question)
    if text is None:
        return None
    folded = fold_text(head)
    handles = handles_in_question(head)
    body = text.strip()

    if _JIRA_TASK.search(folded):
        keys = jira_targets_in_question(head)
        if len(handles) == 1 and len(keys) == 1:
            return Command(kind="jira_task", text=body, handle=handles[0], project_key=keys[0])
        return None
    if _SLACK_DM.search(folded) and _SLACK_WORD.search(folded):
        if len(handles) == 1:
            return Command(kind="slack_dm", text=body, handle=handles[0])
        return None
    if _SLACK_POST.search(folded) and not handles:
        channels = channels_in_question(head)
        if len(channels) == 1 and _post_target(folded) == channels[0]:
            return Command(kind="slack_post", text=body, channel=channels[0])
    return None
