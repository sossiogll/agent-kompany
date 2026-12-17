"""The `Agent` objects of kagent: what the core wants written, and what kagent says about what it holds."""
import hashlib
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

API_VERSION = "api.kagent.dev/v1alpha3"
KIND = "Agent"
NAME_PREFIX = "ka-"
NAME_DIGEST_LENGTH = 20


@dataclass(frozen=True)
class AgentSpec:
    name: str
    labels: Mapping[str, str]
    annotations: Mapping[str, str]
    system_prompt: str
    model_config: str
    free_tools: tuple[str, ...]
    approval_tools: tuple[str, ...]


@dataclass(frozen=True)
class AgentState:
    """What kagent reports for an Agent; a field kagent has not written yet is None, and conditions are empty."""

    name: str
    generation: int | None
    observed_generation: int | None
    desired_revision: str | None
    latest_successful_revision: str | None
    # (type, status, reason, message)
    conditions: tuple[tuple[str, str, str | None, str | None], ...]
    warnings: tuple[str, ...]


@dataclass(frozen=True)
class Listing:
    """The Agents kagent holds for a selector, and the version of the list: a watch started from it misses nothing."""

    states: tuple[AgentState, ...]
    resource_version: str


def agent_name(*parts: str) -> str:
    """A name that fits Kubernetes' 63 characters for any ids: the same parts always give the same name."""
    return NAME_PREFIX + hashlib.sha256("/".join(parts).encode()).hexdigest()[:NAME_DIGEST_LENGTH]


def render(spec: AgentSpec, namespace: str, harness: str, mcp_server: str) -> dict[str, Any]:
    """The `Agent` object for `spec`.

    A binding is written only for a list that is not empty: kagent exposes every tool of the server for a binding
    with none listed, so an empty one would grant what the statute never did.
    """
    tools = [
        _binding(mcp_server, names, **extra)
        for names, extra in ((spec.free_tools, {}), (spec.approval_tools, {"requireApproval": True}))
        if names
    ]
    return {
        "apiVersion": API_VERSION,
        "kind": KIND,
        "metadata": {
            "name": spec.name,
            "namespace": namespace,
            "labels": dict(spec.labels),
            "annotations": dict(spec.annotations),
        },
        "spec": {
            "harnessRef": {"name": harness},
            "template": {
                "inline": {
                    "systemPrompt": spec.system_prompt,
                    "modelConfig": {"name": spec.model_config},
                    "tools": tools,
                }
            },
        },
    }


def _binding(mcp_server: str, names: tuple[str, ...], **extra: bool) -> dict[str, Any]:
    return {"mcp": {"server": {"kind": "RemoteMCPServer", "name": mcp_server}, "tools": list(names), **extra}}
