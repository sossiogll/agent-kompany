"""The bridge of an extension's sandbox as the core speaks to it: how a request is written and how its one answer is read.

What comes back is written by a program of someone else or next to it: it is read with limits and by a strict model.
"""
import json
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from kompany.catalog import Tool
from kompany.kagent import Sandboxes

SCHEMA = 1
BRIDGE = "/kompany/bridge"
# How much longer than the server's time the process runs, so the bridge ends first and says what happened.
PROCESS_MARGIN = 5
# The bound the bridge keeps to.
MAX_DETAIL = 8192


class Answer(BaseModel):
    """What every answer of the bridge holds; each command adds its own fields."""

    model_config = ConfigDict(extra="forbid", strict=True)

    schema_: Annotated[int, Field(alias="schema", ge=SCHEMA, le=SCHEMA)]
    detail: Annotated[str, Field(max_length=MAX_DETAIL)]


class BridgeError(Exception):
    """The bridge gave no answer to read. The message is a sentence of the core that says what it did instead, to follow
    the name of what was asked; `detail` and `stderr` are for the log only."""

    def __init__(self, message: str, detail: str, stderr: bytes) -> None:
        super().__init__(message)
        self.detail = detail
        self.stderr = stderr


def request(runtime: dict[str, Any], timeout_seconds: int, **fields: Any) -> bytes:
    """The request file of a command: what starts the server of `runtime`, then what the command asks.

    `ValueError` or `RecursionError` when it cannot be written as JSON in UTF-8: nothing is altered to make it fit.
    """
    body = {
        "schema": SCHEMA,
        "command": runtime["command"],
        "env": runtime["env"],
        "timeout_seconds": timeout_seconds,
        **fields,
    }
    return json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def definition(tool: Tool) -> dict[str, Any]:
    """An approved tool as the bridge compares it with the server's."""
    return {"name": tool.name, "description": tool.description, "input_schema": tool.input_schema}


def ask[T: Answer](
    sandboxes: Sandboxes,
    sandbox_id: str,
    command: str,
    file: str,
    seconds: int,
    max_bytes: int,
    answer_type: type[T],
    within: float | None = None,
) -> tuple[T, bytes]:
    """Run the bridge on a request file, once, and read what it says; the end of its standard error comes with it.

    `BridgeError` when it ended in error or said something else; `KagentError` and `OutputTooLarge` as `Sandboxes.run`
    raises them.
    """
    result = sandboxes.run(sandbox_id, [BRIDGE, command, file], seconds + PROCESS_MARGIN, max_bytes, within=within)
    if result.exit_code != 0:
        raise BridgeError("ended with an error", f"exit code {result.exit_code}", result.stderr)
    try:
        return answer_type.model_validate_json(result.stdout), result.stderr
    except ValidationError:
        raise BridgeError("gave an invalid answer", "invalid answer", result.stderr) from None
