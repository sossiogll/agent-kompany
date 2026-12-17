from enum import StrEnum


class ErrorCode(StrEnum):
    INVALID_SETUP_CODE = "invalid_setup_code"
    OWNER_EXISTS = "owner_exists"
    WEAK_PASSWORD = "weak_password"
    INVALID_PASSWORD = "invalid_password"
    INVALID_EMAIL = "invalid_email"
    INVALID_NAME = "invalid_name"
    INVALID_CREDENTIALS = "invalid_credentials"
    NOT_AUTHENTICATED = "not_authenticated"
    NOT_ALLOWED = "not_allowed"
    LOGIN_LOCKED = "login_locked"


class AccessError(Exception):
    """A failure with a stable code."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code


class LoginLocked(AccessError):
    def __init__(self, retry_after: int) -> None:
        super().__init__(ErrorCode.LOGIN_LOCKED, "too many failed logins, try again later")
        self.retry_after = retry_after
