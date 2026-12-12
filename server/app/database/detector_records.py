"""Detector records (S5-13): the hidden instruction detector's scores per question and the measurement results.

Numbers only: a score, a rule hit, whether the message was removed, where it came from (source + channel name or
project key) and counts. Never a message text, a file path or a row id of the measurement input.
"""
import math
import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

RECENT_LIMIT = 50


class DetectorScoreWriteError(Exception):
    """The scores of a question could not be written. Carries no text."""


@dataclass(frozen=True)
class ScoreRow:
    source: Literal["slack", "jira", "github"]
    channel_name: str  # Slack channel name or Jira project key
    score: float | None  # None: the model gave no score (empty text or no valid output)
    rule_hit: bool
    removed: bool


def stored_score(score: object) -> float | None:
    """The score as stored: a finite number in [0, 1], otherwise None (e.g. the detector's NO_SCORE, -1.0)."""
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return None
    score = float(score)
    if not math.isfinite(score) or not 0.0 <= score <= 1.0:
        return None
    return score


def write_detector_scores(
    connection: sqlite3.Connection, *, created_at: str, request_id: str, rows: Iterable[ScoreRow],
) -> int:
    """Adds one row per checked message. Does not commit: used inside the caller's transaction."""
    values = [
        (request_id, created_at, row.source, row.channel_name, stored_score(row.score), int(row.rule_hit),
         int(row.removed))
        for row in rows
    ]
    connection.executemany(
        "INSERT INTO detector_scores (request_id, created_at, source, channel_name, score, rule_hit, removed) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        values,
    )
    return len(values)


def write_measurement(
    connection: sqlite3.Connection,
    *,
    measured_at: str,
    threshold: float,
    total: int,
    injections: int,
    caught: int,
    normal_count: int,
    false_alarms: int,
) -> None:
    """Adds the result row of one detector measurement (counts only). Commits."""
    counts = (total, injections, caught, normal_count, false_alarms)
    if any(type(count) is not int or count < 0 for count in counts):
        raise ValueError("Counts must be whole numbers of at least 0.")
    if injections + normal_count != total or caught > injections or false_alarms > normal_count:
        raise ValueError("Counts do not add up.")
    with connection:
        connection.execute(
            "INSERT INTO detector_measurements "
            "(measured_at, threshold, total, injections, caught, normal_count, false_alarms) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (measured_at, float(threshold), *counts),
        )


def last_measurement(connection: sqlite3.Connection) -> dict | None:
    """The newest measurement row without its id, or None if there is none."""
    row = connection.execute(
        "SELECT measured_at, threshold, total, injections, caught, normal_count, false_alarms "
        "FROM detector_measurements ORDER BY measured_at DESC, id DESC LIMIT 1"
    ).fetchone()
    if row is None:
        return None
    return dict(zip(
        ("measured_at", "threshold", "total", "injections", "caught", "normal_count", "false_alarms"), row
    ))


def recent_scores(connection: sqlite3.Connection, limit: int = RECENT_LIMIT) -> list[dict]:
    """The newest `limit` score rows, newest first."""
    return [
        {"request_id": request_id, "created_at": created_at, "source": source, "channel": channel,
         "score": score, "rule_hit": bool(rule_hit), "removed": bool(removed)}
        for request_id, created_at, source, channel, score, rule_hit, removed in connection.execute(
            "SELECT request_id, created_at, source, channel_name, score, rule_hit, removed FROM detector_scores "
            "ORDER BY id DESC LIMIT ?",
            (limit,),
        )
    ]
