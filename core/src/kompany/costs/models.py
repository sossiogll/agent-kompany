"""What the owner declares (prices and exchange rates) and what a model call used, as strict models.

The limits are the database's own, repeated here so that a value is refused before it is asked; the tests keep the two
sides in agreement.
"""
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Self

from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator

from kompany.storage.numbers import exact_decimal
from kompany.storage.text import NO_NUL

CURRENCY = r"^[A-Z]{3}$"
# The name a runtime reports: visible ASCII, so two names that look the same are the same.
MODEL = r"^[!-~]{1,200}$"
MAX_SOURCE_LENGTH = 500
MAX_TOKENS = 10**9
MAX_PRICE = Decimal(100_000)
PRICE_DECIMALS = 6
MAX_RATE = Decimal(1_000_000)
RATE_DECIMALS = 8


def _instant(value: Any) -> Any:
    return datetime.fromisoformat(value) if isinstance(value, str) else value


Currency = Annotated[str, StringConstraints(pattern=CURRENCY)]
Source = Annotated[str, StringConstraints(min_length=1, max_length=MAX_SOURCE_LENGTH, pattern=NO_NUL)]
Instant = Annotated[AwareDatetime, BeforeValidator(_instant)]
Tokens = Annotated[int, Field(ge=0, le=MAX_TOKENS)]
Price = Annotated[Decimal, Field(ge=0, le=MAX_PRICE, decimal_places=PRICE_DECIMALS), BeforeValidator(exact_decimal)]
Rate = Annotated[Decimal, Field(gt=0, le=MAX_RATE, decimal_places=RATE_DECIMALS), BeforeValidator(exact_decimal)]


class Part(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class ModelPrice(Part):
    """What a million tokens of a model cost from `valid_from` on, for the calls with more than `above_input_tokens`.

    A cache price that is None is not declared, which differs from free: a call that uses the cache then has an unknown
    cost.
    """

    model: Annotated[str, StringConstraints(pattern=MODEL)]
    currency: Currency
    above_input_tokens: Tokens = 0
    input: Price
    output: Price
    cache_read: Price | None
    cache_write: Price | None
    source: Source
    valid_from: Instant


class ExchangeRate(Part):
    """How much of `quote` one unit of `base` is worth from `valid_from` on."""

    base: Currency
    quote: Currency
    rate: Rate
    source: Source
    valid_from: Instant

    @model_validator(mode="after")
    def _two_currencies(self) -> Self:
        if self.base == self.quote:
            raise ValueError("a rate joins two different currencies")
        return self


class Usage(Part):
    """The tokens of one model call. `input_tokens` counts the cached ones too, read and written."""

    input_tokens: Tokens
    output_tokens: Tokens
    cache_read_tokens: Tokens = 0
    cache_write_tokens: Tokens = 0

    @model_validator(mode="after")
    def _cached_within_input(self) -> Self:
        if self.cache_read_tokens + self.cache_write_tokens > self.input_tokens:
            raise ValueError("the cached tokens are more than the input tokens")
        return self
