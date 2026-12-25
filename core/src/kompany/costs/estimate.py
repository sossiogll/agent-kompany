"""What a model call costs at the declared prices, in the currency of a budget.

The estimate never invents: a price or a rate that was not declared makes the cost unknown, with the reason. The price
is chosen call by call, because some models cost more past a certain size of the request.
"""
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_CEILING, Decimal, localcontext
from enum import StrEnum

from sqlalchemy import Connection, Row, or_, select

from kompany.costs.models import Usage
from kompany.storage.tables import exchange_rate, model_price

TOKENS_PER_PRICE = 1_000_000
# Rounded up, so that the sum of many small calls does not fall below what they cost.
COST_STEP = Decimal("1e-10")
# Enough digits for the largest tokens, price and rate multiplied exactly: only the last step rounds.
EXACT_DIGITS = 60


class UnknownReason(StrEnum):
    PRICE_MISSING = "price_missing"
    CACHE_PRICE_MISSING = "cache_price_missing"
    RATE_MISSING = "rate_missing"


@dataclass(frozen=True)
class Cost:
    """The amount in the currency asked for, and the rows it comes from; no rate when the price is already in it."""

    amount: Decimal
    price_id: int
    rate_id: int | None


def estimate(connection: Connection, model: str, usage: Usage, at: datetime, currency: str) -> Cost | UnknownReason:
    price = _price_at(connection, model, usage.input_tokens, at)
    if price is None:
        return UnknownReason.PRICE_MISSING
    if (usage.cache_read_tokens and price.cache_read is None) or (usage.cache_write_tokens and price.cache_write is None):
        return UnknownReason.CACHE_PRICE_MISSING
    rate = None
    if price.currency != currency:
        rate = _rate_at(connection, price.currency, currency, at)
        if rate is None:
            return UnknownReason.RATE_MISSING
    uncached = usage.input_tokens - usage.cache_read_tokens - usage.cache_write_tokens
    with localcontext(prec=EXACT_DIGITS):
        amount = (
            uncached * price.input
            + usage.output_tokens * price.output
            + usage.cache_read_tokens * (price.cache_read or 0)
            + usage.cache_write_tokens * (price.cache_write or 0)
        ) / TOKENS_PER_PRICE
        if rate is not None:
            amount *= rate.rate
        return Cost(amount.quantize(COST_STEP, ROUND_CEILING), price.id, None if rate is None else rate.id)


def _price_at(connection: Connection, model: str, input_tokens: int, at: datetime) -> Row | None:
    """The highest size the call is past, at its latest price; the price above 0 is for every call, an empty one too."""
    size = model_price.c.above_input_tokens
    return connection.execute(
        select(model_price)
        .where(model_price.c.model == model, model_price.c.valid_from <= at, or_(size == 0, size < input_tokens))
        .order_by(size.desc(), model_price.c.valid_from.desc())
        .limit(1)
    ).first()


def _rate_at(connection: Connection, base: str, quote: str, at: datetime) -> Row | None:
    """The declared rate in that direction only: the inverse of another one would be a number nobody declared."""
    return connection.execute(
        select(exchange_rate.c.id, exchange_rate.c.rate)
        .where(exchange_rate.c.base == base, exchange_rate.c.quote == quote, exchange_rate.c.valid_from <= at)
        .order_by(exchange_rate.c.valid_from.desc())
        .limit(1)
    ).first()
