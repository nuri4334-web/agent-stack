"""The `slack_post` executor (S6-17, API contract v7 F1): posts the approved message to a channel.

- recheck: checks.recheck_slack_post, by channel **id**: allowed in the table and by the settings now (BLOCKED_CHANNELS
  always wins), the asker's Slack account a member, no secret in the text.
- execute: slack_connector.client.post_to_channel: one chat.postMessage to that "C..."/"G..." id with the exact text
  of the payload, escaped (&, <, >), link previews off. Slack's not_in_channel (the bot was not invited) is a target error.
Result: the message ts, no link.
"""
import sqlite3
from collections.abc import Callable

from ..accounts.rules import SignedInPerson
from ..slack_connector.client import SlackError, SlackWriter, post_to_channel
from . import checks
from .registry import ActionResult, TargetError
from .slack_dm import _close, make_client
from .store import ActionRow


class SlackPostExecutor:
    kind = "slack_post"

    def __init__(self, client_factory: Callable[[], SlackWriter] | None = None):
        self._client_factory = client_factory

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        return checks.recheck_slack_post(conn, action.payload, approver)

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        channel_id, text = action.payload.get("channel_id"), action.payload.get("text")
        if not isinstance(channel_id, str) or not isinstance(text, str):
            raise TargetError("invalid_payload")
        client = (self._client_factory or make_client)()
        try:
            ts = post_to_channel(client, channel_id, text)
        except SlackError as error:
            raise TargetError(error.code) from None
        finally:
            _close(client)
        return ActionResult(ref=ts, url=None)
