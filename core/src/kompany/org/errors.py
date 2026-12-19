from collections.abc import Iterator
from contextlib import contextmanager
from enum import StrEnum

from sqlalchemy.exc import DataError, IntegrityError


class ErrorCode(StrEnum):
    UNSUPPORTED_SCHEMA = "unsupported_schema"
    INVALID_DOCUMENT = "invalid_document"
    DOCUMENT_TOO_LARGE = "document_too_large"
    ORG_CHART_CYCLE = "org_chart_cycle"
    UNKNOWN_ORGANIZATION = "unknown_organization"
    INVALID_VALUE = "invalid_value"
    MISSING_REFERENCE = "missing_reference"
    DUPLICATE = "duplicate"
    UNKNOWN_PROPOSAL = "unknown_proposal"
    ALREADY_APPROVED = "already_approved"
    STALE_PROPOSAL = "stale_proposal"
    NO_STATUTE = "no_statute"
    UNKNOWN_VERSION = "unknown_version"
    NOT_REJECTED = "not_rejected"
    NOT_IN_FORCE = "not_in_force"
    SNAPSHOT_MISMATCH = "snapshot_mismatch"


# What a statute can break in Postgres: check and not-null, a value the column type cannot hold, foreign key, unique.
SQLSTATE_CODES = {
    "23514": ErrorCode.INVALID_VALUE,
    "23502": ErrorCode.INVALID_VALUE,
    "22003": ErrorCode.INVALID_VALUE,
    "23503": ErrorCode.MISSING_REFERENCE,
    "23505": ErrorCode.DUPLICATE,
}


class StatuteError(Exception):
    """A failure with a stable code; `path` locates it in the document, `constraint` is the database's own name for it."""

    def __init__(
        self, code: ErrorCode, message: str, path: str | None = None, constraint: str | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.path = path
        self.constraint = constraint


@contextmanager
def statute_errors() -> Iterator[None]:
    """Turn the errors a statute can cause into typed ones; any other database error goes through."""
    try:
        yield
    except (IntegrityError, DataError) as error:
        code = SQLSTATE_CODES.get(error.orig.sqlstate)
        if code is None:
            raise
        diagnostics = error.orig.diag
        # Not chained: the original error carries the statement with the whole document as parameters.
        raise StatuteError(code, diagnostics.message_primary, constraint=diagnostics.constraint_name) from None
