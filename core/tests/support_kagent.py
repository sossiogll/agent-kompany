"""A kagent that keeps its objects in memory, for the tests of whatever applies a statute to it.

It behaves as kagent does where the core depends on it: the generation grows only when the spec changes, and the
revision of an Agent comes from the content of the spec, so the same content is the same revision.

Changes are kept in a log whose length is the resource version, so a watch from a listing yields what happened after
it and ends, without waiting. `ready_after` makes the Agents report progress through a watch before they are ready, and
`expire_next_watch` makes the next watch fail as kagent does for a version it no longer holds.

The templates have a status of their own: ready, never ready, or with a policy that is not applied for `egress_reason`
until `template_reads_left` reads of them have been made. `calls` keeps the order of the writes and the deletions, and
`services` holds the Services the core may look up.
"""
import copy
import hashlib
import json
from collections.abc import Generator, Mapping
from typing import Any

from support_manifest import SETTINGS as EXTENSIONS

from kompany.config import KagentSettings
from kompany.kagent import KagentError, KagentErrorCode, Listing, ObjectKind, ObjectState, ServiceState

AGENT, TEMPLATE, POLICY = ObjectKind.AGENT, ObjectKind.SANDBOX_TEMPLATE, ObjectKind.EGRESS_POLICY

SETTINGS = KagentSettings(
    namespace="agents",
    harness="claude",
    mcp_server="core-mcp",
    api_url="https://k8s.example:6443",
    token_file="/token",
    ca_file="/ca.crt",
    ready_timeout=60,
    grpc_address="kagent.example:8083",
    grpc_timeout=5,
    worker_pool="pool",
    snapshot_location="s3://snapshots/kompany",
    extensions=EXTENSIONS,
)


def closed() -> None:
    """Stands in for the check that kagent's API is closed, which opens a channel."""


class FakeKagent:
    def __init__(self) -> None:
        self.objects: dict[tuple[ObjectKind, str], dict[str, Any]] = {}
        self.services: dict[tuple[str, str], ServiceState] = {}
        # (verb, kind, name) of every write and deletion, in order.
        self.calls: list[tuple[str, ObjectKind, str]] = []
        # How the next status of an Agent reads: "ready", "not_observed", "refused" or "warning".
        self.mode = "ready"
        # The condition a "refused" status reports as false.
        self.refused_condition = "Accepted"
        self.unreachable = False
        # The number of watch events kagent sends before its Agents are ready.
        self.ready_after = 0
        self.expire_next_watch = False
        # Whether the templates ever get ready; the reason their policies are not applied while `template_reads_left`
        # lists or watches of them are still to come.
        self.template_ready = True
        self.egress_reason: str | None = None
        self.template_reads_left = 0
        self._changes: list[tuple[ObjectKind, str]] = []
        self._delivered = 0

    def apply(self, obj: dict[str, Any]) -> ObjectState:
        self._reach()
        kind, name = ObjectKind(obj["kind"]), obj["metadata"]["name"]
        stored = self.objects.get((kind, name))
        changed = stored is None or stored["spec"] != obj["spec"]
        generation = 1 if stored is None else stored["metadata"]["generation"] + changed
        self.objects[kind, name] = copy.deepcopy(obj) | {
            "metadata": copy.deepcopy(obj["metadata"]) | {"generation": generation}
        }
        self.calls.append(("apply", kind, name))
        if changed:
            self._changes.append((kind, name))
        return self._state(kind, self.objects[kind, name])

    def delete(self, kind: ObjectKind, name: str) -> None:
        self._reach()
        self.calls.append(("delete", kind, name))
        self.objects.pop((kind, name), None)

    def listing(self, kind: ObjectKind, selector: Mapping[str, str]) -> Listing:
        self._reach()
        states = tuple(self._state(kind, obj) for obj in self._selected(kind, selector))
        self._read(kind)
        return Listing(states, resource_version=str(len(self._changes)))

    def watch(
        self, kind: ObjectKind, selector: Mapping[str, str], resource_version: str, timeout_seconds: int
    ) -> Generator[ObjectState]:
        self._reach()
        if self.expire_next_watch:
            self.expire_next_watch = False
            raise KagentError(KagentErrorCode.EXPIRED, "the fake kagent no longer holds that version")
        if kind == AGENT and self._delivered < self.ready_after:
            self._changes.extend((kind, obj["metadata"]["name"]) for obj in self._selected(kind, selector))
        if kind == TEMPLATE and self.template_reads_left:
            self._changes.extend((kind, obj["metadata"]["name"]) for obj in self._selected(kind, selector))
            self._read(kind)
        for changed, name in self._changes[int(resource_version) :]:
            obj = self.objects.get((changed, name))
            if changed == kind and obj is not None and self._matches(obj, selector):
                self._delivered += 1
                yield self._state(kind, obj)

    def service(self, namespace: str, name: str) -> ServiceState | None:
        self._reach()
        return self.services.get((namespace, name))

    def names(self, kind: ObjectKind) -> set[str]:
        return {name for found, name in self.objects if found == kind}

    def revision(self, name: str) -> str:
        """The revision kagent would prepare for the Agent `name`."""
        return revision_of(self.objects[AGENT, name]["spec"])

    def _reach(self) -> None:
        if self.unreachable:
            raise KagentError(KagentErrorCode.UNREACHABLE, "the fake kagent is unreachable")

    def _read(self, kind: ObjectKind) -> None:
        if kind == TEMPLATE and self.template_reads_left:
            self.template_reads_left -= 1

    def _selected(self, kind: ObjectKind, selector: Mapping[str, str]) -> list[dict[str, Any]]:
        return [obj for (found, _), obj in self.objects.items() if found == kind and self._matches(obj, selector)]

    @staticmethod
    def _matches(obj: dict[str, Any], selector: Mapping[str, str]) -> bool:
        return selector.items() <= obj["metadata"].get("labels", {}).items()

    def _state(self, kind: ObjectKind, obj: dict[str, Any]) -> ObjectState:
        name = obj["metadata"]["name"]
        generation = obj["metadata"]["generation"]
        if kind == TEMPLATE:
            return ObjectState(name, generation, generation, None, None, self._template_conditions(), ())
        if kind == POLICY:
            return ObjectState(name, generation, generation, None, None, (), ())
        revision = revision_of(obj["spec"])
        if self.mode == "not_observed":
            return ObjectState(name, generation, None, None, None, (), ())
        if self.mode == "refused":
            condition = (self.refused_condition, "False", "ToolsNotFound", "the server has no such tool")
            return ObjectState(name, generation, generation, revision, None, (condition,), ())
        if self._delivered < self.ready_after:
            condition = ("Ready", "False", "Progressing", "preparing the revision")
            return ObjectState(name, generation, generation, revision, None, (condition,), ())
        warnings = ("the harness cannot limit the tools",) if self.mode == "warning" else ()
        return ObjectState(name, generation, generation, revision, revision, (("Ready", "True", "Ready", None),), warnings)

    def _template_conditions(self) -> tuple[tuple[str, str, str | None, str | None], ...]:
        """The two conditions are independent, as kagent keeps them: a template may be ready without its policies."""
        egress = ("EgressPoliciesApplied", "True", "Applied", None)
        if self.egress_reason and self.template_reads_left:
            egress = ("EgressPoliciesApplied", "False", self.egress_reason, "the policy is not applied")
        ready = ("Ready", "True", "Prepared", None)
        if not self.template_ready:
            ready = ("Ready", "False", "Preparing", "preparing the image")
        return egress, ready


def revision_of(spec: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
