"""Running an admitted call in a sandbox of the extension, through the bridge (ADR 0005).

A tool runs only in a sandbox made at the revision the deployment in force checked, whose template grants the egress of
the manifest and nothing else. The call is made once and nothing of it is tried again, because it cannot be known whether
it happened. What comes out of the sandbox goes to the log quoted and never to a message of the core, apart from the
texts of the tool, which are the answer.
"""
import hashlib
import json
import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import uuid4

from pydantic import Field

from kompany.catalog import CatalogError, check_origin
from kompany.config import ExtensionSettings
from kompany.extensions import Answer, BridgeError, ask, definition, desired_templates, request
from kompany.kagent import (
    EgressRules,
    KagentError,
    KagentErrorCode,
    OutputTooLarge,
    Sandbox,
    Sandboxes,
    TemplateSpec,
    render_policy,
)
from kompany.mcp.errors import ExecutionCode
from kompany.mcp.execution import Call, Outcome

logger = logging.getLogger(__name__)

# A sandbox serves the calls of one session for a window and lives for two, so the one a call gets has at least a window
# left.
WINDOW_SECONDS = 1800
SANDBOX_SECONDS = 2 * WINDOW_SECONDS
MAX_SANDBOX_NAME = 200
# The output of the bridge: JSON may write a byte of the texts as six, and the rest of the answer is bounded.
BYTES_PER_TEXT_BYTE = 6
ANSWER_OVERHEAD_BYTES = 64 * 1024

MESSAGES = {
    ExecutionCode.EXTENSION_UNREACHABLE: "the extension cannot be reached now, try again",
    ExecutionCode.EXTENSION_CHANGED: (
        "what would run is not what was approved, so the tool was not run; the owner of the organization has to act"
    ),
    ExecutionCode.ORIGIN_NOT_ALLOWED: (
        "the extension needs an address the installation does not allow; whoever installed it has to act"
    ),
    ExecutionCode.TOOL_TIMEOUT: (
        "the tool took longer than the time it is allowed; it may have done its work, so check before trying again"
    ),
    ExecutionCode.RESPONSE_TOO_LARGE: "the answer of the tool is larger than allowed, ask for less",
    ExecutionCode.UNSUPPORTED_CONTENT: "the tool answered only with content that is not text",
    ExecutionCode.EXTENSION_FAILED: "the extension ended without a valid answer",
    ExecutionCode.TOOL_FAILED: "the tool reported an error without saying which",
}
# Unreachable once the process was asked for: a plain "try again" would have the model repeat what may have happened.
LOST_WHILE_RUNNING = (
    "the extension stopped answering while the tool was running; it may have done its work, so check before trying again"
)
NO_CONTENT = "the tool gave no content"
LEFT_OUT = "contents that are not text, left out of this answer: {}"


class _CallAnswer(Answer):
    outcome: Literal[
        "ok",
        "tool_failed",
        "unsupported_content",
        "extension_changed",
        "extension_failed",
        "tool_timeout",
        "response_too_large",
        "invalid_request",
    ]
    text: list[str]
    omitted: Annotated[int, Field(ge=0)]


class _Failed(Exception):
    """The call ends without the answer of its tool; what there was to log is logged."""

    def __init__(self, code: ExecutionCode, message: str) -> None:
        super().__init__(message)
        self.code = code


def _now() -> datetime:
    return datetime.now(UTC)


class SandboxExecutor:
    """`Executor` over the sandboxes of kagent; it keeps no state, so it serves any number of calls at once."""

    def __init__(
        self,
        sandboxes: Sandboxes,
        rules: EgressRules,
        settings: ExtensionSettings,
        now: Callable[[], datetime] = _now,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._sandboxes = sandboxes
        self._rules = rules
        self._settings = settings
        self._now = now
        self._monotonic = monotonic

    def execute(self, call: Call) -> Outcome:
        try:
            outcome = self._run(call)
        except _Failed as failed:
            outcome = Outcome((str(failed),), code=failed.code)
        logger.info(
            "tool call: organization=%s extension=%s version=%s tool=%s outcome=%s",
            call.organization_id,
            call.version.extension,
            call.version.version,
            call.tool,
            outcome.code or "ok",
        )
        return outcome

    def _run(self, call: Call) -> Outcome:
        runtime = call.version.runtime
        try:
            # Asked at every call: the installation may have taken an origin back since the deployment.
            for egress in runtime["egress"]:
                check_origin(egress["origin"], self._settings)
        except CatalogError as error:
            raise self._failed(call, ExecutionCode.ORIGIN_NOT_ALLOWED, str(error)) from None
        seconds = min(runtime["limits"]["timeout_seconds"], self._settings.max_timeout_seconds)
        max_bytes = min(runtime["limits"]["max_response_bytes"], self._settings.max_response_bytes)
        # What is before the process leaves it its whole time, and a second to read what it says.
        prepare_by = call.deadline - seconds - 1
        try:
            sandbox_id, file = self._prepare(call, seconds, max_bytes, prepare_by)
        except KagentError as error:
            raise self._failed(call, ExecutionCode.EXTENSION_UNREACHABLE, str(error)) from None
        try:
            answer, stderr = ask(
                self._sandboxes,
                sandbox_id,
                "call",
                file,
                seconds,
                BYTES_PER_TEXT_BYTE * max_bytes + ANSWER_OVERHEAD_BYTES,
                _CallAnswer,
                within=call.deadline - self._monotonic(),
            )
        except OutputTooLarge as error:
            raise self._failed(call, ExecutionCode.RESPONSE_TOO_LARGE, str(error)) from None
        except KagentError as error:
            if error.code == KagentErrorCode.REFUSED:
                raise self._failed(call, ExecutionCode.EXTENSION_FAILED, str(error)) from None
            self._log(call, ExecutionCode.EXTENSION_UNREACHABLE, str(error), b"")
            raise _Failed(ExecutionCode.EXTENSION_UNREACHABLE, LOST_WHILE_RUNNING) from None
        except BridgeError as error:
            raise self._failed(call, ExecutionCode.EXTENSION_FAILED, error.detail, error.stderr) from None
        return self._outcome(call, answer, stderr, max_bytes)

    def _prepare(self, call: Call, seconds: int, max_bytes: int, prepare_by: float) -> tuple[str, str]:
        """The sandbox of the call, proved to be the approved one, and the request file written in it."""
        version = call.version
        (template,) = desired_templates(call.organization_id, [version])
        # Every part of the request is the same for the same request_id, or kagent refuses it.
        window = int(self._now().timestamp()) // WINDOW_SECONDS
        key = json.dumps([call.session_id, call.checked.revision, template.name, window])
        sandbox = self._sandboxes.create(
            template.name,
            hashlib.sha256(key.encode()).hexdigest(),
            f"kompany-{version.extension}-{version.version}"[:MAX_SANDBOX_NAME],
            SANDBOX_SECONDS,
            within=self._left(prepare_by),
        )
        self._require_approved(call, template, sandbox, prepare_by)
        # A new name each time: the calls of a session share the sandbox, and may run at once.
        file = f"kompany-call-{uuid4()}.json"
        self._sandboxes.write_file(
            sandbox.id, file, self._request(call, seconds, max_bytes), within=self._left(prepare_by)
        )
        self._left(prepare_by)
        return sandbox.id, file

    def _left(self, prepare_by: float) -> float:
        left = prepare_by - self._monotonic()
        if left <= 0:
            raise KagentError(KagentErrorCode.UNREACHABLE, "no time is left to prepare the sandbox")
        return left

    def _require_approved(self, call: Call, template: TemplateSpec, sandbox: Sandbox, prepare_by: float) -> None:
        """Asked once the sandbox is there, so as little time as possible passes before the call.

        The list of policies is not part of the revision, and a policy added to it opens the sandboxes already running.
        """
        if sandbox.revision != call.checked.revision:
            raise self._failed(call, ExecutionCode.EXTENSION_CHANGED, "the sandbox is of another revision")
        expected = (template.name,) if template.destinations else ()
        if self._rules.template_policies(template.name, within=self._left(prepare_by)) != expected:
            raise self._failed(call, ExecutionCode.EXTENSION_CHANGED, "the template does not list the expected policies")
        if not template.destinations:
            return
        found = self._rules.policy(template.name, within=self._left(prepare_by))
        # The spec of a policy does not depend on the namespace.
        if found is None or _unordered(found) != _unordered(render_policy(template, "")["spec"]):
            raise self._failed(call, ExecutionCode.EXTENSION_CHANGED, "the egress policy is not the expected one")

    def _request(self, call: Call, seconds: int, max_bytes: int) -> bytes:
        (tool,) = (tool for tool in call.version.tools if tool.name == call.tool)
        try:
            return request(
                call.version.runtime,
                seconds,
                tool=definition(tool),
                arguments=call.arguments,
                max_response_bytes=max_bytes,
            )
        except (ValueError, RecursionError):
            # Not the exception: it quotes the arguments.
            raise self._failed(call, ExecutionCode.EXTENSION_FAILED, "the arguments cannot be written as JSON") from None

    def _outcome(self, call: Call, answer: _CallAnswer, stderr: bytes, max_bytes: int) -> Outcome:
        if not _consistent(answer, max_bytes):
            raise self._failed(call, ExecutionCode.EXTENSION_FAILED, "inconsistent answer", stderr)
        match answer.outcome:
            case "ok":
                texts = list(answer.text)
                if answer.omitted:
                    texts.append(LEFT_OUT.format(answer.omitted))
                return Outcome(tuple(texts) or (NO_CONTENT,))
            case "tool_failed":
                self._log(call, ExecutionCode.TOOL_FAILED, answer.detail, stderr)
                texts = tuple(answer.text) or (MESSAGES[ExecutionCode.TOOL_FAILED],)
                return Outcome(texts, code=ExecutionCode.TOOL_FAILED)
            case "invalid_request":
                # A fault of the core, not of the extension.
                code = ExecutionCode.EXTENSION_FAILED
                raise self._failed(call, code, answer.detail, stderr, level=logging.ERROR)
            case outcome:
                raise self._failed(call, ExecutionCode(outcome), answer.detail, stderr)

    def _failed(
        self,
        call: Call,
        code: ExecutionCode,
        detail: str,
        stderr: bytes = b"",
        level: int = logging.WARNING,
    ) -> _Failed:
        self._log(call, code, detail, stderr, level)
        return _Failed(code, MESSAGES[code])

    @staticmethod
    def _log(call: Call, code: ExecutionCode, detail: str, stderr: bytes, level: int = logging.WARNING) -> None:
        logger.log(
            level,
            "tool call of %s %s %s failed: code=%s detail=%r stderr=%r",
            call.version.extension,
            call.version.version,
            call.tool,
            code,
            detail,
            stderr,
        )


def _consistent(answer: _CallAnswer, max_bytes: int) -> bool:
    """Whether the fields agree with the outcome and the texts stay within what was asked."""
    if answer.text and answer.outcome not in ("ok", "tool_failed"):
        return False
    if answer.outcome == "unsupported_content" and not answer.omitted:
        return False
    return sum(len(text.encode()) for text in answer.text) <= max_bytes


def _unordered(spec: dict[str, Any]) -> dict[str, Any]:
    """A policy's spec with its destinations in an order of their own: theirs says nothing."""
    destinations = spec.get("destinations")
    if not isinstance(destinations, list):
        return spec
    return spec | {"destinations": sorted(destinations, key=lambda each: json.dumps(each, sort_keys=True))}
