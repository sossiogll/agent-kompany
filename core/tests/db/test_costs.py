from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier

import pytest
from pydantic import ValidationError
from sqlalchemy import insert, text
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError
from support import NOW, events, rows

from kompany.costs import Cost, CostError, ErrorCode, ExchangeRate, ModelPrice, UnknownReason, Usage, add_price, add_rate, estimate
from kompany.storage.tables import exchange_rate, model_price

pytestmark = pytest.mark.db

DAY = timedelta(days=1)
PRICE = {
    "model": "model-a",
    "currency": "USD",
    "above_input_tokens": 0,
    "input": Decimal(2),
    "output": Decimal(10),
    "cache_read": Decimal("0.1"),
    "cache_write": Decimal(4),
    "source": "the provider's page",
    "valid_from": NOW - 10 * DAY,
}
RATE = {"base": "USD", "quote": "EUR", "rate": Decimal("0.85"), "source": "the bank", "valid_from": NOW - 10 * DAY}


@pytest.fixture
def declare(engine, owner):
    """Add a price, or a rate, that differs from the one above in what is given; the id of its row."""

    def price(**change) -> int:
        with engine.begin() as connection:
            return add_price(connection, ModelPrice(**PRICE | change), owner, NOW)

    def rate(**change) -> int:
        with engine.begin() as connection:
            return add_rate(connection, ExchangeRate(**RATE | change), owner, NOW)

    price.rate = rate
    return price


def cost(engine, usage, at=NOW, currency="EUR", model="model-a"):
    with engine.connect() as connection:
        return estimate(connection, model, usage, at, currency)


def used(input_tokens=0, output_tokens=0, read=0, write=0) -> Usage:
    return Usage(
        input_tokens=input_tokens, output_tokens=output_tokens, cache_read_tokens=read, cache_write_tokens=write
    )


def test_a_call_costs_each_kind_of_token_at_its_price_in_the_currency_of_the_budget(engine, declare):
    price, rate = declare(), declare.rate()
    # 1,000,000 of input: 500,000 plain (1), 300,000 read (0.03) and 200,000 written (0.8); 100,000 of output (1).
    usage = used(1_000_000, 100_000, read=300_000, write=200_000)
    assert cost(engine, usage) == Cost(Decimal("2.83") * Decimal("0.85"), price, rate)
    assert cost(engine, usage, currency="USD") == Cost(Decimal("2.83"), price, None)


def test_the_estimate_is_rounded_up(engine, declare):
    price = declare(input=Decimal("0.000001"))
    assert cost(engine, used(1), currency="USD") == Cost(Decimal("1e-10"), price, None)


def test_the_largest_call_is_exact(engine, declare):
    most = Decimal(100_000)
    declare(input=most, output=most - Decimal("0.000001"))
    declare.rate(rate=Decimal("999999.99999999"))
    # By hand: 199,999,999.999 dollars at that rate are 199,999,999,998,998.00000000001 euro.
    assert cost(engine, used(10**9, 10**9)).amount == Decimal("199999999998998.0000000001")


def test_the_price_and_the_rate_are_those_of_the_moment_of_the_call(engine, declare):
    old, new = declare(), declare(input=Decimal(3), valid_from=NOW)
    old_rate, new_rate = declare.rate(), declare.rate(rate=Decimal("0.9"), valid_from=NOW)
    usage = used(1_000_000)
    assert cost(engine, usage, NOW - timedelta(microseconds=1)) == Cost(Decimal("1.7"), old, old_rate)
    assert cost(engine, usage, NOW) == Cost(Decimal("2.7"), new, new_rate)


def test_a_longer_call_takes_the_price_of_its_size(engine, declare):
    base = declare()
    long = declare(above_input_tokens=100_000, input=Decimal(4))
    newer_base = declare(input=Decimal(1), valid_from=NOW)
    assert cost(engine, used(100_000), NOW - DAY, "USD").price_id == base
    assert cost(engine, used(100_001), NOW - DAY, "USD").price_id == long
    # A later price for every call does not take the place of the one declared for the long ones.
    assert cost(engine, used(100_001), NOW, "USD").price_id == long
    assert cost(engine, used(0, 10), NOW, "USD").price_id == newer_base


def test_what_was_not_declared_makes_the_cost_unknown(engine, declare):
    assert cost(engine, used(1)) == UnknownReason.PRICE_MISSING
    declare(cache_read=None, cache_write=None)
    assert cost(engine, used(1), NOW - 11 * DAY) == UnknownReason.PRICE_MISSING
    assert cost(engine, used(1), model="model-A") == UnknownReason.PRICE_MISSING
    assert cost(engine, used(1)) == UnknownReason.RATE_MISSING
    for usage in (used(1, read=1), used(1, write=1)):
        assert cost(engine, usage, currency="USD") == UnknownReason.CACHE_PRICE_MISSING
    assert isinstance(cost(engine, used(1), currency="USD"), Cost)


def test_only_a_price_for_long_calls_leaves_the_short_ones_unknown(engine, declare):
    declare(above_input_tokens=100)
    assert cost(engine, used(100), currency="USD") == UnknownReason.PRICE_MISSING
    assert isinstance(cost(engine, used(101), currency="USD"), Cost)


def test_the_inverse_of_a_rate_is_not_a_declared_rate(engine, declare):
    declare(currency="EUR")
    declare.rate()
    assert cost(engine, used(1), currency="USD") == UnknownReason.RATE_MISSING


def test_a_free_model_costs_nothing_which_is_not_unknown(engine, declare):
    price = declare(input=Decimal(0), output=Decimal(0), cache_read=Decimal(0), cache_write=Decimal(0))
    assert cost(engine, used(10, 10, read=5, write=5), currency="USD") == Cost(Decimal(0), price, None)


def test_a_declaration_is_written_in_the_ledger_with_its_digits_and_its_author(engine, owner, declare):
    price, rate = declare(cache_write=None), declare.rate()
    first, second = events(engine)[-2:]
    assert first == (
        "costs.model_price_added",
        {
            "id": price, "added_by": str(owner), "model": "model-a", "currency": "USD", "above_input_tokens": 0,
            "input": "2", "output": "10", "cache_read": "0.1", "cache_write": None, "source": "the provider's page",
            "valid_from": "2026-12-07T10:00:00Z",
        },
    )
    assert second == (
        "costs.exchange_rate_added",
        {
            "id": rate, "added_by": str(owner), "base": "USD", "quote": "EUR", "rate": "0.85", "source": "the bank",
            "valid_from": "2026-12-07T10:00:00Z",
        },
    )


def test_a_duplicate_is_refused_and_leaves_the_transaction_usable(engine, owner):
    with engine.begin() as connection:
        price = add_price(connection, ModelPrice(**PRICE), owner, NOW)
        with pytest.raises(CostError) as error:
            add_price(connection, ModelPrice(**PRICE | {"input": Decimal(9)}), owner, NOW)
        assert error.value.code == ErrorCode.DUPLICATE_PRICE
        rate = add_rate(connection, ExchangeRate(**RATE), owner, NOW)
        with pytest.raises(CostError) as error:
            add_rate(connection, ExchangeRate(**RATE | {"rate": Decimal(9)}), owner, NOW)
        assert error.value.code == ErrorCode.DUPLICATE_RATE
    assert rows(engine, "SELECT id, input FROM kompany.model_price") == [(price, Decimal(2))]
    assert rows(engine, "SELECT id, rate FROM kompany.exchange_rate") == [(rate, Decimal("0.85"))]
    assert [kind for kind, _ in events(engine)] == ["costs.model_price_added", "costs.exchange_rate_added"]


def test_of_two_equal_prices_added_together_one_stays(engine, owner):
    start = Barrier(4)

    def add(amount: int) -> str:
        start.wait()
        try:
            with engine.begin() as connection:
                add_price(connection, ModelPrice(**PRICE | {"input": Decimal(amount)}), owner, NOW)
            return "added"
        except CostError as error:
            return error.code

    with ThreadPoolExecutor(4) as pool:
        outcomes = sorted(pool.map(add, range(4)))
    assert outcomes == ["added"] + [ErrorCode.DUPLICATE_PRICE] * 3
    assert len(events(engine)) == 1


@pytest.mark.parametrize("table", ["model_price", "exchange_rate"])
@pytest.mark.parametrize("statement", ["UPDATE kompany.{} SET source = 'x'", "DELETE FROM kompany.{}", "TRUNCATE kompany.{}"])
def test_the_declarations_only_grow(engine, declare, table, statement):
    declare()
    declare.rate()
    with engine.connect() as connection, pytest.raises(DBAPIError, match="only grows"):
        connection.execute(text(statement.format(table)))


# Each pair is the last value both sides take and the first both refuse.
LIMITS = [
    (ModelPrice, "model", "m" * 200, "m" * 201),
    (ModelPrice, "model", "a/b:c@1", "a b"),
    (ModelPrice, "model", "~", ""),
    (ModelPrice, "currency", "USD", "usd"),
    (ModelPrice, "above_input_tokens", 10**9, 10**9 + 1),
    (ModelPrice, "above_input_tokens", 0, -1),
    *(
        (ModelPrice, field, *pair)
        for field in ("input", "output", "cache_read", "cache_write")
        for pair in ((Decimal(100_000), Decimal("100000.000001")), (Decimal(0), Decimal("-0.000001")), (Decimal(1), Decimal("NaN")))
    ),
    (ModelPrice, "source", "s" * 500, "s" * 501),
    (ModelPrice, "source", "s", ""),
    (ExchangeRate, "base", "GBP", "GB"),
    (ExchangeRate, "quote", "GBP", "GBPP"),
    (ExchangeRate, "quote", "GBP", "USD"),
    (ExchangeRate, "rate", Decimal(1_000_000), Decimal("1000000.00000001")),
    (ExchangeRate, "rate", Decimal("0.00000001"), Decimal(0)),
    (ExchangeRate, "rate", Decimal(1), Decimal("NaN")),
    (ExchangeRate, "source", "s" * 500, "s" * 501),
    (ExchangeRate, "source", "s", ""),
]


@pytest.mark.parametrize(("model", "field", "last", "beyond"), LIMITS)
def test_the_models_and_the_database_have_the_same_limits(engine, owner, model, field, last, beyond):
    values, table, add = (PRICE, model_price, add_price) if model is ModelPrice else (RATE, exchange_rate, add_rate)
    with engine.begin() as connection:
        added = add(connection, model(**values | {field: last}), owner, NOW)
        assert connection.execute(table.select().where(table.c.id == added)).mappings().one()[field] == last
    with pytest.raises(ValidationError):
        model(**values | {field: beyond})
    with engine.connect() as connection, pytest.raises((IntegrityError, DataError)) as error:
        connection.execute(insert(table).values(**values | {field: beyond}, added_by=owner, added_at=NOW))
    assert error.value.orig.sqlstate in ("23514", "22003")


@pytest.mark.parametrize(("model", "field", "digits"), [(ModelPrice, "input", 6), (ExchangeRate, "rate", 8)])
def test_a_digit_the_database_would_round_away_is_refused(model, field, digits):
    values = PRICE if model is ModelPrice else RATE
    assert model(**values | {field: Decimal(1).scaleb(-digits)})
    with pytest.raises(ValidationError):
        model(**values | {field: Decimal(1).scaleb(-digits - 1)})
