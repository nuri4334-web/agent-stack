"""API contract: the format of the data sent between the frontend and the server.

Detailed description: docs/api-contract.md
"""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_serializer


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
    github_linked: bool


class SourceMessage(BaseModel):
    # Slack: "<channel_id>:<ts>"; Jira (v6): "jira:<project_id>:<item_key>" (API contract 8)
    id: str
    source: Literal["slack", "jira", "github"] = "slack"
    channel: str  # the Slack channel name, the Jira project key or the GitHub repository name
    author: str
    time: str  # ISO 8601 in UTC, e.g. 2026-10-22T11:05:00+00:00
    text: str
    # S6-04: only for a "github" item (a file excerpt); absent from the JSON of slack and jira items.
    path: str | None = None
    start_line: int | None = None
    end_line: int | None = None

    @model_serializer(mode="wrap")
    def _github_keys_only_for_github(self, handler):
        data = handler(self)
        if self.source != "github" and isinstance(data, dict):
            for key in ("path", "start_line", "end_line"):
                data.pop(key, None)
        return data


class RemovedMessage(BaseModel):
    """A selected message removed before the AI as a hidden instruction (S4-02), told to the asking person.

    Where, from whom and its text (S5-17), never the message id. The person passed the channel/project check, so they
    may read the message; showing the text means an innocent message the detector got wrong is not missed. The text
    is the stored text with secrets masked once more (mask_secrets), names real, at most 1000 characters + "…". It is
    never sent to the AI and never written to the audit log.
    """

    source: Literal["slack", "jira", "github"] = "slack"
    channel: str  # the Slack channel name, the Jira project key or (github) the repository name
    author: str  # the real display name; for a github file the path, like the author of a source
    time: str  # ISO 8601 in UTC
    text: str  # the stored text, secrets masked, at most 1000 characters + "…" (S5-17)


class SecuritySummary(BaseModel):
    blocked: int = 0
    masked: int = 0
    suspicious: int = 0
    alarm: bool = False  # True only if the question itself had a certain secret and the sanitization step ran (S3-08)
    caution: int = 0  # S6-26: messages sent to the AI with the caution note (CAUTION_MIN <= score < threshold)


# --- S6-15: actions (API contract v7, C3-C7). The card shows exactly what will be done; nothing happens before approval.

ActionKind = Literal["jira_task", "slack_dm", "github_pr", "slack_post", "jira_transition", "jira_comment"]
ActionStatus = Literal["pending", "running", "done", "failed", "cancelled", "dismissed", "snoozed", "expired"]


class ActionField(BaseModel):
    label: str  # "Project", "Assignee", "Title", "Description", "To", "Message", "Channel", ...
    value: str  # plain text; the screen never makes it a link


class ActionDiff(BaseModel):  # github_pr only (Nuri's cards)
    path: str
    old: str
    new: str


class ActionResultRef(BaseModel):
    ref: str  # e.g. the Jira key "DEV-15" or the Slack message ts
    url: str | None


class ActionView(BaseModel):
    """The action object of /api/ask (C3). `id` is null when nothing was stored (can_approve false)."""

    id: str | None
    kind: ActionKind
    origin: Literal["command", "assistant"]
    status: ActionStatus
    created_at: str  # ISO 8601 in UTC
    expires_at: str
    title: str
    fields: list[ActionField]
    diff: ActionDiff | None = None
    warnings: list[str] = []  # reason codes (C9), never a text
    can_approve: bool


class ActionListItem(ActionView):
    """An action in GET /api/actions and in the approve answer (C4, C5): with its result and error code."""

    result: ActionResultRef | None = None
    error_code: str | None = None


class ActionList(BaseModel):  # GET /api/actions (C4)
    actions: list[ActionListItem]


class ActionApproveResponse(BaseModel):  # POST /api/actions/{id}/approve (C5)
    action: ActionListItem


class ActionCancelRequest(BaseModel):  # POST /api/actions/{id}/cancel (C6)
    model_config = ConfigDict(extra="forbid")

    reason: Literal["cancel", "not_now", "dismiss"]


class AdminActionItem(BaseModel):  # GET /api/admin/actions (C7): never payload, title, text or diff
    id: str
    created_at: str
    kind: ActionKind
    origin: Literal["command", "assistant"]
    requested_by: str | None  # user names
    approver: str | None
    status: ActionStatus
    decided_at: str | None
    result_ref: str | None
    error_code: str | None


class AdminActionList(BaseModel):
    actions: list[AdminActionItem]


class PeopleHandle(BaseModel):
    username: str


class PeopleHandleList(BaseModel):  # GET /api/people/handles (C1): only the user name, never anything else
    people: list[PeopleHandle]


class AskResponse(BaseModel):
    request_id: str
    status: Literal["ok", "no_access", "needs_target", "action_proposed"] = "ok"
    answer: str
    sources: list[SourceMessage] = []
    # Messages removed before the AI (same number as security.suspicious), oldest first; never text or ids.
    removed_messages: list[RemovedMessage] = []
    security: SecuritySummary = SecuritySummary()
    # S6-15: only in an "action_proposed" answer. Left out of every other answer, so a v6 answer stays exactly the same.
    action: ActionView | None = None

    @model_serializer(mode="wrap")
    def _leave_out_missing_action(self, handler):
        data = handler(self)
        if self.action is None and isinstance(data, dict):
            data.pop("action", None)
        return data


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
    source: Literal["slack", "jira", "github"] | None = None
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
    possible_misses: int  # S6-18: cleaned answers with no removed message, last 7 days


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


# --- S5-02: Security screen data (API contract 9h). Never a raw value, token, hash or session id. ---

class FlaggedItem(BaseModel):
    kind: Literal["removed", "secret_masked", "question_secret"]
    source: Literal["slack", "jira", "github"] | None
    channel: str | None
    author: str | None
    time: str  # ISO 8601 in UTC
    masked_text: str | None
    kinds: dict[str, int]  # kind -> count, never a value
    score: float | None
    rule_hit: bool | None
    request_id: str | None


class FlaggedList(BaseModel):  # GET /api/admin/flagged
    items: list[FlaggedItem]


class AiCallDetail(BaseModel):
    created_at: str
    model: str
    result: str
    messages_sent: int
    duration_ms: float
    input_tokens: int | None
    output_tokens: int | None


class DetectorScoreItem(BaseModel):
    created_at: str
    source: Literal["slack", "jira", "github"]
    channel: str
    score: float | None
    rule_hit: bool
    removed: bool


class RequestDetailResponse(BaseModel):  # GET /api/admin/requests/{request_id}
    events: list[AuditEventItem]
    ai_call: AiCallDetail | None
    detector_scores: list[DetectorScoreItem]
    masked_text: str | None
    removed: list[FlaggedItem]


class AiCallTotals(BaseModel):
    calls: int
    tokens: int
    avg_duration_ms: float
    failed: int


class AiCallItem(BaseModel):
    request_id: str
    created_at: str
    username: str | None
    targets: list[str]  # channel names / project keys
    model: str
    result: str
    messages_sent: int
    duration_ms: float
    input_tokens: int | None
    output_tokens: int | None


class AiCallListResponse(BaseModel):  # GET /api/admin/ai-calls
    totals: AiCallTotals
    calls: list[AiCallItem]


class SessionItem(BaseModel):
    username: str
    name: str
    created_at: str
    last_seen_at: str
    expires_at: str


class SessionListResponse(BaseModel):  # GET /api/admin/sessions
    sessions: list[SessionItem]
