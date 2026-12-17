"""What kagent should hold for a statute: an Agent for every agent and every phase of it, nothing else."""
from typing import Any
from uuid import UUID

from kompany.kagent import AgentSpec, agent_name

MANAGED_BY = {"app.kubernetes.io/managed-by": "kompany"}
ORGANIZATION_LABEL = "kompany/organization"
AGENT_ANNOTATION = "kompany/agent"
PHASE_ANNOTATION = "kompany/phase"


def selector(organization_id: UUID) -> dict[str, str]:
    """The labels of every Agent the core manages for an organization: it never touches an object without them."""
    return {**MANAGED_BY, ORGANIZATION_LABEL: str(organization_id)}


def exposed_name(tool_id: str) -> str:
    """The name under which the MCP server shows a statute tool to the model.

    The statute id for now. The names the server exposes are decided with the server itself, and this function is where
    that decision will live; nothing else maps a tool id to what the model sees.
    """
    return tool_id


def desired_agents(organization_id: UUID, document: dict[str, Any]) -> list[AgentSpec]:
    """One spec per agent and phase of `document`, a statute in canonical form, ordered by name.

    The ids of the statute are not label-safe in general, so they sit in annotations and the object is found by its
    name. The prompt holds what changes rarely (who the agent is): mission and goals go in the message of each run, so
    changing them does not make a new revision. Tools of class `forbidden` are not exposed at all.
    """
    classes = {tool_id: action["class"] for tool_id, action in document["actions"].items()}
    labels = selector(organization_id)
    specs = [
        AgentSpec(
            name=agent_name(str(organization_id), agent["id"], phase["id"]),
            labels=labels,
            annotations={AGENT_ANNOTATION: agent["id"], PHASE_ANNOTATION: phase["id"]},
            system_prompt=f"# {agent['name']}\n\n{agent['role']}",
            model_config=agent["model"],
            free_tools=_exposed(agent["tools"].get(phase["id"], []), classes, "free"),
            approval_tools=_exposed(agent["tools"].get(phase["id"], []), classes, "approval"),
        )
        for agent in document["agents"]
        for phase in document["phases"]
    ]
    return sorted(specs, key=lambda spec: spec.name)


def _exposed(tool_ids: list[str], classes: dict[str, str], wanted: str) -> tuple[str, ...]:
    return tuple(sorted(exposed_name(tool_id) for tool_id in tool_ids if classes[tool_id] == wanted))
