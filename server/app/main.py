"""Server entry point. Run in the server folder: `uvicorn app.main:app --reload`"""
import logging
import re
import sqlite3
import time
from collections.abc import Iterator
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import ValidationError


from .accounts.login import attempt_login, end_session
from .accounts.rules import SESSION_LIFETIME, SignedInPerson, is_session_token
from .accounts.sessions import resolve_session
from .ai import AIError
from .audit.log import list_events
from .audit.rules import parse_event_limit
from . import settings, gateway
from .data_selection.selection import person_channel_names
from .database.masked_texts import read_masked_texts
from .database.schema import connect, create_tables
from .filters.detector_check import is_ready
from .schemas import (
    AuditEventList, ErrorResponse, AskResponse, AskRequest, LoginRequest, MaskedTextList, PersonResponse,
)


log = logging.getLogger("agentstack")

SESSION_COOKIE = "agentstack_session"

# An exact origin: http:// or https://, a host name and an optional port; no path, no trailing "/".
ORIGIN_FORMAT = re.compile(r"https?://[a-z0-9.-]+(:[0-9]{1,5})?")
ORIGIN_ERROR = (
    "FRONTEND_ORIGINS must list exact origins like http://localhost:5173 (no path, no trailing slash); "
    "'*' and 'null' are not allowed."
)


def cors_options(origins: list[str]) -> dict[str, object]:
    """CORS settings for the frontend (API contract v3). An empty list is valid: no browser access.

    The session cookie is sent, so a wildcard or 'null' origin would let any site send requests with it.
    """
    if any(not ORIGIN_FORMAT.fullmatch(origin) for origin in origins):
        raise ValueError(ORIGIN_ERROR)
    return {
        "allow_origins": list(origins),
        "allow_credentials": True,
        "allow_methods": ["GET", "POST"],
        "allow_headers": ["Content-Type"],
        "expose_headers": ["Retry-After"],
    }


@asynccontextmanager
async def lifespan(application: FastAPI):
    ready = is_ready()
    log.info("detector ready" if ready else "detector not available")
    # S5-11: scheduler start/stop (SYNC_INTERVAL_MINUTES = 0: no loop; sync_scheduler is imported in the S5-11 block)
    scheduler = sync_scheduler.Scheduler(settings.SYNC_INTERVAL_MINUTES)
    scheduler.start()
    application.state.sync_scheduler = scheduler
    try:
        yield
    finally:
        scheduler.stop()
        sync_scheduler.stop_follow_ups()  # S7-03


app = FastAPI(title="Agent Stack", version="0.1.0", lifespan=lifespan)

app.add_middleware(CORSMiddleware, **cors_options(settings.FRONTEND_ORIGINS))


def error_response(status_code: int, code: str, message: str) -> JSONResponse:
    body = ErrorResponse(error={"code": code, "message": message})
    return JSONResponse(status_code=status_code, content=body.model_dump())


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


@contextmanager
def _database() -> Iterator[sqlite3.Connection]:
    # Every request opens its own connection (FastAPI requests run in separate threads).
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        yield connection
    finally:
        connection.close()


def _client_ip(request: Request) -> str:
    # The address of the connection; proxy headers such as X-Forwarded-For can be forged and are not read.
    return request.client.host if request.client else "unknown"


class NotSignedIn(Exception):
    """No valid session: no session, an expired session or an inactive account."""


class Forbidden(Exception):
    """A valid session of an active account, but the role is not allowed. Admin endpoints only."""


def current_person(request: Request) -> SignedInPerson:
    """The single way to find who is calling: the session cookie, checked again on every request."""
    token = request.cookies.get(SESSION_COOKIE)
    if not is_session_token(token):
        raise NotSignedIn()
    with _database() as connection:
        person = resolve_session(connection, token, _utc_now())
    if person is None:
        raise NotSignedIn()
    return person


def ask_person(request: Request) -> SignedInPerson:
    """current_person for /api/ask: a refused question also leaves an audit event (limited; the answer stays 401)."""
    start = time.perf_counter()
    try:
        return current_person(request)
    except NotSignedIn:
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        gateway.record_unauthenticated_ask(_client_ip(request), _utc_now(), duration_ms)
        raise


def current_admin(person: SignedInPerson = Depends(current_person)) -> SignedInPerson:
    """Checked on every request by the endpoint itself: only the role "admin" passes, any other value is refused."""
    if person.role != "admin":
        raise Forbidden()
    return person


def read_event_limit(request: Request) -> int:
    """Reads `limit` itself: a whole number with digits only (FastAPI's int would accept "5.0" and "+5").

    So this dependency must come after current_admin in the endpoint: the session and the role are checked first.
    """
    try:
        return parse_event_limit(request.query_params.getlist("limit"))
    except ValueError:
        raise RequestValidationError([]) from None


async def read_ask_body(request: Request) -> AskRequest:
    """Reads the body of /api/ask itself, because FastAPI parses a body parameter before any dependency.

    So this dependency must come after current_person in the endpoint: without a session the answer
    is 401 for every body, also for broken JSON (API contract 8).
    """
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type != "application/json":
        raise RequestValidationError([])
    try:
        return AskRequest.model_validate_json(await request.body())
    except ValidationError:
        raise RequestValidationError([]) from None


def _person_response(person: SignedInPerson) -> PersonResponse:
    return PersonResponse(
        username=person.username,
        name=person.display_name,
        role=person.role,
        slack_linked=person.slack_user_id is not None,
        jira_linked=person.jira_account_id is not None,
        github_linked=person.github_account_id is not None,
    )


@app.exception_handler(NotSignedIn)
async def handle_not_signed_in(_: Request, __: NotSignedIn):
    return error_response(401, "UNAUTHENTICATED", "Please sign in.")


@app.exception_handler(Forbidden)
async def handle_forbidden(_: Request, __: Forbidden):
    return error_response(403, "FORBIDDEN", "You don't have permission for this page.")


@app.exception_handler(AIError)
async def handle_ai_error(_: Request, exc: AIError):
    if exc.code == "TIMEOUT":
        return error_response(504, "TIMEOUT", exc.message)
    return error_response(502, "PROVIDER_ERROR", exc.message)


@app.exception_handler(gateway.SecurityCheckUnavailable)
async def handle_security_check_unavailable(_: Request, __: gateway.SecurityCheckUnavailable):
    return error_response(
        503, "SECURITY_CHECK_UNAVAILABLE",
        "The security check is not available right now. Please tell the administrator.",
    )


@app.exception_handler(RequestValidationError)
async def handle_invalid_request(_: Request, __: RequestValidationError):
    return error_response(422, "INVALID_REQUEST", "Invalid request format. See the API contract.")


@app.exception_handler(Exception)
async def handle_unexpected_error(_: Request, exc: Exception):
    # We do not log the request content: it may contain company data.
    log.error("Unexpected error: %s", type(exc).__name__)
    return error_response(500, "SERVER_ERROR", "An unexpected server error occurred.")


@app.get("/health")
def health():
    return {"status": "up"}


@app.post(
    "/api/auth/login",
    response_model=PersonResponse,
    responses={
        401: {"model": ErrorResponse}, 422: {"model": ErrorResponse},
        429: {"model": ErrorResponse}, 500: {"model": ErrorResponse},
    },
)
def login(body: LoginRequest, request: Request, response: Response):
    with _database() as connection:
        result = attempt_login(connection, body.username, body.password, _client_ip(request), _utc_now())
    if result.retry_after is not None:
        limited = error_response(429, "TOO_MANY_ATTEMPTS", "Too many login attempts. Try again later.")
        limited.headers["Retry-After"] = str(result.retry_after)
        return limited
    if result.person is None:
        return error_response(401, "INVALID_CREDENTIALS", "Username or password is incorrect.")
    response.set_cookie(
        SESSION_COOKIE, result.token, max_age=int(SESSION_LIFETIME.total_seconds()), path="/",
        secure=settings.SESSION_COOKIE_SECURE, httponly=True, samesite="lax",
    )
    return _person_response(result.person)


@app.post("/api/auth/logout", status_code=204, response_class=Response, responses={500: {"model": ErrorResponse}})
def logout(request: Request):
    token = request.cookies.get(SESSION_COOKIE)
    if is_session_token(token):
        with _database() as connection:
            end_session(connection, token, _utc_now())
    response = Response(status_code=204)
    response.delete_cookie(
        SESSION_COOKIE, path="/", secure=settings.SESSION_COOKIE_SECURE, httponly=True, samesite="lax",
    )
    return response


@app.get(
    "/api/auth/me",
    response_model=PersonResponse,
    responses={401: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def me(person: SignedInPerson = Depends(current_person)) -> PersonResponse:
    return _person_response(person)


@app.post(
    "/api/ask",
    response_model=AskResponse,
    responses={401: {"model": ErrorResponse}, 422: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
    # The body is read by read_ask_body, so its format is written here for the documentation.
    openapi_extra={"requestBody": {
        "required": True,
        "content": {"application/json": {"schema": AskRequest.model_json_schema()}},
    }},
)
def ask(
    person: SignedInPerson = Depends(ask_person),  # first: a request without a session never reaches the body
    body: AskRequest = Depends(read_ask_body),
) -> AskResponse:
    return gateway.handle_question(question=body.question, person=person)


@app.get(
    "/api/admin/events",
    response_model=AuditEventList,
    responses={
        401: {"model": ErrorResponse}, 403: {"model": ErrorResponse},
        422: {"model": ErrorResponse}, 500: {"model": ErrorResponse},
    },
)
def admin_events(
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the limit
    limit: int = Depends(read_event_limit),
) -> AuditEventList:
    with _database() as connection:
        return AuditEventList(events=list_events(connection, limit))


@app.get(
    "/api/admin/masked-texts",
    response_model=MaskedTextList,
    responses={
        401: {"model": ErrorResponse}, 403: {"model": ErrorResponse},
        422: {"model": ErrorResponse}, 500: {"model": ErrorResponse},
    },
)
def admin_masked_texts(
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the limit
    limit: int = Depends(read_event_limit),
) -> MaskedTextList:
    with _database() as connection:
        return MaskedTextList(items=read_masked_texts(connection, limit=limit))


@app.get("/api/channels", responses={401: {"model": ErrorResponse}, 500: {"model": ErrorResponse}})
def channels(person: SignedInPerson = Depends(current_person)) -> dict:
    # current_person, not ask_person: this endpoint writes no audit event, not even on 401 (API contract 9a).
    with _database() as connection:
        names = person_channel_names(connection, person.slack_user_id)
    return {"channels": [{"name": name} for name in names]}


# --- S5-02 invites/people/summary ---

from .accounts import invites as invite_rules  # noqa: E402  (S5-02 block: imports stay here, the file head is unchanged)
from .audit import screen_data, summary as audit_summary  # noqa: E402
from .audit.rules import parse_bounded_int  # noqa: E402
from .schemas import (  # noqa: E402
    AiCallListResponse, FlaggedList, InviteAcceptRequest, InviteCreateRequest, InviteCreateResponse,
    InviteInfoResponse, PeopleListResponse, RequestDetailResponse, SessionListResponse, SummaryResponse,
)

# The invite token is in the URL path: the access log keeps the line but hides the token.
invite_rules.install_access_log_filter()

INVITE_ERROR_STATUS = {
    "INVALID_REQUEST": 422, "WEAK_PASSWORD": 422, "USERNAME_TAKEN": 409, "PERSON_INACTIVE": 409, "INVITE_INVALID": 404,
}


class TooManyInviteRequests(Exception):
    def __init__(self, retry_after: int) -> None:
        super().__init__("too many invite requests")
        self.retry_after = retry_after


@app.exception_handler(TooManyInviteRequests)
async def handle_too_many_invite_requests(_: Request, exc: TooManyInviteRequests):
    limited = error_response(429, "TOO_MANY_REQUESTS", "Too many requests. Try again later.")
    limited.headers["Retry-After"] = str(exc.retry_after)
    return limited


def _invite_limit(kind: str):
    """First dependency of an endpoint without a session: the per-IP limit comes before anything else is read."""
    def check(request: Request) -> None:
        retry_after = invite_rules.invite_limiter.claim(kind, _client_ip(request), _utc_now())
        if retry_after is not None:
            raise TooManyInviteRequests(retry_after)
    return check


def _invite_error(error: invite_rules.InviteError) -> JSONResponse:
    return error_response(INVITE_ERROR_STATUS[error.code], error.code, error.message)


async def _read_json_body(request: Request, model):
    """Reads the body itself (like read_ask_body), so that the session and role checks come before the body check."""
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type != "application/json":
        raise RequestValidationError([])
    try:
        return model.model_validate_json(await request.body())
    except ValidationError:
        raise RequestValidationError([]) from None


async def read_invite_create_body(request: Request) -> InviteCreateRequest:
    return await _read_json_body(request, InviteCreateRequest)


async def read_invite_accept_body(request: Request) -> InviteAcceptRequest:
    return await _read_json_body(request, InviteAcceptRequest)


def read_hours(request: Request) -> int:
    try:
        return audit_summary.parse_hours(request.query_params.getlist("hours"))
    except ValueError:
        raise RequestValidationError([]) from None


def read_list_limit(request: Request) -> int:
    try:
        return parse_bounded_int(
            request.query_params.getlist("limit"), screen_data.LIST_LIMIT_DEFAULT, 1, screen_data.LIST_LIMIT_MAX,
        )
    except ValueError:
        raise RequestValidationError([]) from None


def read_flagged_kind(request: Request) -> str:
    values = request.query_params.getlist("kind")
    if not values:
        return "all"
    if len(values) != 1 or values[0] not in screen_data.FLAGGED_KINDS:
        raise RequestValidationError([])
    return values[0]


_ERRORS = {401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 500: {"model": ErrorResponse}}


@app.post(
    "/api/admin/invites",
    status_code=201,
    response_model=InviteCreateResponse,
    responses={**_ERRORS, 409: {"model": ErrorResponse}, 422: {"model": ErrorResponse}},
    openapi_extra={"requestBody": {
        "required": True, "content": {"application/json": {"schema": InviteCreateRequest.model_json_schema()}},
    }},
)
def create_invite(
    response: Response,
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    body: InviteCreateRequest = Depends(read_invite_create_body),
):
    with _database() as connection:
        try:
            created = invite_rules.create_invite(
                connection, username=body.username, name=body.name, created_by=admin.id, now=_utc_now(),
                ttl_hours=settings.INVITE_TTL_HOURS,
            )
        except invite_rules.InviteError as error:
            return _invite_error(error)
    response.headers["Cache-Control"] = "no-store"  # the answer holds the only copy of the link
    return InviteCreateResponse(
        invite_url=f"{settings.PUBLIC_BASE_URL}/invite/{created.token}", expires_at=created.expires_at,
    )


@app.get(
    "/api/invites/{token}",
    response_model=InviteInfoResponse,
    responses={404: {"model": ErrorResponse}, 429: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def read_invite(token: str, _: None = Depends(_invite_limit(invite_rules.READ))):
    with _database() as connection:
        try:
            info = invite_rules.read_invite(connection, token, _utc_now())
        except invite_rules.InviteError as error:
            return _invite_error(error)
    return InviteInfoResponse(username=info.username, name=info.name, expires_at=info.expires_at)


@app.post(
    "/api/invites/{token}/accept",
    status_code=204,
    response_class=Response,
    responses={
        404: {"model": ErrorResponse}, 422: {"model": ErrorResponse}, 429: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    },
    openapi_extra={"requestBody": {
        "required": True, "content": {"application/json": {"schema": InviteAcceptRequest.model_json_schema()}},
    }},
)
def accept_invite(
    token: str,
    _: None = Depends(_invite_limit(invite_rules.ACCEPT)),  # first: a request over the limit reads nothing
    body: InviteAcceptRequest = Depends(read_invite_accept_body),
):
    with _database() as connection:
        try:
            accepted = invite_rules.accept_invite(connection, token, body.password, _utc_now())
        except invite_rules.InviteError as error:
            return _invite_error(error)
    response = Response(status_code=204)
    response.set_cookie(
        SESSION_COOKIE, accepted.session_token, max_age=int(SESSION_LIFETIME.total_seconds()), path="/",
        secure=settings.SESSION_COOKIE_SECURE, httponly=True, samesite="lax",
    )
    return response


@app.get("/api/admin/people", response_model=PeopleListResponse, responses=_ERRORS)
def admin_people(admin: SignedInPerson = Depends(current_admin)) -> PeopleListResponse:
    with _database() as connection:
        return PeopleListResponse(people=invite_rules.list_people(connection, _utc_now()))


def _set_person_active(admin: SignedInPerson, username: str, active: bool) -> Response:
    with _database() as connection:
        try:
            invite_rules.set_person_active(connection, admin.id, username, active)
        except invite_rules.PeopleError as error:
            if error.code == "SELF_DEACTIVATE":
                return error_response(409, "SELF_DEACTIVATE", "You cannot deactivate yourself.")
            return error_response(404, "NOT_FOUND", "There is no such person.")
    return Response(status_code=204)


@app.post(
    "/api/admin/people/{username}/deactivate", status_code=204, response_class=Response,
    responses={**_ERRORS, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse}},
)
def admin_deactivate(username: str, admin: SignedInPerson = Depends(current_admin)):
    return _set_person_active(admin, username, False)


@app.post(
    "/api/admin/people/{username}/activate", status_code=204, response_class=Response,
    responses={**_ERRORS, 404: {"model": ErrorResponse}},
)
def admin_activate(username: str, admin: SignedInPerson = Depends(current_admin)):
    return _set_person_active(admin, username, True)


@app.get("/api/admin/summary", response_model=SummaryResponse, responses={**_ERRORS, 422: {"model": ErrorResponse}})
def admin_summary(
    admin: SignedInPerson = Depends(current_admin), hours: int = Depends(read_hours),
) -> SummaryResponse:
    with _database() as connection:
        return SummaryResponse(**audit_summary.summary_counts(connection, _utc_now(), hours))


@app.get(
    "/api/admin/requests/{request_id}", response_model=RequestDetailResponse,
    responses={**_ERRORS, 404: {"model": ErrorResponse}},
)
def admin_request_detail(request_id: str, admin: SignedInPerson = Depends(current_admin)):
    with _database() as connection:
        detail = screen_data.request_detail(connection, request_id)
    if detail is None:
        return error_response(404, "NOT_FOUND", "There is no such request.")
    return detail


@app.get(
    "/api/admin/ai-calls", response_model=AiCallListResponse, responses={**_ERRORS, 422: {"model": ErrorResponse}},
)
def admin_ai_calls(admin: SignedInPerson = Depends(current_admin), limit: int = Depends(read_list_limit)):
    with _database() as connection:
        return screen_data.ai_calls_overview(connection, limit)


@app.get("/api/admin/sessions", response_model=SessionListResponse, responses=_ERRORS)
def admin_sessions(admin: SignedInPerson = Depends(current_admin)):
    with _database() as connection:
        return {"sessions": screen_data.active_sessions(connection, _utc_now())}


@app.get("/api/admin/flagged", response_model=FlaggedList, responses={**_ERRORS, 422: {"model": ErrorResponse}})
def admin_flagged(
    admin: SignedInPerson = Depends(current_admin),
    kind: str = Depends(read_flagged_kind),
    limit: int = Depends(read_list_limit),
):
    with _database() as connection:
        return {"items": screen_data.flagged_items(connection, kind, limit)}



# --- S5-03 connect slack ---
from .accounts import connect_slack  # noqa: E402  (imported here so each card keeps to its own block)


def _connect_redirect(query: str) -> Response:
    # Always to PUBLIC_BASE_URL only; nothing from the request is copied into the address.
    return Response(
        status_code=302,
        headers={
            "Location": f"{settings.PUBLIC_BASE_URL}/?{query}", "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
        },
    )


@app.get(
    "/api/slack/connect", status_code=302, response_class=Response,
    responses={401: {"model": ErrorResponse}, 503: {"model": ErrorResponse}},
)
def slack_connect(person: SignedInPerson = Depends(current_person)):
    try:
        with _database() as connection:
            url = connect_slack.start_connect(connection, person.id, _utc_now())
    except connect_slack.NotConfigured:
        return error_response(503, "CONNECT_NOT_CONFIGURED", "Connect Slack is not set up on the server.")
    return Response(status_code=302, headers={"Location": url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@app.get("/api/slack/callback", status_code=302, response_class=Response)
def slack_callback(request: Request):
    try:
        try:
            person_id = current_person(request).id
        except NotSignedIn:
            person_id = None
        params = request.query_params
        with _database() as connection:
            failure = connect_slack.finish_callback(
                connection, person_id, params.get("state"), params.get("code"), params.get("error"), _utc_now(),
            )
    except Exception as error:  # never a 500 here: only the error type is logged (no message, no trace)
        log.error("connect_slack: callback failed (%s)", type(error).__name__)
        failure = connect_slack.PROVIDER_REFUSED
    if failure is None:
        return _connect_redirect("connected=slack")
    return _connect_redirect(f"connect_error={failure}")


# --- S5-09 jira projects ---
from .data_selection.jira import listable_jira_projects  # noqa: E402  (imported here so each card keeps to its own block)
from .schemas import JiraProjectItem, JiraProjectList  # noqa: E402


@app.get(
    "/api/jira/projects",
    response_model=JiraProjectList,
    responses={401: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def jira_projects(person: SignedInPerson = Depends(current_person)) -> JiraProjectList:
    # The same decision as "@KEY" at question time; no linked Jira account -> an empty list. No audit event (like /api/channels).
    with _database() as connection:
        projects = listable_jira_projects(connection, person.jira_account_id)
    return JiraProjectList(projects=[JiraProjectItem(key=key, name=name) for key, name in projects])


# --- S5-10 connect jira ---
from .accounts import connect_jira  # noqa: E402  (imported here so each card keeps to its own block)


@app.get(
    "/api/jira/connect", status_code=302, response_class=Response,
    responses={401: {"model": ErrorResponse}, 503: {"model": ErrorResponse}},
)
def jira_connect(person: SignedInPerson = Depends(current_person)):
    try:
        with _database() as connection:
            url = connect_jira.start_connect(connection, person.id, _utc_now())
    except connect_jira.NotConfigured:
        return error_response(503, "CONNECT_NOT_CONFIGURED", "Connect Jira is not set up on the server.")
    return Response(status_code=302, headers={"Location": url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@app.get("/api/jira/callback", status_code=302, response_class=Response)
def jira_callback(request: Request):
    try:
        try:
            person_id = current_person(request).id
        except NotSignedIn:
            person_id = None
        params = request.query_params
        with _database() as connection:
            failure = connect_jira.finish_callback(
                connection, person_id, params.get("state"), params.get("code"), params.get("error"), _utc_now(),
            )
    except Exception as error:  # never a 500 here: only the error type is logged (no message, no trace)
        log.error("connect_jira: callback failed (%s)", type(error).__name__)
        failure = connect_jira.PROVIDER_REFUSED
    if failure is None:
        return _connect_redirect("connected=jira")
    return _connect_redirect(f"connect_error={failure}")


# --- S5-11 sources/sync ---
from . import sync_scheduler  # noqa: E402  (imported here so each card keeps to its own block)
from .schemas import SourcesResponse, SyncStartedResponse  # noqa: E402


@app.get(
    "/api/admin/sources",
    response_model=SourcesResponse,
    responses={401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def admin_sources(admin: SignedInPerson = Depends(current_admin)) -> SourcesResponse:
    with _database() as connection:
        return sync_scheduler.read_sources(connection)


async def read_json_post(request: Request) -> None:
    """POST bodies are JSON only (API contract 4, CSRF); the body of /api/admin/sync itself is not used."""
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type != "application/json":
        raise RequestValidationError([])


@app.post(
    "/api/admin/sync",
    status_code=202,
    response_model=SyncStartedResponse,
    responses={
        401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
        422: {"model": ErrorResponse}, 500: {"model": ErrorResponse},
    },
)
def admin_sync(
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    _: None = Depends(read_json_post),
):
    try:
        sync_scheduler.start_admin_sync()
    except sync_scheduler.SyncRunning:
        return error_response(409, "SYNC_RUNNING", "A sync is already running. Try again when it has finished.")
    return SyncStartedResponse(started=True)



# --- S5-13 detector ---
from .database import detector_records  # noqa: E402  (imported here so each card keeps to its own block)
from .filters import injection as injection_detector  # noqa: E402


@app.get(
    "/api/admin/detector",
    responses={401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def admin_detector(admin: SignedInPerson = Depends(current_admin)) -> dict:
    # The status is read on every request and never loads the model (API contract C9). Numbers only, never text.
    status = "ready" if injection_detector.is_warm() else "unavailable"
    with _database() as connection:
        return {
            "status": status,
            "threshold": injection_detector.THRESHOLD,
            "last_measurement": detector_records.last_measurement(connection),
            "recent": detector_records.recent_scores(connection),
        }


# --- S6-15 actions ---
from .actions import api as action_api  # noqa: E402  (imported here so each card keeps to its own block)
from .schemas import (  # noqa: E402
    ActionApproveResponse, ActionCancelRequest, ActionList, AdminActionList, PeopleHandleList,
)


def _outcome(outcome: "action_api.Outcome") -> Response:
    if outcome.body is None:
        return Response(status_code=outcome.status_code)
    return JSONResponse(status_code=outcome.status_code, content=outcome.body)


async def read_empty_body(request: Request) -> None:
    """The approve body must be empty (API contract C5): no bytes at all; anything else (even `{}`) -> 422."""
    if await request.body():
        raise RequestValidationError([])


async def read_cancel_body(request: Request) -> ActionCancelRequest:
    return await _read_json_body(request, ActionCancelRequest)


def read_action_status(request: Request) -> bool:
    """`?status=pending` (default) or `?status=all`; True = all. Anything else -> 422."""
    values = request.query_params.getlist("status")
    if not values:
        return False
    if len(values) != 1 or values[0] not in ("pending", "all"):
        raise RequestValidationError([])
    return values[0] == "all"


def read_admin_action_limit(request: Request) -> int:
    try:
        return parse_bounded_int(
            request.query_params.getlist("limit"), action_api.ADMIN_LIMIT_DEFAULT, 1, action_api.ADMIN_LIMIT_MAX,
        )
    except ValueError:
        raise RequestValidationError([]) from None


@app.get("/api/people/handles", response_model=PeopleHandleList, responses={401: {"model": ErrorResponse}})
def people_handles(person: SignedInPerson = Depends(current_person)) -> PeopleHandleList:
    # Only user names of active people, for the "+" list of the screen. No audit event (like /api/channels).
    with _database() as connection:
        return PeopleHandleList(people=action_api.people_handles(connection))


@app.get(
    "/api/actions", response_model=ActionList,
    responses={401: {"model": ErrorResponse}, 422: {"model": ErrorResponse}},
)
def list_actions(
    person: SignedInPerson = Depends(current_person),  # first: the session before the query
    include_closed: bool = Depends(read_action_status),
) -> ActionList:
    with _database() as connection:
        return ActionList(actions=action_api.list_actions(connection, person, include_closed))


@app.post(
    "/api/actions/{action_id}/approve", response_model=ActionApproveResponse,
    responses={
        401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
        410: {"model": ErrorResponse}, 422: {"model": ErrorResponse}, 502: {"model": ErrorResponse},
    },
)
def approve_action(
    action_id: str,
    person: SignedInPerson = Depends(current_person),  # first: the session before the body
    _: None = Depends(read_empty_body),
):
    with _database() as connection:
        outcome = action_api.approve(connection, action_id, person)
    if outcome.status_code == 200:
        sync_scheduler.follow_up_action(outcome.body)  # S7-03: sync the written source now, in the background
    return _outcome(outcome)


@app.post(
    "/api/actions/{action_id}/cancel", status_code=204, response_class=Response,
    responses={
        401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
        410: {"model": ErrorResponse}, 422: {"model": ErrorResponse},
    },
    openapi_extra={"requestBody": {
        "required": True, "content": {"application/json": {"schema": ActionCancelRequest.model_json_schema()}},
    }},
)
def cancel_action(
    action_id: str,
    person: SignedInPerson = Depends(current_person),  # first: the session before the body
    body: ActionCancelRequest = Depends(read_cancel_body),
):
    with _database() as connection:
        return _outcome(action_api.cancel(connection, action_id, person, body.reason))


@app.get(
    "/api/admin/actions", response_model=AdminActionList,
    responses={**_ERRORS, 422: {"model": ErrorResponse}},
)
def admin_actions(
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the limit
    limit: int = Depends(read_admin_action_limit),
) -> AdminActionList:
    with _database() as connection:
        return AdminActionList(actions=action_api.admin_actions(connection, limit))


# --- S6-16 jira task ---
from .actions import registry as action_registry  # noqa: E402  (imported here so each card keeps to its own block)
from .actions.jira_task import JiraTaskExecutor  # noqa: E402

action_registry.register(JiraTaskExecutor())


# --- S6-10 jira status change and comment ---
from .actions import registry as jira_update_registry  # noqa: E402  (imported here so each card keeps to its own block)
from .actions.jira_update import JiraCommentExecutor, JiraTransitionExecutor  # noqa: E402

jira_update_registry.register(JiraTransitionExecutor())
jira_update_registry.register(JiraCommentExecutor())


# --- S6-17 slack message ---
from .actions import registry as slack_action_registry  # noqa: E402  (imported here so each card keeps to its own block)
from .actions.slack_dm import SlackDmExecutor  # noqa: E402
from .actions.slack_post import SlackPostExecutor  # noqa: E402

slack_action_registry.register(SlackDmExecutor())
slack_action_registry.register(SlackPostExecutor())


# --- S6-06 code fix suggestions ---
from .actions import registry as github_pr_registry  # noqa: E402  (imported here so each card keeps to its own block)
from .actions.github_pr import GitHubPrExecutor  # noqa: E402

github_pr_registry.register(GitHubPrExecutor())


# --- S6-05 assistant feed ---
from .assistant import api as assistant_api  # noqa: E402  (imported here so each card keeps to its own block)

app.include_router(assistant_api.router)


# --- S6-02 github ---
from .accounts import connect_github  # noqa: E402  (imported here so each card keeps to its own block)
from .data_selection import github as github_selection  # noqa: E402
from .github_connector import admin as github_admin  # noqa: E402

_REPO_NOT_FOUND = "There is no such repository."


@app.get(
    "/api/github/connect", status_code=302, response_class=Response,
    responses={401: {"model": ErrorResponse}, 503: {"model": ErrorResponse}},
)
def github_connect(person: SignedInPerson = Depends(current_person)):
    try:
        with _database() as connection:
            url = connect_github.start_connect(connection, person.id, _utc_now())
    except connect_github.NotConfigured:
        return error_response(503, "CONNECT_NOT_CONFIGURED", "Connect GitHub is not set up on the server.")
    return Response(status_code=302, headers={"Location": url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@app.get("/api/github/callback", status_code=302, response_class=Response)
def github_callback(request: Request):
    try:
        try:
            person_id = current_person(request).id
        except NotSignedIn:
            person_id = None
        params = request.query_params
        with _database() as connection:
            failure = connect_github.finish_callback(
                connection, person_id, params.get("state"), params.get("code"), params.get("error"), _utc_now(),
            )
    except Exception as error:  # never a 500 here: only the error type is logged (no message, no trace)
        log.error("connect_github: callback failed (%s)", type(error).__name__)
        failure = connect_github.PROVIDER_REFUSED
    if failure is None:
        return _connect_redirect("connected=github")
    return _connect_redirect(f"connect_error={failure}")


@app.get("/api/github/repos", responses={401: {"model": ErrorResponse}, 500: {"model": ErrorResponse}})
def github_repos(person: SignedInPerson = Depends(current_person)) -> dict:
    # The same decision as "repo:<name>" at question time; no linked GitHub account -> an empty list. No audit event.
    with _database() as connection:
        names = github_selection.listable_repo_names(connection, person.github_account_id)
    return {"repos": [{"name": name} for name in names]}


@app.get(
    "/api/github/repos/{name:path}/folders",
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def github_repo_folders(name: str, person: SignedInPerson = Depends(current_person)):
    # One 404 body for every repository the person may not ask about (unknown, not allowed, blocked, not a collaborator).
    # browse_access is imported in the S6-09 block below (resolved at call time).
    with _database() as connection:
        repo_id = browse_access.github_repo_id(connection, person, name)
        if repo_id is None:
            return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
        return {"folders": github_selection.repo_folders(connection, repo_id)}


@app.get("/api/admin/repos", responses=_ERRORS)
def admin_repos(admin: SignedInPerson = Depends(current_admin)) -> dict:
    with _database() as connection:
        return github_admin.list_repos(connection)


@app.post(
    "/api/admin/repos/{repo_id}/add", status_code=202,
    responses={**_ERRORS, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
               422: {"model": ErrorResponse}, 503: {"model": ErrorResponse}},
)
def admin_add_repo(
    repo_id: str,
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    _: None = Depends(read_json_post),
):
    with _database() as connection:
        failure = github_admin.add_repo(connection, repo_id, admin.id)
    if failure == github_admin.NOT_FOUND:
        return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
    if failure == github_admin.REPO_BLOCKED:
        return error_response(409, "REPO_BLOCKED", "This repository is blocked on the server.")
    if failure == github_admin.GITHUB_NOT_CONFIGURED:
        return error_response(503, "GITHUB_NOT_CONFIGURED", "GitHub is not set up on the server.")
    return JSONResponse(status_code=202, content={"started": sync_scheduler.start_github_sync()})


@app.post(
    "/api/admin/repos/{repo_id}/remove", status_code=204, response_class=Response,
    responses={**_ERRORS, 404: {"model": ErrorResponse}, 422: {"model": ErrorResponse}},
)
def admin_remove_repo(
    repo_id: str,
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    _: None = Depends(read_json_post),
):
    with _database() as connection:
        failure = github_admin.remove_repo(connection, repo_id)
    if failure == github_admin.NOT_FOUND:
        return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
    return Response(status_code=204)


# --- S6-03 repo map ---
from .repo_map import admin as repo_map_admin  # noqa: E402  (imported here so each card keeps to its own block)

_MAP_LINE_NOT_FOUND = "There is no such map line."


async def read_map_line_body(request: Request) -> repo_map_admin.MapLineRequest:
    return await _read_json_body(request, repo_map_admin.MapLineRequest)


@app.get("/api/admin/repos/{repo_id}/map", responses={**_ERRORS, 404: {"model": ErrorResponse}})
def admin_repo_map(repo_id: str, admin: SignedInPerson = Depends(current_admin)):
    with _database() as connection:
        body = repo_map_admin.get_map(connection, repo_id)
    if body == repo_map_admin.NOT_FOUND:
        return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
    return body


@app.put(
    "/api/admin/repos/{repo_id}/map", status_code=204, response_class=Response,
    responses={**_ERRORS, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
               422: {"model": ErrorResponse}},
    openapi_extra={"requestBody": {
        "required": True, "content": {"application/json": {"schema": repo_map_admin.MapLineRequest.model_json_schema()}},
    }},
)
def admin_put_repo_map_line(
    repo_id: str,
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    body: repo_map_admin.MapLineRequest = Depends(read_map_line_body),
):
    with _database() as connection:
        failure = repo_map_admin.put_line(connection, repo_id, body.path, body.line, admin.id, _utc_now())
    if failure is None:
        return Response(status_code=204)
    if failure == repo_map_admin.NOT_FOUND:
        return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
    if failure == repo_map_admin.REPO_BLOCKED:
        return error_response(409, "REPO_BLOCKED", "This repository is blocked on the server.")
    if failure == repo_map_admin.NO_SUCH_LINE:
        return error_response(404, "NOT_FOUND", _MAP_LINE_NOT_FOUND)
    if failure == repo_map_admin.MAP_LINE_REFUSED:
        return error_response(422, "MAP_LINE_REFUSED", "This line was refused by the security check.")
    return error_response(422, "INVALID_REQUEST", "Invalid request format. See the API contract.")


@app.post(
    "/api/admin/repos/{repo_id}/rebuild", status_code=202,
    responses={**_ERRORS, 404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
               422: {"model": ErrorResponse}, 503: {"model": ErrorResponse}},
)
def admin_rebuild_repo_map(
    repo_id: str,
    admin: SignedInPerson = Depends(current_admin),  # first: session and role before the body
    _: None = Depends(read_json_post),
):
    with _database() as connection:
        failure = repo_map_admin.check_rebuild(connection, repo_id)
    if failure == repo_map_admin.NOT_FOUND:
        return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
    if failure == repo_map_admin.REPO_BLOCKED:
        return error_response(409, "REPO_BLOCKED", "This repository is blocked on the server.")
    if failure == repo_map_admin.GITHUB_NOT_CONFIGURED:
        return error_response(503, "GITHUB_NOT_CONFIGURED", "GitHub is not set up on the server.")
    return JSONResponse(status_code=202, content={"started": sync_scheduler.start_repo_rebuild(repo_id, admin.id)})


# --- S6-09 ---
from datetime import timezone as _s609_timezone  # noqa: E402  (imported here so each card keeps to its own block)
from .browse import access as browse_access, read as browse_read  # noqa: E402
from .browse.models import RefreshRequest  # noqa: E402
from .browse.refresh_limit import RefreshLimiter  # noqa: E402

browse_refresh_limiter = RefreshLimiter()
_BROWSE_NOT_FOUND = "Not found."


def read_browse_limit(request: Request) -> int:
    try:
        return parse_bounded_int(
            request.query_params.getlist("limit"), browse_read.LIMIT_DEFAULT, 1, browse_read.LIMIT_MAX,
        )
    except ValueError:
        raise RequestValidationError([]) from None


def read_browse_before_ts(request: Request) -> str | None:
    values = request.query_params.getlist("before")
    if not values:
        return None
    if len(values) != 1 or not browse_read.TS_FORM.fullmatch(values[0]):
        raise RequestValidationError([])
    return values[0]


def read_browse_before_time(request: Request) -> str | None:
    values = request.query_params.getlist("before")
    if not values:
        return None
    if len(values) != 1:
        raise RequestValidationError([])
    try:
        moment = datetime.fromisoformat(values[0])
    except ValueError:
        raise RequestValidationError([]) from None
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise RequestValidationError([])
    return moment.astimezone(_s609_timezone.utc).isoformat()


async def read_browse_refresh_body(request: Request) -> RefreshRequest:
    return await _read_json_body(request, RefreshRequest)


_BROWSE_ERRORS = {
    401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 422: {"model": ErrorResponse},
    500: {"model": ErrorResponse},
}


@app.get("/api/slack/channels/{name}/messages", responses=_BROWSE_ERRORS)
def slack_channel_messages(
    name: str,
    person: SignedInPerson = Depends(current_person),  # no audit row, not even on 401 (like /api/channels)
    limit: int = Depends(read_browse_limit),
    before: str | None = Depends(read_browse_before_ts),
):
    with _database() as connection:
        channel_id = browse_access.slack_channel_id(connection, person, name)
        if channel_id is None:
            return error_response(404, "NOT_FOUND", _BROWSE_NOT_FOUND)
        shown = browse_access.normalize_channel_name(name)
        return browse_read.slack_messages(connection, channel_id, shown, before=before, limit=limit, now=_utc_now)


@app.get("/api/jira/projects/{key}/items", responses=_BROWSE_ERRORS)
def jira_project_items(
    key: str,
    person: SignedInPerson = Depends(current_person),
    limit: int = Depends(read_browse_limit),
    before: str | None = Depends(read_browse_before_time),
):
    with _database() as connection:
        project_id = browse_access.jira_project_id(connection, person, key)
        if project_id is None:
            return error_response(404, "NOT_FOUND", _BROWSE_NOT_FOUND)
        return browse_read.jira_items(
            connection, project_id, key.strip().upper(), before=before, limit=limit, now=_utc_now,
        )


@app.post(
    "/api/browse/refresh", status_code=202,
    responses={**_BROWSE_ERRORS, 429: {"model": ErrorResponse}},
)
def browse_refresh(
    person: SignedInPerson = Depends(current_person),  # first: the session before the body
    body: RefreshRequest = Depends(read_browse_refresh_body),
):
    with _database() as connection:
        if body.source == "slack":
            allowed = browse_access.slack_channel_id(connection, person, body.target) is not None
        else:
            allowed = browse_access.jira_project_id(connection, person, body.target) is not None
    if not allowed:
        return error_response(404, "NOT_FOUND", _BROWSE_NOT_FOUND)
    wait = browse_refresh_limiter.take((settings.DATABASE_PATH, person.id))
    if wait is not None:
        limited = error_response(429, "TOO_MANY_REQUESTS", "Too many requests. Try again later.")
        limited.headers["Retry-After"] = str(wait)
        return limited
    return JSONResponse(status_code=202, content={"started": sync_scheduler.start_source_sync(body.source)})


# --- S6-10 Jira status names of one issue (F2) ---
from .actions import checks as jira_update_checks  # noqa: E402  (imported here so each card keeps to its own block)
from .actions import registry as jira_transitions_registry  # noqa: E402


@app.get(
    "/api/jira/issues/{key}/transitions",
    responses={**_BROWSE_ERRORS, 502: {"model": ErrorResponse}},
)
def jira_issue_transitions(key: str, person: SignedInPerson = Depends(current_person)):
    """The status names the person could move an issue to, read live from Jira (names only, no ids). No audit row,
    no AI. The same rule as the `move` command: the project by the `@KEY` function and a synced issue, else 404."""
    issue_key = key.strip().upper()
    with _database() as connection:
        reason = jira_update_checks.issue_decision(connection, issue_key, person.jira_account_id)[1]
    if reason is not None or not jira_update_checks._ISSUE_KEY.fullmatch(issue_key):
        return error_response(404, "NOT_FOUND", _BROWSE_NOT_FOUND)
    executor = jira_transitions_registry.executor_for("jira_transition")
    try:
        if executor is None:
            raise jira_transitions_registry.TargetError("no_executor")
        found = executor.transitions(issue_key)
    except Exception as error:  # only the type goes to the log: never a body, a token or a Jira text
        log.warning("Jira transitions of an issue could not be read: %s", type(error).__name__)
        return error_response(502, "TARGET_ERROR", "Could not reach Jira.")
    names: list[str] = []
    for transition in found:
        if transition.name not in names:
            names.append(transition.name)
    return {"transitions": [{"name": name} for name in names]}


# --- S6-27 GitHub tab: the repository map (read only) ---
@app.get(
    "/api/github/repos/{name:path}/map",
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def github_repo_map(name: str, person: SignedInPerson = Depends(current_person)):
    """The map lines of a repository the person may ask about; the same decision and the same 404 body as the folder
    list. No AI call, no GitHub call, no audit row (like the other browse endpoints)."""
    with _database() as connection:
        repo_id = browse_access.github_repo_id(connection, person, name)
        if repo_id is None:
            return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
        return browse_read.github_repo_map(connection, repo_id, name.lower())


# --- S6-28 GitHub tab: a file's text and a change proposal (the pull request goes through the approval card) ---
from .browse import github_file as browse_github_file  # noqa: E402  (imported here so each card keeps to its own block)
from .browse.edit_limit import EditLimiter  # noqa: E402
from .browse.models import GithubEditRequest  # noqa: E402

github_edit_limiter = EditLimiter()


async def read_github_edit_body(request: Request) -> GithubEditRequest:
    return await _read_json_body(request, GithubEditRequest)


def _github_file_path(request: Request) -> str | None:
    """The one `?path=` value, or None (missing, repeated or not a possible path: answered like an unknown file)."""
    values = request.query_params.getlist("path")
    if len(values) != 1 or not browse_github_file.is_lookup_path(values[0]):
        return None
    return values[0]


@app.get(
    "/api/github/repos/{name:path}/file",
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
)
def github_repo_file(
    request: Request, name: str, person: SignedInPerson = Depends(current_person),
):
    """The stored, masked text of one file of a repository the person may ask about (the same decision and 404 body
    as the map). The path is only looked up among the stored files. No AI call, no GitHub call, no audit row."""
    path = _github_file_path(request)
    with _database() as connection:
        repo_id = browse_access.github_repo_id(connection, person, name)
        stored = None if repo_id is None or path is None else browse_github_file.stored_file(connection, repo_id, path)
        if repo_id is None or stored is None:
            return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
        return browse_github_file.file_view(connection, person, repo_id, name.lower(), stored)


@app.post(
    "/api/github/repos/{name:path}/edit",
    responses={
        401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 422: {"model": ErrorResponse},
        429: {"model": ErrorResponse}, 500: {"model": ErrorResponse},
    },
)
def github_repo_edit(
    name: str,
    person: SignedInPerson = Depends(current_person),  # first: the session before the body
    body: GithubEditRequest = Depends(read_github_edit_body),
):
    """A change of one block of a file becomes a `github_pr` approval card (origin "command"). Nothing is written to
    GitHub here; the existing executor opens the pull request after the person's approval. No AI call."""
    with _database() as connection:
        repo_id = browse_access.github_repo_id(connection, person, name)
        stored = None if repo_id is None else browse_github_file.stored_file(connection, repo_id, body.path)
        if repo_id is None or stored is None:
            return error_response(404, "NOT_FOUND", _REPO_NOT_FOUND)
        result = browse_github_file.propose_edit(
            connection, person, repo_id, stored, body.old, body.new,
            lambda: github_edit_limiter.take((settings.DATABASE_PATH, person.id)),
        )
    if isinstance(result, browse_github_file.Refusal):
        return error_response(422, result.code, result.message)
    if isinstance(result, int):
        limited = error_response(429, "TOO_MANY_REQUESTS", "Too many requests. Try again later.")
        limited.headers["Retry-After"] = str(result)
        return limited
    return result


# --- S6-29 search in the Slack, Jira and GitHub tabs (read only) ---
from .browse import search as browse_search  # noqa: E402  (imported here so each card keeps to its own block)

# At most 60 searches per person per minute, all three tabs together (in memory; a restart forgets it).
browse_search_limiter = EditLimiter(maximum=60, seconds=60)


def read_search_query(request: Request) -> str:
    """The one `?q=` value, trimmed, 2 to 100 characters; anything else is a 422 (the same body as other bad input)."""
    values = request.query_params.getlist("q")
    query = browse_search.clean_query(values[0]) if len(values) == 1 else None
    if query is None:
        raise RequestValidationError([])
    return query


_SEARCH_ERRORS = {**_BROWSE_ERRORS, 429: {"model": ErrorResponse}}


def _search_limited(person: SignedInPerson) -> JSONResponse | None:
    wait = browse_search_limiter.take((settings.DATABASE_PATH, person.id))
    if wait is None:
        return None
    limited = error_response(429, "TOO_MANY_REQUESTS", "Too many requests. Try again later.")
    limited.headers["Retry-After"] = str(wait)
    return limited


@app.get("/api/slack/search", responses=_SEARCH_ERRORS)
def slack_search(
    person: SignedInPerson = Depends(current_person),  # first: the session before the query; no audit row
    query: str = Depends(read_search_query),
):
    """Channel names and messages of the channels the person may open in the Slack tab. No AI call, no Slack call."""
    if (limited := _search_limited(person)) is not None:
        return limited
    with _database() as connection:
        return browse_search.slack_search(connection, person, query, now=_utc_now)


@app.get("/api/jira/search", responses=_SEARCH_ERRORS)
def jira_search(
    person: SignedInPerson = Depends(current_person),
    query: str = Depends(read_search_query),
):
    """Issues of the projects the person may open in the Jira tab. No AI call, no Jira call."""
    if (limited := _search_limited(person)) is not None:
        return limited
    with _database() as connection:
        return browse_search.jira_search(connection, person, query, now=_utc_now)


@app.get("/api/github/search", responses=_SEARCH_ERRORS)
def github_search(
    person: SignedInPerson = Depends(current_person),
    query: str = Depends(read_search_query),
):
    """File names and file lines of the repositories the person may open in the GitHub tab. No AI call, no GitHub call."""
    if (limited := _search_limited(person)) is not None:
        return limited
    with _database() as connection:
        return browse_search.github_search(connection, person, query)
