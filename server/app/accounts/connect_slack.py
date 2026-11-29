"""Connect Slack (S5-03; API contract 9f): a person links their own Slack account with Slack's OpenID screen.

No web framework here; the time comes from the caller. The access token Slack returns is used once, in memory, to read
the Slack user id and team id. It is never stored, logged or returned, and neither are the client secret, the code and
the state. Only an error type name is ever logged (never Slack's error text).
"""
import logging
import secrets
import sqlite3
from datetime import datetime
from urllib.parse import urlencode

import httpx

from .. import settings
from .oauth_state import consume_state, new_state

log = logging.getLogger("agentstack")

AUTHORIZE_URL = "https://slack.com/openid/connect/authorize"
TOKEN_URL = "https://slack.com/api/openid.connect.token"
USERINFO_URL = "https://slack.com/api/openid.connect.userInfo"
HTTP_TIMEOUT_SECONDS = 10.0

STATE_INVALID = "STATE_INVALID"
PROVIDER_REFUSED = "PROVIDER_REFUSED"
WRONG_WORKSPACE = "WRONG_WORKSPACE"
UNKNOWN_ACCOUNT = "UNKNOWN_ACCOUNT"
ACCOUNT_TAKEN = "ACCOUNT_TAKEN"


class NotConfigured(Exception):
    """SLACK_CLIENT_ID, SLACK_CLIENT_SECRET or SLACK_TEAM_ID is empty."""


class ProviderRefused(Exception):
    """Slack did not give a usable answer. Carries no message: Slack's text is never kept."""


def make_http_client() -> httpx.Client:
    """The HTTP client for the two Slack calls. Tests replace this function with a client on a fake transport."""
    return httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=False)


def is_configured() -> bool:
    return bool(settings.SLACK_CLIENT_ID and settings.SLACK_CLIENT_SECRET and settings.SLACK_TEAM_ID)


def start_connect(connection: sqlite3.Connection, person_id: int, now: datetime) -> str:
    """The Slack authorize address with a fresh state bound to the person. NotConfigured: nothing is written."""
    if not is_configured():
        raise NotConfigured()
    state = new_state(connection, person_id, "slack", now)
    query = urlencode({
        "response_type": "code",
        "scope": "openid profile",
        "client_id": settings.SLACK_CLIENT_ID,
        "state": state,
        "team": settings.SLACK_TEAM_ID,
        "redirect_uri": settings.SLACK_REDIRECT_URI,
        "nonce": secrets.token_urlsafe(32),  # a parameter only; the id_token is never used or checked
    })
    return f"{AUTHORIZE_URL}?{query}"


def _json_object(response: httpx.Response) -> dict:
    try:
        body = response.json()
    except ValueError:
        raise ProviderRefused() from None
    if response.status_code != 200 or not isinstance(body, dict) or body.get("ok") is not True:
        raise ProviderRefused()
    return body


def _text(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ProviderRefused()
    return value


def read_slack_identity(code: str) -> tuple[str, str]:
    """(Slack user id, Slack team id) for the code. ProviderRefused for any network or answer problem."""
    try:
        with make_http_client() as client:
            token_answer = _json_object(client.post(TOKEN_URL, data={
                "client_id": settings.SLACK_CLIENT_ID,
                "client_secret": settings.SLACK_CLIENT_SECRET,
                "code": code,
                "redirect_uri": settings.SLACK_REDIRECT_URI,
            }))
            access_token = _text(token_answer.get("access_token"))
            info = _json_object(client.get(USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"}))
            return _text(info.get("https://slack.com/user_id")), _text(info.get("https://slack.com/team_id"))
    except ProviderRefused:
        raise
    except httpx.HTTPError as error:
        log.error("connect_slack: provider call failed (%s)", type(error).__name__)
        raise ProviderRefused() from None


def link_slack_account(connection: sqlite3.Connection, person_id: int, slack_user_id: str, now: datetime) -> str | None:
    """None when linked, else UNKNOWN_ACCOUNT or ACCOUNT_TAKEN (nothing is written then).

    The person's old Slack link (only theirs) is replaced by the new one in one transaction.
    The same person linking the same account again succeeds.
    """
    user = connection.execute("SELECT is_bot FROM slack_users WHERE slack_id = ?", (slack_user_id,)).fetchone()
    if user is None or user[0]:
        return UNKNOWN_ACCOUNT
    try:
        connection.execute("BEGIN IMMEDIATE")
        owner = connection.execute(
            "SELECT person_id FROM linked_accounts WHERE source = 'slack' AND source_account_id = ?",
            (slack_user_id,),
        ).fetchone()
        if owner is not None and owner[0] != person_id:
            connection.rollback()
            return ACCOUNT_TAKEN
        connection.execute("DELETE FROM linked_accounts WHERE person_id = ? AND source = 'slack'", (person_id,))
        connection.execute(
            "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
            "VALUES (?, 'slack', ?, 'self', ?)",
            (person_id, slack_user_id, now.isoformat()),
        )
        connection.commit()
    except sqlite3.IntegrityError:
        connection.rollback()  # the delete is undone too: the old link stays
        return ACCOUNT_TAKEN
    except Exception:
        if connection.in_transaction:
            connection.rollback()
        raise
    return None


def finish_callback(
    connection: sqlite3.Connection, person_id: int | None, state: object, code: object, error: object, now: datetime,
) -> str | None:
    """None on success, else the connect_error code. Order: session, state, user answer, Slack calls, rules."""
    if person_id is None:
        return STATE_INVALID
    if not consume_state(connection, state, "slack", person_id, now):
        return STATE_INVALID
    if error or not isinstance(code, str) or not code.strip():
        return PROVIDER_REFUSED
    try:
        user_id, team_id = read_slack_identity(code)
    except ProviderRefused:
        return PROVIDER_REFUSED
    if team_id != settings.SLACK_TEAM_ID:
        return WRONG_WORKSPACE
    return link_slack_account(connection, person_id, user_id, now)
