"""Sandboxes kept in memory, for the tests of whatever checks an extension.

`outcomes` says, by template, what running the check in a sandbox of it gives: a `ProcessResult`, an exception to raise,
or nothing for a check that passes. `failures` makes `create`, `write_file`, `run` or `delete` raise. `calls` keeps what
was asked, in order.
"""
import json
from collections.abc import Sequence

from kompany.kagent import ProcessResult, Sandbox


def answer(**changes) -> ProcessResult:
    """What the bridge says of a check, passed unless `changes` say otherwise."""
    fields = {
        "schema": 1, "outcome": "ok", "missing": [], "different": [], "extra": [], "extra_count": 0, "detail": "",
    } | changes
    return ProcessResult(0, json.dumps(fields).encode(), b"")


class FakeSandboxes:
    def __init__(self) -> None:
        self.outcomes: dict[str, ProcessResult | Exception] = {}
        self.failures: dict[str, Exception] = {}
        # (verb, ...) of every call, in order.
        self.calls: list[tuple] = []
        # The template of each sandbox ever made, and those not deleted.
        self.templates: dict[str, str] = {}
        self.alive: set[str] = set()

    def create(self, template: str, request_id: str, name: str, ttl_seconds: int) -> Sandbox:
        self.calls.append(("create", template, request_id, name, ttl_seconds))
        self._fail("create")
        sandbox_id = f"sandbox-{len(self.templates) + 1}"
        self.templates[sandbox_id] = template
        self.alive.add(sandbox_id)
        return Sandbox(sandbox_id, f"revision-of-{template}")

    def delete(self, sandbox_id: str) -> None:
        self.calls.append(("delete", sandbox_id))
        self._fail("delete")
        self.alive.remove(sandbox_id)

    def write_file(self, sandbox_id: str, path: str, content: bytes) -> None:
        self.calls.append(("write_file", sandbox_id, path, content))
        self._fail("write_file")

    def run(
        self, sandbox_id: str, command: Sequence[str], timeout_seconds: int, max_output_bytes: int
    ) -> ProcessResult:
        self.calls.append(("run", sandbox_id, list(command), timeout_seconds, max_output_bytes))
        self._fail("run")
        outcome = self.outcomes.get(self.templates[sandbox_id], answer())
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    def of(self, verb: str) -> list[tuple]:
        return [call[1:] for call in self.calls if call[0] == verb]

    def _fail(self, verb: str) -> None:
        if verb in self.failures:
            raise self.failures[verb]
