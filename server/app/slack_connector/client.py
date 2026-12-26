"""Slack client (S1-04): Web API call, 429 wait and pagination.

The token lives only in the Authorization header; it never goes into the URL, a log, the screen or an error message.
Tests never go to real Slack: the flow uses the SlackClient interface and tests give a fake.

S6-17: the only two ways to write are `send_dm` (a direct message to a person: the channel is always the "D..." one
that conversations.open gives back, never a channel id from outside) and `post_to_channel` (a "C..."/"G..." channel id
the approved action carries). Both send the text as a JSON body (never in the URL) with link previews off.
"""
import re
from collections.abc import Callable
from typing import Protocol

import httpx

from .transform import sanitize_error_code

SLACK_API_URL = "https://slack.com/api/"
TIMEOUT_SECONDS = 30.0

# 429 (too many requests): wait used when Retry-After is missing or invalid, and the upper limit of one wait.
DEFAULT_WAIT_SECONDS = 5.0
MAX_WAIT_SECONDS = 120.0

# Against an endless loop: at most this many pages are read in one list.
MAX_PAGES = 1000


class SlackError(Exception):
    """A Slack call failed. Carries only the sanitized error code (e.g. "not_in_channel")."""

    def __init__(self, code: object):
        self.code = sanitize_error_code(code)
        super().__init__(self.code)

    def __str__(self) -> str:
        return self.code


class SlackClient(Protocol):
    def call(self, endpoint: str, params: dict[str, str]) -> dict:
        """Calls one Slack endpoint and returns the JSON body; SlackError on error."""
        ...


def _wait_seconds(retry_after: str | None) -> float:
    try:
        seconds = int(retry_after)
    except (TypeError, ValueError):
        return DEFAULT_WAIT_SECONDS
    if seconds < 0:
        return DEFAULT_WAIT_SECONDS
    return float(min(seconds, MAX_WAIT_SECONDS))


class HttpxSlackClient:
    """Real Slack client with httpx. On 429 it waits for Retry-After and repeats the same request."""

    def __init__(
        self,
        token: str,
        sleep: Callable[[float], None],
        *,
        max_attempts: int = 5,
        transport: httpx.BaseTransport | None = None,
    ):
        self._sleep = sleep
        self._max_attempts = max_attempts
        self._http = httpx.Client(
            base_url=SLACK_API_URL,
            headers={"Authorization": f"Bearer {token}"},
            timeout=TIMEOUT_SECONDS,
            transport=transport,
        )

    def __repr__(self) -> str:
        return "HttpxSlackClient(token=<secret>)"

    def call(self, endpoint: str, params: dict[str, str]) -> dict:
        for attempt in range(1, self._max_attempts + 1):
            try:
                response = self._http.get(endpoint, params=params)
            except httpx.HTTPError:
                # The original exception is not chained: it may contain request details.
                raise SlackError("connection_error") from None
            if response.status_code == 429:
                if attempt == self._max_attempts:
                    break
                self._sleep(_wait_seconds(response.headers.get("Retry-After")))
                continue
            if response.status_code != 200:
                raise SlackError(f"http_{response.status_code}")
            try:
                body = response.json()
            except ValueError:
                raise SlackError("invalid_response") from None
            if not isinstance(body, dict):
                raise SlackError("invalid_response")
            if body.get("ok") is not True:
                raise SlackError(body.get("error"))
            return body
        raise SlackError("ratelimited")

    def post(self, endpoint: str, body: dict) -> dict:
        """Calls one Slack write endpoint with a JSON body (S6-17); the same 429 wait and errors as `call`."""
        for attempt in range(1, self._max_attempts + 1):
            try:
                response = self._http.post(endpoint, json=body)
            except httpx.HTTPError:
                raise SlackError("connection_error") from None
            if response.status_code == 429:
                if attempt == self._max_attempts:
                    break
                self._sleep(_wait_seconds(response.headers.get("Retry-After")))
                continue
            if response.status_code != 200:
                raise SlackError(f"http_{response.status_code}")
            try:
                answer = response.json()
            except ValueError:
                raise SlackError("invalid_response") from None
            if not isinstance(answer, dict):
                raise SlackError("invalid_response")
            if answer.get("ok") is not True:
                raise SlackError(answer.get("error"))
            return answer
        raise SlackError("ratelimited")

    def close(self) -> None:
        self._http.close()


def paginate(client: SlackClient, endpoint: str, params: dict[str, str], field: str, *,
             complete: bool = False) -> list:
    """Reads all pages of a list (until next_cursor ends) and joins the "field" lists."""
    items: list = []
    cursor = ""
    for _ in range(MAX_PAGES):
        request = dict(params)
        if cursor:
            request["cursor"] = cursor
        body = client.call(endpoint, request)
        page = body.get(field)
        if not isinstance(page, list):
            raise SlackError("invalid_response")
        items.extend(page)
        metadata = body.get("response_metadata")
        cursor = metadata.get("next_cursor") if isinstance(metadata, dict) else ""
        if not cursor or not isinstance(cursor, str):
            if complete and body.get("has_more") is True:  # more pages exist but cannot be asked for
                raise SlackError("incomplete_response")
            return items
    raise SlackError("page_limit")


# --- S6-17: the only two writes ---------------------------------------------------------------------------------------

class SlackWriter(Protocol):
    def post(self, endpoint: str, body: dict) -> dict:
        """Calls one Slack write endpoint with a JSON body; SlackError on error."""
        ...


_SLACK_USER_ID = re.compile(r"[UW][A-Z0-9]{2,31}")
_CHANNEL_ID = re.compile(r"[CG][A-Z0-9]{2,31}")
_DM_CHANNEL_ID = re.compile(r"D[A-Z0-9]{2,31}")
_TS = re.compile(r"[0-9]{10}\.[0-9]{6}")


def escape_text(text: str) -> str:
    """Slack's escaping for message text: &, <, > -> &amp;, &lt;, &gt; (& first).

    Without it `<!channel>`, `<!here>` or `<@U...>` in the approved text would notify people, and `<url|label>` would
    turn into a link with other words. Slack then shows exactly the text the card showed.
    """
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _message_ts(answer: dict) -> str:
    ts = answer.get("ts")
    if not isinstance(ts, str) or not _TS.fullmatch(ts):
        raise SlackError("invalid_response")
    return ts


def send_dm(client: SlackWriter, user_id: str, text: str) -> str:
    """Sends `text` as a direct message to the Slack user and returns the message ts.

    conversations.open gives the direct message channel; only a "D..." id is accepted (a "C..." or "G..." answer ->
    SlackError, nothing is sent). There is no channel parameter: this function cannot write to a channel.
    """
    if not isinstance(user_id, str) or not _SLACK_USER_ID.fullmatch(user_id):
        raise SlackError("invalid_user")
    opened = client.post("conversations.open", {"users": user_id})
    channel = opened.get("channel") if isinstance(opened, dict) else None
    channel_id = channel.get("id") if isinstance(channel, dict) else None
    if not isinstance(channel_id, str) or not _DM_CHANNEL_ID.fullmatch(channel_id):
        raise SlackError("not_a_direct_message")
    return _message_ts(client.post("chat.postMessage", {
        "channel": channel_id, "text": escape_text(text), "unfurl_links": False, "unfurl_media": False,
    }))


def post_to_channel(client: SlackWriter, channel_id: str, text: str) -> str:
    """Posts `text` to a channel ("C..." or "G..." only; anything else -> SlackError, nothing is sent) -> the ts.

    Slack's not_in_channel (the bot is not in the channel) is a SlackError like any other error.
    """
    if not isinstance(channel_id, str) or not _CHANNEL_ID.fullmatch(channel_id):
        raise SlackError("not_a_channel")
    return _message_ts(client.post("chat.postMessage", {
        "channel": channel_id, "text": escape_text(text), "unfurl_links": False, "unfurl_media": False,
    }))
