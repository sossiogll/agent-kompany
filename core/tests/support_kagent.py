"""A kagent that keeps its objects in memory, for the tests of whatever applies a statute to it.

It behaves as kagent does where the core depends on it: the generation grows only when the spec changes, and the
revision comes from the content of the spec, so the same content is the same revision.

Changes are kept in a log whose length is the resource version, so a watch from a listing yields what happened after
it and ends, without waiting. `ready_after` makes the Agents report progress through a watch before they are ready, and
`expire_next_watch` makes the next watch fail as kagent does for a version it no longer holds.
"""
import copy
import hashlib
import json
from collections.abc import Generator, Mapping
from typing import Any

from kompany.kagent import AgentState, KagentError, KagentErrorCode, Listing


class FakeKagent:
    def __init__(self) -> None:
        self.objects: dict[str, dict[str, Any]] = {}
        # How the next status reads: "ready", "not_observed", "refused" or "warning".
        self.mode = "ready"
        # The condition a "refused" status reports as false.
        self.refused_condition = "Accepted"
        self.unreachable = False
        # The number of watch events kagent sends before its Agents are ready.
        self.ready_after = 0
        self.expire_next_watch = False
        self._changes: list[str] = []
        self._delivered = 0

    def apply(self, obj: dict[str, Any]) -> AgentState:
        self._reach()
        name = obj["metadata"]["name"]
        stored = self.objects.get(name)
        changed = stored is None or stored["spec"] != obj["spec"]
        generation = 1 if stored is None else stored["metadata"]["generation"] + changed
        self.objects[name] = copy.deepcopy(obj) | {
            "metadata": copy.deepcopy(obj["metadata"]) | {"generation": generation}
        }
        if changed:
            self._changes.append(name)
        return self._state(self.objects[name])

    def delete(self, name: str) -> None:
        self._reach()
        self.objects.pop(name, None)

    def agents(self, selector: Mapping[str, str]) -> Listing:
        self._reach()
        return Listing(
            tuple(self._state(obj) for obj in self._selected(selector)), resource_version=str(len(self._changes))
        )

    def watch(self, selector: Mapping[str, str], resource_version: str, timeout_seconds: int) -> Generator[AgentState]:
        self._reach()
        if self.expire_next_watch:
            self.expire_next_watch = False
            raise KagentError(KagentErrorCode.EXPIRED, "the fake kagent no longer holds that version")
        if self._delivered < self.ready_after:
            self._changes.extend(obj["metadata"]["name"] for obj in self._selected(selector))
        for name in self._changes[int(resource_version) :]:
            obj = self.objects.get(name)
            if obj is not None and self._matches(obj, selector):
                self._delivered += 1
                yield self._state(obj)

    def revision(self, name: str) -> str:
        """The revision kagent would prepare for the object `name`."""
        return revision_of(self.objects[name]["spec"])

    def _reach(self) -> None:
        if self.unreachable:
            raise KagentError(KagentErrorCode.UNREACHABLE, "the fake kagent is unreachable")

    def _selected(self, selector: Mapping[str, str]) -> list[dict[str, Any]]:
        return [obj for obj in self.objects.values() if self._matches(obj, selector)]

    @staticmethod
    def _matches(obj: dict[str, Any], selector: Mapping[str, str]) -> bool:
        return selector.items() <= obj["metadata"].get("labels", {}).items()

    def _state(self, obj: dict[str, Any]) -> AgentState:
        name = obj["metadata"]["name"]
        generation = obj["metadata"]["generation"]
        revision = revision_of(obj["spec"])
        if self.mode == "not_observed":
            return AgentState(name, generation, None, None, None, (), ())
        if self.mode == "refused":
            condition = (self.refused_condition, "False", "ToolsNotFound", "the server has no such tool")
            return AgentState(name, generation, generation, revision, None, (condition,), ())
        if self._delivered < self.ready_after:
            condition = ("Ready", "False", "Progressing", "preparing the revision")
            return AgentState(name, generation, generation, revision, None, (condition,), ())
        warnings = ("the harness cannot limit the tools",) if self.mode == "warning" else ()
        return AgentState(name, generation, generation, revision, revision, (("Ready", "True", "Ready", None),), warnings)


def revision_of(spec: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
