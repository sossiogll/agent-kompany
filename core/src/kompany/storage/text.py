from typing import Any

# The pattern of a text Postgres can store: it has no way to keep a NUL.
NO_NUL = r"^[^\x00]*$"


def contains_nul(value: Any) -> bool:
    """Whether a JSON value holds a NUL character anywhere, keys included: Postgres cannot store it in text or jsonb."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, list):
        return any(contains_nul(item) for item in value)
    if isinstance(value, dict):
        return any(contains_nul(key) or contains_nul(item) for key, item in value.items())
    return False
