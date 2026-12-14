"""The assistant feed endpoints (S6-05; API contract C5). main.py's S6-05 block only includes the router.

Both endpoints need a session like every `/api` endpoint. The session check and the database come from main.py; they
are looked up when a request comes (main imports this module, so a top-level import would be circular).
"""
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel

from ..accounts.rules import SignedInPerson
from ..schemas import ActionListItem, ErrorResponse
from . import notifications

router = APIRouter()

_NOTIFICATION_ID = re.compile(r"[0-9]{1,18}", re.ASCII)
_NOT_FOUND = "There is no such notification."


class FeedNotification(BaseModel):
    id: int
    kind: str
    source: str
    label: str
    question: str
    ref: str
    created_at: str
    text: str | None = None


class FeedResponse(BaseModel):
    notifications: list[FeedNotification]
    suggestions: list[ActionListItem]


def _session_person(request: Request) -> SignedInPerson:
    from .. import main  # here: main imports this module

    return main.current_person(request)


@router.get(
    "/api/assistant/feed", response_model=FeedResponse,
    responses={401: {"model": ErrorResponse}},
)
def assistant_feed(person: SignedInPerson = Depends(_session_person)) -> dict:
    from .. import main

    with main._database() as connection:
        return notifications.feed_for(connection, person.id, datetime.now(timezone.utc))


@router.post(
    "/api/assistant/notifications/{notification_id}/dismiss", status_code=204, response_class=Response,
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}},
)
def dismiss_assistant_notification(notification_id: str, person: SignedInPerson = Depends(_session_person)):
    from .. import main

    if not _NOTIFICATION_ID.fullmatch(notification_id):
        return main.error_response(404, "NOT_FOUND", _NOT_FOUND)
    with main._database() as connection:
        if not notifications.dismiss_notification(connection, person.id, int(notification_id)):
            return main.error_response(404, "NOT_FOUND", _NOT_FOUND)
    return Response(status_code=204)
