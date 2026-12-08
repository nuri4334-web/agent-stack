"""The `slack_dm` executor (S6-17; API contract v7 C8): sends the approved direct message.

- recheck: checks.recheck_slack_dm (the asker's and the recipient's Slack links, the recipient active and still linked
  to the same Slack account, no secret in the text).
- execute: slack_connector.client.send_dm: conversations.open with the recipient's Slack id, then one
  chat.postMessage to the "D..." channel it gives back, with the exact text of the payload ("Message from <username>
  via Agent Stack: ..."), escaped (&, <, >), link previews off. Result: the message ts, no link.
The bot needs the scopes chat:write and im:write (server/README.md, "Slack bot scopes").
"""
import sqlite3
import time
from collections.abc import Callable

from .. import settings
from ..accounts.rules import SignedInPerson
from ..slack_connector.client import HttpxSlackClient, SlackError, SlackWriter, send_dm
from . import checks
from .registry import ActionResult, TargetError
from .store import ActionRow


def make_client() -> SlackWriter:
    """The real Slack client with the bot token (only in the Authorization header)."""
    if not settings.SLACK_BOT_TOKEN:
        raise TargetError("not_configured")
    return HttpxSlackClient(settings.SLACK_BOT_TOKEN, time.sleep, max_attempts=3)


def _close(client: object) -> None:
    close = getattr(client, "close", None)
    if close:
        close()


class SlackDmExecutor:
    kind = "slack_dm"

    def __init__(self, client_factory: Callable[[], SlackWriter] | None = None):
        self._client_factory = client_factory

    def recheck(self, conn: sqlite3.Connection, action: ActionRow, approver: SignedInPerson) -> str | None:
        return checks.recheck_slack_dm(conn, action.payload, approver)

    def execute(self, conn: sqlite3.Connection, action: ActionRow) -> ActionResult:
        user_id, text = action.payload.get("recipient_slack_id"), action.payload.get("text")
        if not isinstance(user_id, str) or not isinstance(text, str):
            raise TargetError("invalid_payload")
        client = (self._client_factory or make_client)()
        try:
            ts = send_dm(client, user_id, text)
        except SlackError as error:
            raise TargetError(error.code) from None
        finally:
            _close(client)
        return ActionResult(ref=ts, url=None)
