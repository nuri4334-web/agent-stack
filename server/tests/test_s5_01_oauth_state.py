"""S5-01: oauth_state helpers (K9): single use, bound to a person and a provider, 10 minutes, only a hash stored."""
import hashlib
import threading
from datetime import datetime, timedelta, timezone

import pytest

from app.accounts import store
from app.accounts.oauth_state import consume_state, new_state
from app.database.schema import connect, create_tables

NOW = datetime(2026, 11, 28, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def db(tmp_path):
    connection = connect(tmp_path / "state.db")
    create_tables(connection)
    ali = store.create_account(connection, username="ali", name="Ali", role="user", password_hash=None, created_at="t")
    ayse = store.create_account(connection, username="ayse", name="Ayse", role="user", password_hash=None, created_at="t")
    yield connection, ali, ayse
    connection.close()


def test_a_valid_state_works_once(db):
    db, ali, _ = db
    state = new_state(db, ali, "slack", NOW)
    assert consume_state(db, state, "slack", ali, NOW + timedelta(minutes=1)) is True
    assert consume_state(db, state, "slack", ali, NOW + timedelta(minutes=2)) is False


def test_the_state_is_32_random_bytes_and_only_its_hash_is_stored(db):
    db, ali, _ = db
    state = new_state(db, ali, "jira", NOW)
    assert len(state) == 43 and new_state(db, ali, "jira", NOW) != state
    rows = db.execute("SELECT state_hash, provider, person_id, created_at, expires_at, used_at FROM oauth_states").fetchall()
    assert hashlib.sha256(state.encode()).hexdigest() in {r[0] for r in rows}
    dump = repr(db.execute("SELECT * FROM oauth_states").fetchall())
    assert state not in dump
    first = rows[0]
    assert first[1:3] == ("jira", ali) and first[5] is None
    assert datetime.fromisoformat(first[4]) - datetime.fromisoformat(first[3]) == timedelta(minutes=10)


def test_it_expires_after_10_minutes(db):
    db, ali, _ = db
    state = new_state(db, ali, "slack", NOW)
    assert consume_state(db, state, "slack", ali, NOW + timedelta(minutes=10)) is False
    other = new_state(db, ali, "slack", NOW)
    assert consume_state(db, other, "slack", ali, NOW + timedelta(minutes=9, seconds=59)) is True


def test_another_person_cannot_use_it_and_it_is_not_burned(db):
    db, ali, ayse = db
    state = new_state(db, ali, "slack", NOW)
    assert consume_state(db, state, "slack", ayse, NOW) is False
    assert consume_state(db, state, "slack", ali, NOW) is True


def test_another_provider_cannot_use_it_and_it_is_not_burned(db):
    db, ali, _ = db
    state = new_state(db, ali, "slack", NOW)
    assert consume_state(db, state, "jira", ali, NOW) is False
    assert consume_state(db, state, "slack", ali, NOW) is True


@pytest.mark.parametrize("bad", ["", "x", "A" * 43, None, 42, b"bytes", "A" * 44])
def test_unknown_or_malformed_state_is_false(db, bad):
    db, ali, _ = db
    assert consume_state(db, bad, "slack", ali, NOW) is False


def test_wrong_arguments_are_errors(db):
    db, ali, _ = db
    with pytest.raises(ValueError):
        new_state(db, ali, "github", NOW)
    with pytest.raises(ValueError):
        new_state(db, ali, "slack", datetime(2026, 11, 28, 12, 0))
    with pytest.raises(ValueError):
        consume_state(db, "A" * 43, "slack", ali, datetime(2026, 11, 28, 12, 0))


def test_only_one_of_two_parallel_requests_wins(db, tmp_path):
    db, ali, _ = db
    state = new_state(db, ali, "slack", NOW)
    results = []
    barrier = threading.Barrier(2)

    def worker():
        connection = connect(tmp_path / "state.db")
        try:
            barrier.wait()
            results.append(consume_state(connection, state, "slack", ali, NOW))
        finally:
            connection.close()

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [False, True]
