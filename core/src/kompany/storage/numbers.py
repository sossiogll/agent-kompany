from decimal import Decimal
from typing import Any


def exact_decimal(value: Any) -> Any:
    """A number as the exact decimal of the digits it was written with; a float is taken by what it prints.

    Anything else is left as it is, for the model to refuse.
    """
    if isinstance(value, bool) or not isinstance(value, int | float):
        return value
    return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)
