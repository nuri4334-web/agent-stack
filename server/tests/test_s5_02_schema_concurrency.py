"""S5-02: create_tables writes nothing when the schema is current, and set-up takes the write lock at once."""
import sqlite3
import threading

from app.database.schema import SCHEMA_VERSION, connect, create_tables


def test_current_schema_writes_nothing(tmp_path):
    path = tmp_path / "a.db"
    first = connect(path)
    create_tables(first)
    holder = connect(path)
    holder.execute("BEGIN IMMEDIATE")  # another request holds the write lock
    second = sqlite3.connect(path, timeout=0.1)
    second.execute("PRAGMA foreign_keys = ON")
    create_tables(second)  # would raise "database is locked" if it tried to write
    holder.rollback()
    assert second.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION


def test_parallel_first_setup_does_not_fail(tmp_path):
    path = tmp_path / "b.db"
    errors = []

    def worker():
        c = connect(path)
        try:
            create_tables(c)
        except Exception as error:
            errors.append(type(error).__name__)
        finally:
            c.close()

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert connect(path).execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
