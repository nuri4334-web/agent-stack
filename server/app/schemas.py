"""API contract: the format of the data sent between the frontend and the server.

Detailed description: docs/api-contract.md
"""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class AskRequest(BaseModel):
    # An unknown field is an invalid request (422), so an old client never works silently.
    # Identity comes only from the session: a "user" field gets 422 too.
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000, description="The user's question")


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=64, description="The account's user name")
    password: str = Field(min_length=1, max_length=128, description="The password")

    @field_validator("username", "password")
    @classmethod
    def _must_be_encodable(cls, value: str) -> str:
        # JSON can carry a lone surrogate ("\ud800"); such a text cannot be hashed. The error never contains the value.
        try:
            value.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("Text cannot be encoded.") from None
        return value


class PersonResponse(BaseModel):
    username: str
    name: str
    role: Literal["user", "admin"]
    slack_linked: bool
    jira_linked: bool


class SourceMessage(BaseModel):
    # Slack: "<channel_id>:<ts>"; Jira (v6): "jira:<project_id>:<item_key>" (API contract 8)
    id: str
    source: Literal["slack", "jira"] = "slack"
    channel: str  # the Slack channel name or the Jira project key
    author: str
    time: str  # ISO 8601 in UTC, e.g. 2026-10-22T11:05:00+00:00
    text: str


class RemovedMessage(BaseModel):
    """A selected message removed before the AI as a hidden instruction (S4-02), told to the asking person.

    Only where and from whom: never the text, never the message id. The person passed the channel/project check, so
    they can read the message in Slack/Jira themselves.
    """

    source: Literal["slack", "jira"] = "slack"
    channel: str  # the Slack channel name or the Jira project key
    author: str  # the real display name, like the author of a source
    time: str  # ISO 8601 in UTC


class SecuritySummary(BaseModel):
    blocked: int = 0
    masked: int = 0
    suspicious: int = 0
    alarm: bool = False  # True only if the question itself had a certain secret and the sanitization step ran (S3-08)


class AskResponse(BaseModel):
    request_id: str
    status: Literal["ok", "no_access", "needs_target"] = "ok"
    answer: str
    sources: list[SourceMessage] = []
    # Messages removed before the AI (same number as security.suspicious), oldest first; never text or ids.
    removed_messages: list[RemovedMessage] = []
    security: SecuritySummary = SecuritySummary()


class AuditEventItem(BaseModel):
    created_at: str  # ISO 8601 in UTC
    request_id: str
    person: str | None  # the user name
    channel: str | None  # the channel name
    step: str
    decision: str
    reason_code: str | None
    message_count: int
    blocked_count: int
    masked_count: int
    suspicious_count: int
    masked_kinds: dict[str, int]  # kind -> count, never a value
    alarm: bool
    duration_ms: float


class AuditEventList(BaseModel):
    events: list[AuditEventItem]


class MaskedTextItem(BaseModel):
    request_id: str
    created_at: str
    kind: str
    channel: str | None
    text: str
    # v6 (S5-01): only for removed_suspicious items; null for sent items
    source: Literal["slack", "jira"] | None = None
    author: str | None = None


class MaskedTextList(BaseModel):
    items: list[MaskedTextItem]


# --- Sprint 5 request and response models (API contract v6). The endpoints come with their own tasks. ---

class InviteCreateRequest(BaseModel):  # POST /api/admin/invites (S5-02)
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)


class InviteCreateResponse(BaseModel):
    invite_url: str
    expires_at: str  # ISO 8601 in UTC


class InviteInfoResponse(BaseModel):  # GET /api/invites/{token} (S5-02)
    username: str
    name: str
    expires_at: str


class InviteAcceptRequest(BaseModel):  # POST /api/invites/{token}/accept (S5-02)
    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=1, max_length=128)

    @field_validator("password")
    @classmethod
    def _must_be_encodable(cls, value: str) -> str:
        try:
            value.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("Text cannot be encoded.") from None
        return value


class PersonListItem(BaseModel):  # never a hash, token or account id
    username: str
    name: str
    role: Literal["user", "admin"]
    active: bool
    has_password: bool
    slack_linked: bool
    jira_linked: bool
    invite_pending: bool


class PeopleListResponse(BaseModel):  # GET /api/admin/people (S5-02)
    people: list[PersonListItem]


class SummaryResponse(BaseModel):  # GET /api/admin/summary (S5-02); counts only
    questions: int
    answered: int
    refused: int
    needs_target: int
    masked: int
    suspicious: int
    alarms: int
    errors: int


class JiraProjectItem(BaseModel):
    key: str
    name: str


class JiraProjectList(BaseModel):  # GET /api/jira/projects (S5-09)
    projects: list[JiraProjectItem]


class SyncRunItem(BaseModel):  # the last sync run of a source (S5-11)
    trigger: Literal["auto", "admin", "command"]
    started_at: str
    finished_at: str | None
    result: Literal["ok", "error", "skipped"] | None
    ok_count: int
    failed_count: int


class SlackSourceChannel(BaseModel):
    name: str
    status: Literal["allowed", "excluded", "blocked"]
    members: int
    messages: int
    private: bool
    member_names: list[str]  # only for allowed channels


class SlackSourceInfo(BaseModel):
    last_sync: SyncRunItem | None
    channels: list[SlackSourceChannel]
    blocked_count: int  # number of ids in BLOCKED_CHANNELS


class JiraSourceProject(BaseModel):
    key: str
    name: str
    status: Literal["allowed", "excluded", "blocked"]
    people: int
    items: int
    member_names: list[str]  # only for allowed projects


class JiraSourceInfo(BaseModel):
    configured: bool
    last_sync: SyncRunItem | None
    projects: list[JiraSourceProject]
    blocked_count: int  # number of ids in BLOCKED_JIRA_PROJECTS


class SourcesResponse(BaseModel):  # GET /api/admin/sources (S5-11); ids and settings values are never returned
    slack: SlackSourceInfo
    jira: JiraSourceInfo


class SyncStartedResponse(BaseModel):  # POST /api/admin/sync (S5-11)
    started: bool


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorDetail
