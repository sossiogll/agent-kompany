"""Sandboxes and egress rules kept in memory, for the tests of whatever checks an extension or calls its tools.

`outcomes` says, by template, what running the bridge in a sandbox of it gives: a `ProcessResult`, an exception to raise,
or nothing for a check that passes. `failures` makes `create`, `write_file`, `run` or `delete` raise. `calls` keeps what
was asked, in order, and `bounds` the `within` of each; `after`, when set, runs after every call with its verb.

As kagent, `create` gives the same sandbox for the same input under the same `request_id`, refuses another input under
it and a sandbox that was deleted.
"""
import json
import threading
from collections.abc import Sequence

from kompany.kagent import KagentError, KagentErrorCode, ProcessResult, Sandbox, TemplateSpec, render_policy


def answer(**changes) -> ProcessResult:
    """What the bridge says of a check, passed unless `changes` say otherwise."""
    fields = {
        "schema": 1, "outcome": "ok", "missing": [], "different": [], "extra": [], "extra_count": 0, "detail": "",
    } | changes
    return ProcessResult(0, json.dumps(fields).encode(), b"")


def reply(**changes) -> ProcessResult:
    """What the bridge says of a call, a text unless `changes` say otherwise."""
    fields = {"schema": 1, "outcome": "ok", "text": ["done"], "omitted": 0, "detail": ""} | changes
    return ProcessResult(0, json.dumps(fields).encode(), b"")


def _within(within: float | None) -> None:
    if within is not None and within <= 0:
        raise KagentError(KagentErrorCode.UNREACHABLE, "no time is left to ask kagent")


class _Recorder:
    def __init__(self, calls: list[tuple]) -> None:
        self.calls = calls
        self.bounds: list[tuple[str, float | None]] = []
        self.failures: dict[str, Exception] = {}
        self.after = None

    def of(self, verb: str) -> list[tuple]:
        return [call[1:] for call in self.calls if call[0] == verb]

    def _asked(self, verb: str, within: float | None, *what) -> None:
        _within(within)
        self.calls.append((verb, *what))
        self.bounds.append((verb, within))
        if self.after is not None:
            self.after(verb)
        if verb in self.failures:
            raise self.failures[verb]


class FakeSandboxes(_Recorder):
    def __init__(self) -> None:
        super().__init__([])
        self.outcomes: dict[str, ProcessResult | Exception] = {}
        self.revisions: dict[str, str] = {}
        # The template of each sandbox ever made, and those not deleted.
        self.templates: dict[str, str] = {}
        self.alive: set[str] = set()
        self._requests: dict[str, tuple[tuple, str]] = {}
        self._lock = threading.Lock()

    def create(
        self, template: str, request_id: str, name: str, ttl_seconds: int, *, within: float | None = None
    ) -> Sandbox:
        self._asked("create", within, template, request_id, name, ttl_seconds)
        asked = (template, name, ttl_seconds)
        with self._lock:
            if request_id not in self._requests:
                sandbox_id = f"sandbox-{len(self.templates) + 1}"
                self.templates[sandbox_id] = template
                self.alive.add(sandbox_id)
                self._requests[request_id] = (asked, sandbox_id)
            found, sandbox_id = self._requests[request_id]
            if found != asked or sandbox_id not in self.alive:
                raise KagentError(KagentErrorCode.REFUSED, "kagent answered ALREADY_EXISTS")
        return Sandbox(sandbox_id, self.revisions.get(template, f"revision-of-{template}"))

    def delete(self, sandbox_id: str) -> None:
        self._asked("delete", None, sandbox_id)
        self.alive.remove(sandbox_id)

    def write_file(self, sandbox_id: str, path: str, content: bytes, *, within: float | None = None) -> None:
        self._asked("write_file", within, sandbox_id, path, content)

    def run(
        self,
        sandbox_id: str,
        command: Sequence[str],
        timeout_seconds: int,
        max_output_bytes: int,
        *,
        within: float | None = None,
    ) -> ProcessResult:
        self._asked("run", within, sandbox_id, list(command), timeout_seconds, max_output_bytes)
        outcome = self.outcomes.get(self.templates[sandbox_id], answer())
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class FakeEgressRules(_Recorder):
    """What kagent holds of the egress of each template; `calls` may be shared with the sandboxes, to see the order."""

    def __init__(self, calls: list[tuple] | None = None) -> None:
        super().__init__([] if calls is None else calls)
        self.templates: dict[str, tuple[str, ...]] = {}
        self.policies: dict[str, dict] = {}

    def approve(self, template: TemplateSpec) -> None:
        """Hold what `runs` writes for `template`."""
        self.templates[template.name] = (template.name,) if template.destinations else ()
        if template.destinations:
            self.policies[template.name] = render_policy(template, "agents")["spec"]

    def template_policies(self, name: str, within: float | None = None) -> tuple[str, ...] | None:
        self._asked("template_policies", within, name)
        return self.templates.get(name)

    def policy(self, name: str, within: float | None = None) -> dict | None:
        self._asked("policy", within, name)
        return self.policies.get(name)
