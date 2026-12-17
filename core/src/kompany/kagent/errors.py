from enum import StrEnum


class KagentErrorCode(StrEnum):
    UNREACHABLE = "kagent_unreachable"
    REFUSED = "kagent_refused"
    EXPIRED = "kagent_expired"


class KagentError(Exception):
    """A failure of the Kubernetes API or of kagent, with a stable code.

    `kagent_unreachable` is worth retrying later (no answer, a server error, too many requests); `kagent_refused` is
    definitive until something changes on either side; `kagent_expired` says a watch started from a resource version that
    kagent no longer holds, so the caller lists again and watches from the new version. The message never carries a header or the token.
    """

    def __init__(self, code: KagentErrorCode, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
