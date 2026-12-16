from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from kompany.ledger import Broken, BrokenReason, Valid, append, verify
from kompany.ledger.chain import GENESIS_HASH

pytestmark = pytest.mark.db


def test_empty_ledger_is_valid(engine):
    with engine.connect() as connection:
        assert verify(connection) == Valid(0)


def test_appended_entries_form_a_valid_chain(engine):
    with engine.begin() as connection:
        entries = [append(connection, "thing.happened", {"n": n}) for n in range(5)]
    assert [entry.seq for entry in entries] == [1, 2, 3, 4, 5]
    assert entries[0].prev_hash == GENESIS_HASH
    assert [entry.prev_hash for entry in entries[1:]] == [entry.hash for entry in entries[:-1]]
    with engine.connect() as connection:
        assert verify(connection) == Valid(5)


def test_stored_data_is_the_canonical_text(engine):
    with engine.begin() as connection:
        entry = append(connection, "k", {"b": 1, "a": "è"})
        stored = connection.execute(text("SELECT data FROM kompany.event")).scalar_one()
    assert stored == entry.data == '{"a":"è","b":1}'


def test_rolled_back_append_leaves_no_trace(engine):
    with engine.connect() as connection:
        transaction = connection.begin()
        append(connection, "k", {})
        transaction.rollback()
        with connection.begin():
            assert append(connection, "k", {}).seq == 1


def test_concurrent_appends_get_distinct_consecutive_numbers(engine):
    threads, per_thread = 8, 25
    start = Barrier(threads)

    def writer(index: int) -> None:
        with engine.connect() as connection:
            start.wait()
            for n in range(per_thread):
                with connection.begin():
                    append(connection, "concurrent", {"writer": index, "n": n})

    with ThreadPoolExecutor(max_workers=threads) as pool:
        for future in [pool.submit(writer, index) for index in range(threads)]:
            future.result()

    with engine.connect() as connection:
        seqs = connection.execute(text("SELECT seq FROM kompany.event ORDER BY seq")).scalars().all()
        assert seqs == list(range(1, threads * per_thread + 1))
        assert verify(connection) == Valid(threads * per_thread)


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.event SET kind = 'other'",
        "DELETE FROM kompany.event",
        "TRUNCATE kompany.event",
    ],
)
def test_ledger_rejects_changes(engine, statement):
    with engine.begin() as connection:
        append(connection, "k", {})
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="append-only"):
            connection.execute(text(statement))


def _tampered(engine, statement: str):
    with engine.begin() as connection:
        for n in range(3):
            append(connection, "k", {"n": n})
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE kompany.event DISABLE TRIGGER USER"))
        connection.execute(text(statement))
    return engine.connect()


def test_altered_data_is_found(engine):
    with _tampered(engine, "UPDATE kompany.event SET data = replace(data, '1', '9') WHERE seq = 2") as connection:
        assert verify(connection) == Broken(2, BrokenReason.HASH_MISMATCH)


def test_altered_link_is_found(engine):
    with _tampered(engine, f"UPDATE kompany.event SET prev_hash = '{'1' * 64}' WHERE seq = 3") as connection:
        assert verify(connection) == Broken(3, BrokenReason.PREV_HASH_MISMATCH)


def test_removed_entry_is_found(engine):
    with _tampered(engine, "DELETE FROM kompany.event WHERE seq = 2") as connection:
        assert verify(connection) == Broken(2, BrokenReason.GAP)


def test_removed_first_entry_is_found(engine):
    with _tampered(engine, "DELETE FROM kompany.event WHERE seq = 1") as connection:
        assert verify(connection) == Broken(1, BrokenReason.GAP)
