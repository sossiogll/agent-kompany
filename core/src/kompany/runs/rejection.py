"""Why an approved version cannot come into force."""
from enum import StrEnum


class DeploymentCode(StrEnum):
    """Why a version was rejected, besides what kagent itself answers (`kagent_refused`, `kagent_open`, `kagent_unreachable`, an origin code)."""

    WARNING = "kagent_warning"
    NOT_READY = "kagent_not_ready"
    EGRESS = "egress_refused"
    EXTENSION_FAILED = "extension_failed"
    EXTENSION_TIMEOUT = "extension_timeout"
    EXTENSION_CHANGED = "extension_changed"


class Rejection(Exception):
    """A definitive failure of the version being applied; the message is stored for the owner to read."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
