from enum import StrEnum


class ErrorCode(StrEnum):
    UNKNOWN_TASK = "unknown_task"
    UNKNOWN_AGENT = "unknown_agent"
    NO_PHASE = "no_phase"
    WRONG_STATE = "wrong_state"
    STALE_PLAN = "stale_plan"


class TaskError(Exception):
    """A failure with a stable code."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
