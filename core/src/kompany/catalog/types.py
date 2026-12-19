from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal


@dataclass(frozen=True)
class Tool:
    """`parameters` are the top-level properties of the input schema, sorted."""

    name: str
    description: str
    input_schema: dict[str, Any]
    parameters: tuple[str, ...]
    effect: Literal["read"]
    audience: Literal["agent"]


@dataclass(frozen=True)
class ExtensionVersion:
    """A registered manifest. `runtime` is all of it but the name, the version and the tools: image, transport,
    command, environment, egress and limits, as `runtime_of` writes them; `tools` are sorted by name."""

    extension: str
    version: str
    content_hash: str
    registered_at: datetime
    manifest_schema: int
    runtime: dict[str, Any]
    tools: tuple[Tool, ...]


@dataclass(frozen=True)
class Registered:
    version: ExtensionVersion
    created: bool


@dataclass(frozen=True)
class ExtensionVersionSummary:
    """One line of the list of registered versions."""

    extension: str
    version: str
    content_hash: str
    registered_at: datetime


@dataclass(frozen=True)
class Origin:
    """An origin a version may reach and the name of the key of its credential, null when it needs none."""

    origin: str
    credential: str | None


@dataclass(frozen=True)
class ToolEffect:
    name: str
    effect: Literal["read"]


@dataclass(frozen=True)
class VersionOverview:
    """What whoever approves a statute must see of a version: where it can go, with which credential, and what it does.

    `origins` are sorted by origin and `tools` by name.
    """

    extension: str
    version: str
    origins: tuple[Origin, ...]
    tools: tuple[ToolEffect, ...]
