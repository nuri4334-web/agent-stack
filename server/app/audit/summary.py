"""Admin summary (S5-02; API contract 9g): counts from audit_events for the cards above the admin panel.

Only the seven question steps count (identity ... presentation); login, logout and slack_sync rows never do.
The result has numbers only, never a text.
"""
import sqlite3
from datetime import datetime, timedelta

from .rules import parse_bounded_int

SUMMARY_HOURS_DEFAULT = 24
SUMMARY_HOURS_MAX = 168

QUESTION_STEPS = (
    "identity", "authorization", "data_selection", "sanitization", "ask_ai", "response_check", "presentation",
)
ERROR_CODES = frozenset({"PROVIDER_ERROR", "TIMEOUT", "SECURITY_CHECK_UNAVAILABLE"})


def parse_hours(values: list[str]) -> int:
    """The `hours` query value: digits only, 1 to 168, default 24. Anything else is a ValueError."""
    return parse_bounded_int(values, SUMMARY_HOURS_DEFAULT, 1, SUMMARY_HOURS_MAX)


def summary_counts(connection: sqlite3.Connection, now: datetime, hours: int) -> dict[str, int]:
    """Counts of the last `hours` hours. A request is counted once (grouped by request_id).

    questions: reached presentation or was stopped in a step. needs_target: stopped with NO_TARGET.
    refused: stopped in authorization. errors: PROVIDER_ERROR, TIMEOUT, SECURITY_CHECK_UNAVAILABLE or stopped
    without a code. answered: reached presentation and no step stopped. masked / suspicious: sums of the sanitization
    rows. alarms: rows with alarm = 1. possible_misses: see possible_misses (S6-18; always the last 7 days).
    """
    since = (now - timedelta(hours=hours)).isoformat()
    marks = ", ".join("?" * len(QUESTION_STEPS))
    rows = connection.execute(
        "SELECT request_id, step, decision, reason_code, masked_count, suspicious_count, alarm "
        f"FROM audit_events WHERE step IN ({marks}) AND julianday(created_at) >= julianday(?)",
        (*QUESTION_STEPS, since),
    ).fetchall()
    requests: dict[str, dict[str, bool]] = {}
    masked = suspicious = alarms = 0
    for request_id, step, decision, reason_code, masked_count, suspicious_count, alarm in rows:
        flags = requests.setdefault(request_id, {
            "presentation": False, "stopped": False, "needs_target": False, "refused": False, "error": False,
        })
        if step == "presentation" and decision == "passed":
            flags["presentation"] = True
        if decision == "stopped":
            flags["stopped"] = True
            if reason_code == "NO_TARGET":
                flags["needs_target"] = True
            if step == "authorization":
                flags["refused"] = True
            if reason_code is None or reason_code in ERROR_CODES:
                flags["error"] = True
        if step == "sanitization":
            masked += masked_count
            suspicious += suspicious_count
        if alarm:
            alarms += 1
    counted = [f for f in requests.values() if f["presentation"] or f["stopped"]]
    return {
        "questions": len(counted),
        "answered": sum(1 for f in counted if f["presentation"] and not f["stopped"]),
        "refused": sum(1 for f in counted if f["refused"]),
        "needs_target": sum(1 for f in counted if f["needs_target"]),
        "masked": masked,
        "suspicious": suspicious,
        "alarms": alarms,
        "errors": sum(1 for f in counted if f["error"]),
        "possible_misses": possible_misses(connection, now),
    }


POSSIBLE_MISSES_DAYS = 7


def possible_misses(connection: sqlite3.Connection, now: datetime) -> int:
    """Answers of the last 7 days that the response check had to clean (output_cleaned > 0) although the detector
    removed no message of that question (S6-18): a hint at a hidden instruction the detector let through.

    Counts response_check rows; a request whose sanitization row has suspicious_count > 0 is not counted. Numbers only.
    """
    since = (now - timedelta(days=POSSIBLE_MISSES_DAYS)).isoformat()
    return connection.execute(
        "SELECT count(*) FROM audit_events r WHERE r.step = 'response_check' AND r.output_cleaned > 0 "
        "AND julianday(r.created_at) >= julianday(?) AND NOT EXISTS (SELECT 1 FROM audit_events s "
        "WHERE s.request_id = r.request_id AND s.step = 'sanitization' AND s.suspicious_count > 0)",
        (since,),
    ).fetchone()[0]
