"""What kagent should hold for a statute: an Agent for every agent and every phase of it, and a sandbox template, with
the policy of its egress, for every version of an extension it pins; nothing else."""
from collections.abc import Iterable
from typing import Any
from uuid import UUID

from kompany.catalog import ExtensionVersion, exposed_name
from kompany.kagent import AgentSpec, Destination, DestinationCredential, TemplateSpec, object_name

MANAGED_BY = {"app.kubernetes.io/managed-by": "kompany"}
ORGANIZATION_LABEL = "kompany/organization"
AGENT_ANNOTATION = "kompany/agent"
PHASE_ANNOTATION = "kompany/phase"
EXTENSION_ANNOTATION = "kompany/extension"
VERSION_ANNOTATION = "kompany/version"


def selector(organization_id: UUID) -> dict[str, str]:
    """The labels of every Agent the core manages for an organization: it never touches an object without them."""
    return {**MANAGED_BY, ORGANIZATION_LABEL: str(organization_id)}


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
            name=object_name(str(organization_id), agent["id"], phase["id"]),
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


def desired_templates(organization_id: UUID, versions: Iterable[ExtensionVersion]) -> list[TemplateSpec]:
    """One template for each version of an extension the statute pins, ordered by name.

    The name holds the version, so the one being applied is prepared beside the one in force, which goes on working if
    kagent refuses the new one; a version of the catalog never changes, so neither does what a name stands for. The
    Secret of the credentials has no version: whoever installs writes it once, not at every update.
    """
    labels = selector(organization_id)
    specs = [
        TemplateSpec(
            name=object_name(str(organization_id), found.extension, found.version),
            labels=labels,
            annotations={EXTENSION_ANNOTATION: found.extension, VERSION_ANNOTATION: found.version},
            image=found.runtime["image"],
            env=found.runtime["env"],
            destinations=_destinations(found.runtime["egress"]),
            secret_name=object_name(str(organization_id), found.extension),
        )
        for found in versions
    ]
    return sorted(specs, key=lambda spec: spec.name)


def _destinations(egress: list[dict[str, Any]]) -> tuple[Destination, ...]:
    return tuple(_destination(each) for each in sorted(egress, key=lambda each: each["origin"]))


def _destination(egress: dict[str, Any]) -> Destination:
    credential = egress["credential"]
    return Destination(
        origin=egress["origin"],
        credential=credential and DestinationCredential(credential["name"], credential["header"], credential["prefix"]),
    )


def _exposed(tool_ids: list[str], classes: dict[str, str], wanted: str) -> tuple[str, ...]:
    return tuple(sorted(exposed_name(tool_id) for tool_id in tool_ids if classes[tool_id] == wanted))
