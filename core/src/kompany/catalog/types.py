from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class ToolDeclaration:
    """What an extension says about one of its tools; `input_schema` is the MCP `inputSchema`."""

    name: str
    description: str
    input_schema: Mapping[str, Any]


@dataclass(frozen=True)
class Tool:
    """`parameters` are the top-level properties of the input schema, sorted."""

    name: str
    description: str
    input_schema: dict[str, Any]
    parameters: tuple[str, ...]


@dataclass(frozen=True)
class ExtensionVersion:
    """`tools` are sorted by name."""

    extension: str
    version: str
    content_hash: str
    registered_at: datetime
    tools: tuple[Tool, ...]


@dataclass(frozen=True)
class Registered:
    version: ExtensionVersion
    created: bool
