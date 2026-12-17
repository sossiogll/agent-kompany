from datetime import UTC, datetime, timedelta, timezone

import pytest

from kompany.ledger.chain import GENESIS_HASH, canonical_json, entry_hash

AT = datetime(2026, 12, 17, 10, 30, 0, 123456, tzinfo=UTC)


def test_canonical_json_sorts_keys_and_is_compact():
    assert canonical_json({"b": 1, "a": {"d": [1, 2], "c": None}}) == '{"a":{"c":null,"d":[1,2]},"b":1}'


def test_canonical_json_keeps_unicode():
    assert canonical_json({"name": "Società è"}) == '{"name":"Società è"}'


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
def test_canonical_json_rejects_non_finite_floats(bad):
    with pytest.raises(ValueError):
        canonical_json({"x": bad})


def test_genesis_hash_is_64_zeros():
    assert GENESIS_HASH == "0" * 64


def test_entry_hash_is_deterministic_hex_sha256():
    first = entry_hash(GENESIS_HASH, 1, AT, "started", "{}")
    assert first == entry_hash(GENESIS_HASH, 1, AT, "started", "{}")
    assert len(first) == 64
    int(first, 16)


@pytest.mark.parametrize(
    "changed",
    [
        {"prev_hash": "1" * 64},
        {"seq": 2},
        {"at": AT + timedelta(microseconds=1)},
        {"kind": "stopped"},
        {"data": '{"a":1}'},
    ],
)
def test_entry_hash_changes_with_every_field(changed):
    fields = {"prev_hash": GENESIS_HASH, "seq": 1, "at": AT, "kind": "started", "data": "{}"}
    assert entry_hash(**fields) != entry_hash(**{**fields, **changed})


def test_entry_hash_is_the_same_for_the_same_instant_in_any_zone():
    local = AT.astimezone(timezone(timedelta(hours=1)))
    assert entry_hash(GENESIS_HASH, 1, local, "k", "{}") == entry_hash(GENESIS_HASH, 1, AT, "k", "{}")


def test_entry_hash_rejects_naive_time():
    with pytest.raises(ValueError):
        entry_hash(GENESIS_HASH, 1, AT.replace(tzinfo=None), "k", "{}")


def test_fields_cannot_be_shifted_across_the_separator():
    assert entry_hash(GENESIS_HASH, 1, AT, "a", "b") != entry_hash(GENESIS_HASH, 1, AT, "a\nb", "")
