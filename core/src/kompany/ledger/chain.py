import hashlib
import json
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

GENESIS_HASH = "0" * 64


def canonical_json(data: Mapping[str, Any]) -> str:
    """The text that is stored and hashed; it is never re-serialized from what is read back."""
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def canonical_hash(data: Mapping[str, Any]) -> str:
    return hashlib.sha256(canonical_json(data).encode()).hexdigest()


def entry_hash(prev_hash: str, seq: int, at: datetime, kind: str, data: str) -> str:
    """The only place an entry hash is computed, for both writing and verifying."""
    if at.tzinfo is None:
        raise ValueError("at must be timezone-aware")
    moment = at.astimezone(UTC).isoformat(timespec="microseconds")
    return hashlib.sha256("\n".join((prev_hash, str(seq), moment, kind, data)).encode()).hexdigest()
