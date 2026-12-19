from enum import StrEnum


class ErrorCode(StrEnum):
    INVALID_EXTENSION_NAME = "invalid_extension_name"
    RESERVED_EXTENSION_NAME = "reserved_extension_name"
    INVALID_VERSION = "invalid_version"
    INVALID_TOOL_NAME = "invalid_tool_name"
    EXPOSED_NAME_TOO_LONG = "exposed_name_too_long"
    DUPLICATE_TOOL = "duplicate_tool"
    NO_TOOLS = "no_tools"
    TOO_MANY_TOOLS = "too_many_tools"
    INVALID_DESCRIPTION = "invalid_description"
    DESCRIPTION_TOO_LONG = "description_too_long"
    INVALID_INPUT_SCHEMA = "invalid_input_schema"
    INPUT_SCHEMA_TOO_LARGE = "input_schema_too_large"
    INVALID_ORIGIN = "invalid_origin"
    ORIGIN_NOT_ALLOWED = "origin_not_allowed"
    DUPLICATE_ORIGIN = "duplicate_origin"
    RESERVED_ENVIRONMENT_VARIABLE = "reserved_environment_variable"
    LIMIT_TOO_HIGH = "limit_too_high"
    VERSION_CONFLICT = "version_conflict"
    UNKNOWN_VERSION = "unknown_version"


class CatalogError(Exception):
    """A failure with a stable code."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
