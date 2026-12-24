"""The check of an extension before its version comes into force: in a sandbox of its template, the bridge starts the
server and compares the tools it lists with the approved ones. No tool is called.

What comes back from the sandbox is written by a program of someone else or next to it: it is read with limits, goes to
the log quoted, and no text of it reaches the message the owner reads, which names approved tools only.
"""
import json
import logging
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from kompany.catalog import ExtensionVersion
from kompany.kagent import KagentError, KagentErrorCode, OutputTooLarge, Sandboxes, TemplateSpec
from kompany.runs.rejection import DeploymentCode, Rejection

logger = logging.getLogger(__name__)

SCHEMA = 1
BRIDGE = "/kompany/bridge"
# Relative, so it is written in the workspace of the guest, where the process also starts.
REQUEST_FILE = "kompany-check.json"
MAX_SANDBOX_NAME = 200
# How much longer than the server's time the sandbox lives, so it outlasts the calls around the check and kagent
# removes it if the core never does.
TTL_MARGIN = 300
# How much longer than the server's time the process runs, so the bridge ends first and says what happened.
PROCESS_MARGIN = 5
MAX_ANSWER_BYTES = 256 * 1024
# The bounds the bridge keeps to.
MAX_DETAIL = 8192
MAX_EXTRA = 20
MAX_EXTRA_NAME = 128
# How many tools of each kind the message names: it is cut at its end when stored.
MAX_NAMED = 10


class _Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schema_: Annotated[int, Field(alias="schema", ge=SCHEMA, le=SCHEMA)]
    outcome: Literal["ok", "extension_changed", "extension_failed", "extension_timeout", "invalid_request"]
    missing: list[str]
    different: list[str]
    extra: Annotated[list[Annotated[str, Field(max_length=MAX_EXTRA_NAME)]], Field(max_length=MAX_EXTRA)]
    extra_count: Annotated[int, Field(ge=0)]
    detail: Annotated[str, Field(max_length=MAX_DETAIL)]


def check_extension(sandboxes: Sandboxes, template: TemplateSpec, version: ExtensionVersion) -> str:
    """The revision of the template at which the server of `version` offered every approved tool as approved.

    `Rejection` when it did not; `KagentError` when kagent could not make or prepare the sandbox, or cannot be reached.
    """
    seconds = version.runtime["limits"]["timeout_seconds"]
    # Never the same: kagent does not make again a sandbox deleted under a request_id, and a retry asked by the owner
    # counts the attempts from zero, so an id computed from them would come back.
    sandbox = sandboxes.create(
        template.name,
        str(uuid4()),
        f"kompany-check-{version.extension}-{version.version}"[:MAX_SANDBOX_NAME],
        seconds + TTL_MARGIN,
    )
    try:
        sandboxes.write_file(sandbox.id, REQUEST_FILE, _request(version))
        _judge(_ask(sandboxes, sandbox.id, version), version)
    finally:
        _delete(sandboxes, sandbox.id)
    return sandbox.revision


def _request(version: ExtensionVersion) -> bytes:
    request = {
        "schema": SCHEMA,
        "command": version.runtime["command"],
        "env": version.runtime["env"],
        "timeout_seconds": version.runtime["limits"]["timeout_seconds"],
        "tools": [
            {"name": tool.name, "description": tool.description, "input_schema": tool.input_schema}
            for tool in version.tools
        ],
    }
    return json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode()


def _ask(sandboxes: Sandboxes, sandbox_id: str, version: ExtensionVersion) -> _Answer:
    """Run the bridge and read what it says."""
    timeout = version.runtime["limits"]["timeout_seconds"] + PROCESS_MARGIN
    try:
        result = sandboxes.run(sandbox_id, [BRIDGE, "check", REQUEST_FILE], timeout, MAX_ANSWER_BYTES)
    except OutputTooLarge:
        raise _failed(version, "the check wrote too much") from None
    except KagentError as error:
        if error.code != KagentErrorCode.REFUSED:
            raise
        logger.warning("check of %s %s: %s", version.extension, version.version, error)
        raise _failed(version, "the check could not be run") from None
    if result.exit_code != 0:
        _log_failure(version, f"exit code {result.exit_code}", result.stderr)
        raise _failed(version, "the check ended with an error")
    try:
        answer = _Answer.model_validate_json(result.stdout)
    except ValidationError:
        _log_failure(version, "invalid answer", result.stderr)
        raise _failed(version, "the check gave an invalid answer") from None
    if answer.outcome != "ok":
        _log_failure(version, answer.detail, result.stderr)
    return answer


def _judge(answer: _Answer, version: ExtensionVersion) -> None:
    """Return when the tools are the approved ones."""
    named = {*answer.missing, *answer.different}
    # Only a change names tools, and only approved ones: anything else is not an answer of the bridge.
    if (answer.outcome == "extension_changed") != bool(named) or not named <= {tool.name for tool in version.tools}:
        raise _failed(version, "the check gave an invalid answer")
    if answer.outcome in ("ok", "extension_changed") and answer.extra_count:
        logger.info(
            "check of %s %s: tools beyond the approved ones count=%d names=%r",
            version.extension,
            version.version,
            answer.extra_count,
            answer.extra,
        )
    match answer.outcome:
        case "ok":
            return
        case "extension_changed":
            changes = [
                _named(kind, names) for kind, names in (("missing", answer.missing), ("different", answer.different)) if names
            ]
            raise Rejection(
                DeploymentCode.EXTENSION_CHANGED,
                f"{version.extension} {version.version}: the server's tools are not the approved ones; {'; '.join(changes)}",
            )
        case "extension_timeout":
            seconds = version.runtime["limits"]["timeout_seconds"]
            raise Rejection(
                DeploymentCode.EXTENSION_TIMEOUT,
                f"{version.extension} {version.version}: the server did not list its tools within {seconds} seconds",
            )
        case _:
            raise _failed(version, "the server's tools could not be listed")


def _named(kind: str, names: list[str]) -> str:
    text = f"{kind}: {', '.join(names[:MAX_NAMED])}"
    return f"{text} and {len(names) - MAX_NAMED} more" if len(names) > MAX_NAMED else text


def _failed(version: ExtensionVersion, why: str) -> Rejection:
    return Rejection(DeploymentCode.EXTENSION_FAILED, f"{version.extension} {version.version}: {why}")


def _log_failure(version: ExtensionVersion, detail: str, stderr: bytes) -> None:
    logger.warning("check of %s %s failed: detail=%r stderr=%r", version.extension, version.version, detail, stderr)


def _delete(sandboxes: Sandboxes, sandbox_id: str) -> None:
    """A sandbox that cannot be deleted goes at the end of its time to live, so it changes nothing of the check."""
    try:
        sandboxes.delete(sandbox_id)
    except KagentError as error:
        logger.warning("sandbox %r of a check is left to expire: code=%s %s", sandbox_id, error.code, error)
