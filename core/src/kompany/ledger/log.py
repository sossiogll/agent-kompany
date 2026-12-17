from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import Connection, select, text

from kompany.ledger.chain import GENESIS_HASH, canonical_json, entry_hash
from kompany.storage.tables import event

# Serializes appends: two concurrent writers would otherwise read the same last entry.
APPEND_LOCK_KEY = 0x4B4F4D50_414E5931

STREAM_BATCH_SIZE = 1000


@dataclass(frozen=True)
class Event:
    seq: int
    at: datetime
    kind: str
    data: str
    prev_hash: str
    hash: str


class BrokenReason(StrEnum):
    HASH_MISMATCH = "hash_mismatch"
    PREV_HASH_MISMATCH = "prev_hash_mismatch"
    GAP = "gap"


@dataclass(frozen=True)
class Valid:
    entries: int


@dataclass(frozen=True)
class Broken:
    """`seq` is the first wrong entry; for a gap it is the first missing number."""

    seq: int
    reason: BrokenReason


Verification = Valid | Broken


def append(connection: Connection, kind: str, data: Mapping[str, Any]) -> Event:
    """Add an entry inside the caller's transaction; the lock is held until it ends."""
    canonical = canonical_json(data)
    connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": APPEND_LOCK_KEY})
    last = connection.execute(select(event.c.seq, event.c.hash).order_by(event.c.seq.desc()).limit(1)).first()
    seq, prev_hash = (last.seq + 1, last.hash) if last else (1, GENESIS_HASH)
    at = datetime.now(UTC)
    entry = Event(seq, at, kind, canonical, prev_hash, entry_hash(prev_hash, seq, at, kind, canonical))
    connection.execute(
        event.insert().values(
            seq=entry.seq, at=entry.at, kind=entry.kind, data=entry.data, prev_hash=entry.prev_hash, hash=entry.hash
        )
    )
    return entry


def verify(connection: Connection) -> Verification:
    """Re-read the whole chain in order, as a stream, and recompute every hash."""
    rows = connection.execution_options(yield_per=STREAM_BATCH_SIZE).execute(select(event).order_by(event.c.seq))
    expected_seq, expected_prev = 1, GENESIS_HASH
    with rows:
        for row in rows:
            if row.seq != expected_seq:
                return Broken(expected_seq, BrokenReason.GAP)
            if row.prev_hash != expected_prev:
                return Broken(row.seq, BrokenReason.PREV_HASH_MISMATCH)
            if row.hash != entry_hash(row.prev_hash, row.seq, row.at, row.kind, row.data):
                return Broken(row.seq, BrokenReason.HASH_MISMATCH)
            expected_seq, expected_prev = row.seq + 1, row.hash
    return Valid(expected_seq - 1)
