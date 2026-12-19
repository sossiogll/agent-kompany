"""The `Agent` objects of kagent: what the core wants written."""
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from kompany.kagent.objects import API_VERSION, ObjectKind


@dataclass(frozen=True)
class AgentSpec:
    name: str
    labels: Mapping[str, str]
    annotations: Mapping[str, str]
    system_prompt: str
    model_config: str
    free_tools: tuple[str, ...]
    approval_tools: tuple[str, ...]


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
        "kind": ObjectKind.AGENT,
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
