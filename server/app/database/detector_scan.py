"""The hidden instruction check at sync time (S6-11): one verdict per stored text, kept next to it.

- scan_pending(connection, table): every row of `messages` or `jira_items` whose detector_version is NULL or not the
  current injection.DETECTOR_VERSION gets the detector's verdict of its stored text (clean_text): is_suspicious,
  detector_score, detector_rule_hit and detector_version. Run by Slack sync, Jira sync and the two `seed load` commands.
- If the detector is not ready, or it cannot decide on a text (model error, text too long), the four fields stay NULL:
  the sync does not fail; the number is in its summary, and at question time that text is checked as before (fail-closed).
- A row whose text changed while it was being checked is not written (the UPDATE compares the text).
- stored_verdict(...): the verdict of a selected row at question time, or None when it must be checked now.
Only numbers and the version are written; the text is never logged.
"""
import logging
import sqlite3
from dataclasses import dataclass

from ..filters import injection
from ..filters.normalize import normalize

log = logging.getLogger("agentstack")

TABLES = ("messages", "jira_items")
_BATCH = 50  # rows per transaction


@dataclass(frozen=True)
class StoredVerdict:
    """A verdict of the detector: the decision, the model score (None: no model score) and whether a rule matched."""

    suspicious: bool
    score: float | None
    rule_hit: bool


@dataclass
class ScanCounts:
    scanned: int = 0  # rows that got a verdict now
    unscanned: int = 0  # rows left without a verdict (detector not ready or could not decide)


# S6-18: the detector source (its threshold) of each table.
SOURCE_OF_TABLE = {"messages": "slack", "jira_items": "jira"}


def check_text(text: str, source: str | None = None) -> StoredVerdict | None:
    """The detector's verdict of one stored text, or None when the detector could not decide (never stored then).

    injection.detect is fail-closed: a text it cannot decide on comes back suspicious with NO_SCORE. That is the right
    answer at question time, but it is not a verdict to keep, so it is None here and the text is checked again later.
    """
    result = injection.check(text, source)
    clean = normalize(text)
    if result.score == injection.NO_SCORE and clean.strip():
        return None
    score = None if result.score == injection.NO_SCORE else result.score
    return StoredVerdict(
        suspicious=result.suspicious, score=score, rule_hit=result.rule_hit or injection.matches_rules(clean),
    )


def _pending(connection: sqlite3.Connection, table: str) -> list[tuple[int, str]]:
    return connection.execute(
        f"SELECT id, clean_text FROM {table} WHERE detector_version IS NULL OR detector_version != ? ORDER BY id",
        (injection.DETECTOR_VERSION,),
    ).fetchall()


def scan_pending(connection: sqlite3.Connection, table: str) -> ScanCounts:
    """Checks every row of `table` without a current verdict and writes the verdicts (S6-11)."""
    if table not in TABLES:
        raise ValueError("unknown table")
    rows = _pending(connection, table)
    counts = ScanCounts()
    if not rows:
        return counts
    if not injection.warm_up():
        counts.unscanned = len(rows)
        log.warning("Injection detector not ready: %d %s rows were not checked at sync.", len(rows), table)
        return counts
    version = injection.DETECTOR_VERSION
    for start in range(0, len(rows), _BATCH):
        # The detector runs outside any transaction: the database is never locked while the model works (questions
        # write their audit rows meanwhile). Only the short UPDATEs of a batch are one transaction.
        source = SOURCE_OF_TABLE[table]
        verdicts = [(row_id, text, check_text(text, source)) for row_id, text in rows[start:start + _BATCH]]
        with connection:
            for row_id, text, verdict in verdicts:
                if verdict is None:
                    counts.unscanned += 1
                    continue
                written = connection.execute(
                    f"UPDATE {table} SET is_suspicious = ?, detector_score = ?, detector_rule_hit = ?, "
                    "detector_version = ? WHERE id = ? AND clean_text = ?",
                    (int(verdict.suspicious), verdict.score, int(verdict.rule_hit), version, row_id, text),
                ).rowcount
                if written:
                    counts.scanned += 1
                else:
                    counts.unscanned += 1
    if counts.unscanned:
        log.warning("Injection detector could not decide on %d %s rows at sync.", counts.unscanned, table)
    return counts


def stored_verdict(
    is_suspicious: int | None, score: float | None, rule_hit: int | None, version: str | None,
) -> StoredVerdict | None:
    """The stored verdict of a row, only if it is complete and of the current detector version; otherwise None."""
    if version != injection.DETECTOR_VERSION or is_suspicious not in (0, 1) or rule_hit not in (0, 1):
        return None
    return StoredVerdict(suspicious=bool(is_suspicious), score=score, rule_hit=bool(rule_hit))
