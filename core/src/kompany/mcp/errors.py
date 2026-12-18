from enum import StrEnum


class AdmissionCode(StrEnum):
    """Why a call was not admitted. The codes are stable: the model reads them and the record keeps them."""

    UNKNOWN_REVISION = "unknown_revision"
    TOOL_NOT_GRANTED = "tool_not_granted"
    APPROVAL_REQUIRED = "approval_required"
    INVALID_ARGUMENTS = "invalid_arguments"
    ARGUMENT_NOT_ALLOWED = "argument_not_allowed"
    CAP_REACHED = "cap_reached"


class ServerCode(StrEnum):
    """Why the server did not do what it was asked outside admission: the answers of the HTTP layer and of the failures.

    `unknown_revision` belongs to `AdmissionCode`.
    """

    IDENTITY_UNREACHABLE = "identity_unreachable"
    UNKNOWN_IDENTITY = "unknown_identity"
    TOOL_UNAVAILABLE = "tool_unavailable"
    UNAUTHENTICATED = "unauthenticated"
    KEYS_UNAVAILABLE = "keys_unavailable"
    INTERNAL_ERROR = "internal_error"
    METHOD_NOT_ALLOWED = "method_not_allowed"
    NOT_FOUND = "not_found"
