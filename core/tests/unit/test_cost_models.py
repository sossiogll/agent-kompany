from datetime import UTC, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from kompany.costs import ExchangeRate, ModelPrice, Usage

PRICE = {
    "model": "model-a",
    "currency": "USD",
    "input": 2,
    "output": 10.5,
    "cache_read": 0.1,
    "cache_write": None,
    "source": "the provider's page",
    "valid_from": "2026-12-01T00:00:00Z",
}
RATE = {"base": "USD", "quote": "EUR", "rate": 0.85, "source": "the bank", "valid_from": "2026-12-01T00:00:00Z"}


def test_a_number_keeps_the_digits_it_was_written_with():
    price = ModelPrice.model_validate(PRICE)
    assert (price.input, price.output, price.cache_read) == (Decimal(2), Decimal("10.5"), Decimal("0.1"))
    assert price.valid_from == datetime(2026, 12, 1, tzinfo=UTC)
    assert price.above_input_tokens == 0


@pytest.mark.parametrize("missing", ["cache_read", "cache_write", "source", "valid_from", "currency"])
def test_nothing_that_matters_is_filled_in_for_the_owner(missing):
    with pytest.raises(ValidationError, match=missing):
        ModelPrice.model_validate({key: value for key, value in PRICE.items() if key != missing})


@pytest.mark.parametrize(
    "change",
    [
        {"input": "2"},
        {"input": True},
        {"input": float("nan")},
        {"input": float("inf")},
        {"valid_from": "2026-12-01T00:00:00"},
        {"valid_from": "2026-12-01"},
        {"valid_from": 1_790_000_000},
        {"above_input_tokens": 1.0},
        {"surprise": 1},
    ],
)
def test_a_price_that_is_not_plainly_written_is_refused(change):
    with pytest.raises(ValidationError):
        ModelPrice.model_validate(PRICE | change)


def test_a_rate_joins_two_different_currencies():
    assert ExchangeRate.model_validate(RATE).rate == Decimal("0.85")
    with pytest.raises(ValidationError, match="two different currencies"):
        ExchangeRate.model_validate(RATE | {"quote": "USD"})


def test_the_cached_tokens_are_part_of_the_input():
    assert Usage(input_tokens=10, output_tokens=0, cache_read_tokens=6, cache_write_tokens=4)
    with pytest.raises(ValidationError, match="more than the input"):
        Usage(input_tokens=10, output_tokens=0, cache_read_tokens=6, cache_write_tokens=5)
