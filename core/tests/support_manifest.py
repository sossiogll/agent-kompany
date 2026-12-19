"""One way to build a valid manifest and to register it, so that a test only says what it is about."""
from datetime import UTC, datetime
from typing import Any

from kompany.catalog import ExtensionManifest, ManifestTool, register_version
from kompany.config import ExtensionSettings

NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)
IMAGE = "registry.example/files@sha256:" + "a" * 64

SETTINGS = ExtensionSettings(
    internal_origins=frozenset({"http://radarr.arr.svc.cluster.local:7878"}),
    protected_namespaces=frozenset({"kagent", "substrate", "kompany"}),
    max_timeout_seconds=30,
    max_response_bytes=1048576,
)


def tool(name: str, description: str = "", schema: dict[str, Any] | None = None) -> ManifestTool:
    return ManifestTool.model_validate(
        {
            "name": name,
            "effect": "read",
            "audience": "agent",
            "description": description,
            "input_schema": schema if schema is not None else {"type": "object"},
        }
    )


def manifest_document(extension: str = "files", version: str = "1.0.0", tools=None, **changes: Any) -> dict[str, Any]:
    """The JSON of a valid manifest; `changes` replace whole fields."""
    document = {
        "schema": 1,
        "name": extension,
        "version": version,
        "image": IMAGE,
        "transport": "stdio",
        "command": ["/server/files", "stdio"],
        "env": {"FILES_ROOT": "/data"},
        "egress": [{"origin": "https://api.example.com", "credential": {"name": "token", "header": "Authorization"}}],
        "limits": {"timeout_seconds": 20, "max_response_bytes": 262144},
        "tools": [
            declared.model_dump(mode="json") if isinstance(declared, ManifestTool) else declared
            for declared in (tools if tools is not None else [tool("read")])
        ],
    }
    return document | changes


def manifest(extension: str = "files", version: str = "1.0.0", tools=None, **changes: Any) -> ExtensionManifest:
    return ExtensionManifest.model_validate(manifest_document(extension, version, tools, **changes))


def register(connection, extension: str, version: str, tools, now: datetime = NOW, **changes: Any):
    return register_version(connection, manifest(extension, version, tools, **changes), SETTINGS, now)
