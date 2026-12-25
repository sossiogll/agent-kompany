from enum import StrEnum


class ErrorCode(StrEnum):
    DUPLICATE_PRICE = "duplicate_price"
    DUPLICATE_RATE = "duplicate_rate"


class CostError(Exception):
    """A failure with a stable code."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
