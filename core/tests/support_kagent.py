"""A kagent that keeps its objects in memory, for the tests of whatever applies a statute to it.

It behaves as kagent does where the core depends on it: the generation grows only when the spec changes, and the
revision comes from the content of the spec, so the same content is the same revision.
"""
import copy
import hashlib
import json
from collections.abc import Mapping
from typing import Any

from kompany.kagent import AgentState, KagentError, KagentErrorCode


class FakeKagent:
    def __init__(self) -> None:
        self.objects: dict[str, dict[str, Any]] = {}
        # How the next status reads: "ready", "not_observed", "refused" or "warning".
        self.mode = "ready"
        self.unreachable = False

    def apply(self, obj: dict[str, Any]) -> None:
        self._reach()
        name = obj["metadata"]["name"]
        stored = self.objects.get(name)
        generation = 1 if stored is None else stored["metadata"]["generation"] + (stored["spec"] != obj["spec"])
        self.objects[name] = copy.deepcopy(obj) | {
            "metadata": copy.deepcopy(obj["metadata"]) | {"generation": generation}
        }

    def delete(self, name: str) -> None:
        self._reach()
        self.objects.pop(name, None)

    def agents(self, selector: Mapping[str, str]) -> list[AgentState]:
        self._reach()
        return [
            self._state(obj)
            for obj in self.objects.values()
            if selector.items() <= obj["metadata"].get("labels", {}).items()
        ]

    def revision(self, name: str) -> str:
        """The revision kagent would prepare for the object `name`."""
        return revision_of(self.objects[name]["spec"])

    def _reach(self) -> None:
        if self.unreachable:
            raise KagentError(KagentErrorCode.UNREACHABLE, "the fake kagent is unreachable")

    def _state(self, obj: dict[str, Any]) -> AgentState:
        name = obj["metadata"]["name"]
        generation = obj["metadata"]["generation"]
        revision = revision_of(obj["spec"])
        if self.mode == "not_observed":
            return AgentState(name, generation, None, None, None, (), ())
        if self.mode == "refused":
            condition = ("Ready", "False", "ToolsNotFound", "the server has no such tool")
            return AgentState(name, generation, generation, revision, None, (condition,), ())
        warnings = ("the harness cannot limit the tools",) if self.mode == "warning" else ()
        return AgentState(name, generation, generation, revision, revision, (("Ready", "True", "Ready", None),), warnings)


def revision_of(spec: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
