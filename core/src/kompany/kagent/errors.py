from enum import StrEnum


class KagentErrorCode(StrEnum):
    UNREACHABLE = "kagent_unreachable"
    REFUSED = "kagent_refused"
    EXPIRED = "kagent_expired"
    UNKNOWN_IDENTITY = "unknown_identity"
    OPEN = "kagent_open"


class KagentError(Exception):
    """A failure of the Kubernetes API or of kagent, with a stable code.

    `kagent_unreachable` is worth retrying later (no answer, a server error, too many requests); `kagent_refused` is
    definitive until something changes on either side; `kagent_expired` says a watch started from a resource version that
    kagent no longer holds, so the caller lists again and watches from the new version. `unknown_identity` is the answer of
    the identity lookup to a token it does not recognise: definitive, unlike an unreachable kagent. `kagent_open` says
    its API answered a call without a credential, so nothing it holds is protected: definitive until the installation
    is fixed. The message never carries a header or the token.
    """

    def __init__(self, code: KagentErrorCode, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
