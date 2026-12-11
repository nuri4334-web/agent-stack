"""Connect GitHub (S6-02; API contract C3): a person links their own GitHub account with GitHub's consent screen.

A classic OAuth App with no scope: it can only read who the person is. No web framework here; the time comes from the
caller. The access token is used once, in memory, to read the user id with GET https://api.github.com/user. It is
never stored, logged or returned, and neither are the client secret, the code and the state. Only an error type name
is ever logged (never GitHub's error text).

The account must be known to us: it must be in `github_users` (written by the GitHub sync from the collaborator lists).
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

AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
TOKEN_URL = "https://github.com/login/oauth/access_token"
USER_URL = "https://api.github.com/user"
HTTP_TIMEOUT_SECONDS = 10.0

STATE_INVALID = "STATE_INVALID"
PROVIDER_REFUSED = "PROVIDER_REFUSED"
UNKNOWN_ACCOUNT = "UNKNOWN_ACCOUNT"
ACCOUNT_TAKEN = "ACCOUNT_TAKEN"


class NotConfigured(Exception):
    """GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is empty."""


class ProviderRefused(Exception):
    """GitHub did not give a usable answer. Carries no message: GitHub's text is never kept."""


def make_http_client() -> httpx.Client:
    """The HTTP client for the two GitHub calls. Tests replace this function with a client on a fake transport."""
    return httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=False)


def is_configured() -> bool:
    return bool(settings.GITHUB_CLIENT_ID and settings.GITHUB_CLIENT_SECRET)


def start_connect(connection: sqlite3.Connection, person_id: int, now: datetime) -> str:
    """The GitHub authorize address with a fresh state bound to the person. NotConfigured: nothing is written."""
    if not is_configured():
        raise NotConfigured()
    state = new_state(connection, person_id, "github", now)
    query = urlencode({
        "client_id": settings.GITHUB_CLIENT_ID,
        "redirect_uri": settings.GITHUB_REDIRECT_URI,
        "state": state,
        "allow_signup": "false",
    })  # no scope: the token can read nothing but the user id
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


def read_github_user_id(code: str) -> str:
    """The GitHub user id (digits) for the code. ProviderRefused for any network or answer problem."""
    try:
        with make_http_client() as client:
            token_answer = _json_object(client.post(
                TOKEN_URL,
                data={
                    "client_id": settings.GITHUB_CLIENT_ID,
                    "client_secret": settings.GITHUB_CLIENT_SECRET,
                    "code": code,
                    "redirect_uri": settings.GITHUB_REDIRECT_URI,
                },
                headers={"Accept": "application/json"},
            ))
            access_token = token_answer.get("access_token")  # GitHub answers 200 with "error" when it refuses
            if not isinstance(access_token, str) or not access_token.strip():
                raise ProviderRefused()
            user = _json_object(client.get(
                USER_URL,
                headers={
                    "Authorization": f"Bearer {access_token.strip()}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            ))
            user_id = user.get("id")
            if not isinstance(user_id, int) or isinstance(user_id, bool) or user_id <= 0:
                raise ProviderRefused()
            return str(user_id)
    except ProviderRefused:
        raise
    except httpx.HTTPError as error:
        log.error("connect_github: provider call failed (%s)", type(error).__name__)
        raise ProviderRefused() from None


def link_github_account(
    connection: sqlite3.Connection,
    person_id: int,
    github_id: str,
    now: datetime,
    link_method: Literal["self", "admin"] = "self",
) -> str | None:
    """None when linked, else UNKNOWN_ACCOUNT or ACCOUNT_TAKEN (nothing is written then).

    The id must be digits and in github_users. The person's old GitHub link (only theirs) is replaced by the new one in
    one transaction; the Slack and Jira links are never touched. The same person linking the same account again succeeds.
    """
    if not isinstance(github_id, str) or not github_id.isascii() or not github_id.isdigit():
        return UNKNOWN_ACCOUNT
    if connection.execute("SELECT 1 FROM github_users WHERE github_id = ?", (github_id,)).fetchone() is None:
        return UNKNOWN_ACCOUNT
    try:
        connection.execute("BEGIN IMMEDIATE")
        owner = connection.execute(
            "SELECT person_id FROM linked_accounts WHERE source = 'github' AND source_account_id = ?",
            (github_id,),
        ).fetchone()
        if owner is not None and owner[0] != person_id:
            connection.rollback()
            return ACCOUNT_TAKEN
        connection.execute("DELETE FROM linked_accounts WHERE person_id = ? AND source = 'github'", (person_id,))
        connection.execute(
            "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
            "VALUES (?, 'github', ?, ?, ?)",
            (person_id, github_id, link_method, now.isoformat()),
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
    """None on success, else the connect_error code. Order: session, state, user answer, GitHub calls, rules."""
    if person_id is None:
        return STATE_INVALID
    if not consume_state(connection, state, "github", person_id, now):
        return STATE_INVALID
    if error or not isinstance(code, str) or not code.strip():
        return PROVIDER_REFUSED
    try:
        github_id = read_github_user_id(code)
    except ProviderRefused:
        return PROVIDER_REFUSED
    return link_github_account(connection, person_id, github_id, now)
