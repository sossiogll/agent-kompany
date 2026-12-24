"""The sandbox template the core wants for a version of an extension: `runs` writes it, and `mcp` compares what kagent
holds with it before it runs a tool."""
from collections.abc import Iterable
from typing import Any
from uuid import UUID

from kompany.catalog import ExtensionVersion
from kompany.kagent import Destination, DestinationCredential, TemplateSpec, object_name, selector

EXTENSION_ANNOTATION = "kompany/extension"
VERSION_ANNOTATION = "kompany/version"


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
