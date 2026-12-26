"""Text retention (S7-04): masked texts and removed messages are kept TEXT_RETENTION_DAYS days (default 7).

Only rows of masked_texts and suspicious_messages are deleted; the audit log, AI calls and detector scores (numbers
only) stay. Runs at server start and with every automatic or admin sync. A failure is logged by its type only and never
stops the caller.
"""
import logging
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .. import settings
from .schema import connect, create_tables

log = logging.getLogger("agentstack")


def delete_old_texts(connection: sqlite3.Connection, now: datetime, days: int) -> int:
    """Deletes the rows written more than `days` days before `now` (compared as moments). Returns how many."""
    cutoff = (now - timedelta(days=days)).isoformat()
    with connection:
        return sum(
            connection.execute(f"DELETE FROM {table} WHERE julianday(created_at) < julianday(?)", (cutoff,)).rowcount
            for table in ("masked_texts", "suspicious_messages")
        )


def purge_old_texts(now: datetime | None = None) -> None:
    """delete_old_texts on the configured database, with its own connection. No database file: nothing to do."""
    try:
        if not Path(settings.DATABASE_PATH).exists():
            return
        connection = connect(settings.DATABASE_PATH)
        try:
            create_tables(connection)
            delete_old_texts(connection, now or datetime.now(timezone.utc), settings.TEXT_RETENTION_DAYS)
        finally:
            connection.close()
    except Exception as error:
        log.error("Deleting old texts failed: %s", type(error).__name__)
