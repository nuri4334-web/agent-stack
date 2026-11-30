"""Connect Jira (S5-10; API contract C3): a person links their own Atlassian account with Atlassian's consent screen.

Atlassian OAuth 2.0 (3LO), scope `read:me` only. No web framework here; the time comes from the caller.
The access token (and a refresh token, if Atlassian sends one) is used once, in memory, to read the account id with
GET https://api.atlassian.com/me. It is never stored, logged or returned, and neither are the client secret, the code
and the state. Only an error type name is ever logged (never Atlassian's error text).

The account must be a user of our Jira site: it must be in `jira_users` (written by the Jira sync, S5-08).
"""
import logging
import sqlite3
from datetime import datetime
from typing import Literal
from urllib.parse import urlencode

import httpx

from .. import settings
from .oauth_state import consume_state, new_state

log = logging.getLogger("agentstack")

AUTHORIZE_URL = "https://auth.atlassian.com/authorize"
TOKEN_URL = "https://auth.atlassian.com/oauth/token"
ME_URL = "https://api.atlassian.com/me"
AUDIENCE = "api.atlassian.com"
SCOPE = "read:me"
HTTP_TIMEOUT_SECONDS = 10.0

STATE_INVALID = "STATE_INVALID"
PROVIDER_REFUSED = "PROVIDER_REFUSED"
UNKNOWN_ACCOUNT = "UNKNOWN_ACCOUNT"
ACCOUNT_TAKEN = "ACCOUNT_TAKEN"


class NotConfigured(Exception):
    """ATLASSIAN_CLIENT_ID or ATLASSIAN_CLIENT_SECRET is empty."""


class ProviderRefused(Exception):
    """Atlassian did not give a usable answer. Carries no message: Atlassian's text is never kept."""


def make_http_client() -> httpx.Client:
    """The HTTP client for the two Atlassian calls. Tests replace this function with a client on a fake transport."""
    return httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=False)


def is_configured() -> bool:
    return bool(settings.ATLASSIAN_CLIENT_ID and settings.ATLASSIAN_CLIENT_SECRET)


def start_connect(connection: sqlite3.Connection, person_id: int, now: datetime) -> str:
    """The Atlassian authorize address with a fresh state bound to the person. NotConfigured: nothing is written."""
    if not is_configured():
        raise NotConfigured()
    state = new_state(connection, person_id, "jira", now)
    query = urlencode({
        "audience": AUDIENCE,
        "client_id": settings.ATLASSIAN_CLIENT_ID,
        "scope": SCOPE,
        "redirect_uri": settings.ATLASSIAN_REDIRECT_URI,
        "state": state,
        "response_type": "code",
        "prompt": "consent",
    })
    return f"{AUTHORIZE_URL}?{query}"


def _json_object(response: httpx.Response) -> dict:
    if response.status_code != 200:
        raise ProviderRefused()
    try:
        body = response.json()
    except ValueError:
        raise ProviderRefused() from None
    if not isinstance(body, dict):
        raise ProviderRefused()
    return body


def _text(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ProviderRefused()
    return value.strip()


def read_atlassian_account_id(code: str) -> str:
    """The Atlassian account id for the code. ProviderRefused for any network or answer problem."""
    try:
        with make_http_client() as client:
            token_answer = _json_object(client.post(TOKEN_URL, json={
                "grant_type": "authorization_code",
                "client_id": settings.ATLASSIAN_CLIENT_ID,
                "client_secret": settings.ATLASSIAN_CLIENT_SECRET,
                "code": code,
                "redirect_uri": settings.ATLASSIAN_REDIRECT_URI,
            }))
            access_token = _text(token_answer.get("access_token"))
            me = _json_object(client.get(
                ME_URL, headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"},
            ))
            return _text(me.get("account_id"))
    except ProviderRefused:
        raise
    except httpx.HTTPError as error:
        log.error("connect_jira: provider call failed (%s)", type(error).__name__)
        raise ProviderRefused() from None


def link_jira_account(
    connection: sqlite3.Connection,
    person_id: int,
    account_id: str,
    now: datetime,
    link_method: Literal["self", "admin"] = "self",
) -> str | None:
    """None when linked, else UNKNOWN_ACCOUNT or ACCOUNT_TAKEN (nothing is written then).

    The account must be in jira_users. The person's old Jira link (only theirs) is replaced by the new one in one
    transaction; the Slack link is never touched. The same person linking the same account again succeeds.
    """
    if not isinstance(account_id, str) or not account_id.strip():
        return UNKNOWN_ACCOUNT
    if connection.execute("SELECT 1 FROM jira_users WHERE account_id = ?", (account_id,)).fetchone() is None:
        return UNKNOWN_ACCOUNT
    try:
        connection.execute("BEGIN IMMEDIATE")
        owner = connection.execute(
            "SELECT person_id FROM linked_accounts WHERE source = 'jira' AND source_account_id = ?",
            (account_id,),
        ).fetchone()
        if owner is not None and owner[0] != person_id:
            connection.rollback()
            return ACCOUNT_TAKEN
        connection.execute("DELETE FROM linked_accounts WHERE person_id = ? AND source = 'jira'", (person_id,))
        connection.execute(
            "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
            "VALUES (?, 'jira', ?, ?, ?)",
            (person_id, account_id, link_method, now.isoformat()),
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
    """None on success, else the connect_error code. Order: session, state, user answer, Atlassian calls, rules."""
    if person_id is None:
        return STATE_INVALID
    if not consume_state(connection, state, "jira", person_id, now):
        return STATE_INVALID
    if error or not isinstance(code, str) or not code.strip():
        return PROVIDER_REFUSED
    try:
        account_id = read_atlassian_account_id(code)
    except ProviderRefused:
        return PROVIDER_REFUSED
    return link_jira_account(connection, person_id, account_id, now)
