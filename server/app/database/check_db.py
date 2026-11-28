"""Raw secret check (S3-05): proves that no message and no masked text in the database still contains a secret.

Run (inside server/): .venv/Scripts/python -m app.database.check_db [--db PATH]

- Scans messages.clean_text and jira_items.clean_text (the columns that keep message text), masked_texts.masked_text (the masked text
  sent to the AI, S3-14) and suspicious_messages.masked_text (the removed messages, S4-02) with the same secret rules as sync and seed load (find_secrets on the normalized text).
  Every finding counts, certain or suspicious.
- Opens the database read only: it never creates, changes or fixes anything.
- Prints only the row id and the kind of each finding, never a value or any text.
- Exit: 0 no raw secret, 1 at least one raw secret, 2 the check could not run (no database file, old schema,
  a failing rule, wrong usage). It never reports "0 raw secrets" when the check did not run.
"""
import argparse
import sqlite3
import sys
from collections.abc import Callable
from pathlib import Path

from .. import settings
from ..filters import normalize as normalize_rules
from ..filters import secrets as secret_rules
from .schema import SCHEMA_VERSION

RELOAD_HINT = "Delete the database file and load the seed again: python -m app.slack_connector.seed load"


def _plural(count: int, word: str) -> str:
    return f"{count} {word}" if count == 1 else f"{count} {word}s"


Rows = list[tuple[int, str]]
Texts = tuple[Rows, Rows, Rows, Rows]


def _read_texts(path: Path, write: Callable[[str], None]) -> Texts | None:
    """The (id, clean_text) rows of messages and the (id, masked_text) rows of masked_texts and suspicious_messages, or
    None after writing why they could not be read."""
    if not path.is_file():
        write(f"ERROR: database file not found: {path}. "
              "Load the seed first: python -m app.slack_connector.seed load")
        return None
    try:
        connection = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    except sqlite3.Error as error:
        write(f"ERROR: the database cannot be opened ({type(error).__name__}).")
        return None
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version != SCHEMA_VERSION:
            write(f"ERROR: database schema version ({version}) is not the code's ({SCHEMA_VERSION}). {RELOAD_HINT}")
            return None
        messages = connection.execute("SELECT id, clean_text FROM messages ORDER BY id").fetchall()
        masked_texts = connection.execute("SELECT id, masked_text FROM masked_texts ORDER BY id").fetchall()
        suspicious = connection.execute("SELECT id, masked_text FROM suspicious_messages ORDER BY id").fetchall()
        jira_items = connection.execute("SELECT id, clean_text FROM jira_items ORDER BY id").fetchall()
        return messages, masked_texts, suspicious, jira_items
    except sqlite3.Error as error:
        write(f"ERROR: the messages, masked texts or suspicious messages cannot be read ({type(error).__name__}). {RELOAD_HINT}")
        return None
    finally:
        connection.close()


def run_command(argv: list[str], *, database_path: str | Path, write: Callable[[str], None]) -> int:
    """Command line. Exit: 0 clean, 1 raw secrets found, 2 the check could not run."""
    parser = argparse.ArgumentParser(
        prog="python -m app.database.check_db",
        description="Checks that no message, masked text or suspicious message in the database contains a raw secret.",
    )
    parser.add_argument("--db", type=Path, default=None, help="Database file (default: DATABASE_PATH in .env).")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exit_:
        return 0 if exit_.code == 0 else 2

    texts = _read_texts(Path(args.db) if args.db else Path(database_path), write)
    if texts is None:
        return 2
    messages, masked_texts, suspicious, jira_items = texts
    try:
        message_findings = _findings(messages)
        masked_findings = _findings(masked_texts)
        suspicious_findings = _findings(suspicious)
        jira_findings = _findings(jira_items)
    except Exception as error:
        # Closed on error: a rule that fails must never look like a clean database.
        write(f"The secret check failed ({type(error).__name__}).")
        return 2

    write(
        f"Checked {_plural(len(messages), 'message')}, {_plural(len(masked_texts), 'masked text')} "
        f"and {_plural(len(suspicious), 'suspicious message')}."
    )
    if jira_items:  # a separate line, only when there are Jira items (the first line keeps its S4 form)
        write(f"Checked {_plural(len(jira_items), 'Jira item')}.")
    for row_id, kind in message_findings:
        write(f"message {row_id}: {kind}")
    for row_id, kind in masked_findings:
        write(f"masked text {row_id}: {kind}")
    for row_id, kind in suspicious_findings:
        write(f"suspicious message {row_id}: {kind}")
    for row_id, kind in jira_findings:
        write(f"jira item {row_id}: {kind}")
    total = len(message_findings) + len(masked_findings) + len(suspicious_findings) + len(jira_findings)
    if total == 0:
        write("0 raw secrets.")
        return 0
    places = []
    if message_findings:
        places.append(_plural(len({row_id for row_id, _ in message_findings}), "message"))
    if masked_findings:
        places.append(_plural(len({row_id for row_id, _ in masked_findings}), "masked text"))
    if suspicious_findings:
        places.append(_plural(len({row_id for row_id, _ in suspicious_findings}), "suspicious message"))
    if jira_findings:
        places.append(_plural(len({row_id for row_id, _ in jira_findings}), "Jira item"))
    where = places[0] if len(places) == 1 else ", ".join(places[:-1]) + " and " + places[-1]
    write(f"{_plural(total, 'raw secret')} in {where}.")
    return 1


def _findings(rows: Rows) -> list[tuple[int, str]]:
    """(row id, kind) of every secret finding, sorted; never a value."""
    return sorted(
        (row_id, span.kind)
        for row_id, text in rows
        for span in secret_rules.find_secrets(normalize_rules.normalize(text))
    )


def main() -> None:
    sys.exit(run_command(sys.argv[1:], database_path=settings.DATABASE_PATH, write=print))


if __name__ == "__main__":
    main()
