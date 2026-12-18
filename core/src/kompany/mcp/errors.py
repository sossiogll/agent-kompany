from enum import StrEnum


class AdmissionCode(StrEnum):
    """Why a call was not admitted. The codes are stable: the model reads them and the record keeps them."""

    UNKNOWN_REVISION = "unknown_revision"
    TOOL_NOT_GRANTED = "tool_not_granted"
    APPROVAL_REQUIRED = "approval_required"
    INVALID_ARGUMENTS = "invalid_arguments"
    ARGUMENT_NOT_ALLOWED = "argument_not_allowed"
    CAP_REACHED = "cap_reached"
