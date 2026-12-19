import hashlib
import json
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from referencing import Registry
from referencing.exceptions import Unresolvable
from referencing.jsonschema import DRAFT202012

from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.catalog.manifest import (
    EXTENSION_NAME,
    MAX_DESCRIPTION,
    MAX_TOOLS,
    SCHEMA,
    TOOL_NAME,
    VERSION,
    ExtensionManifest,
    ManifestTool,
)
from kompany.catalog.names import validate_exposed_names
from kompany.catalog.origins import check_origin
from kompany.catalog.types import Tool
from kompany.config import ExtensionSettings
from kompany.ledger.chain import canonical_json
from kompany.storage.text import contains_nul

# Reserved for the tools the core itself offers.
RESERVED_EXTENSION = "kompany"
MAX_PARAMETER_NAME = 128
RUNTIME_KEYS = ("image", "transport", "command", "env", "egress", "limits")
# The names the sandbox sets itself: kagent reserves the two prefixes, and the others are the places where the image
# looks for the certificates, seen in the sandbox in the tests of ADR 0005 (2.7a). A manifest that set them could
# make the extension trust another authority than the gateway's.
RESERVED_ENVIRONMENT_PREFIXES = ("KAGENT_", "ATE_")
RESERVED_ENVIRONMENT_NAMES = frozenset(
    {
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "NODE_EXTRA_CA_CERTS",
        "AWS_CA_BUNDLE",
        "GIT_SSL_CAINFO",
    }
)
MAX_INPUT_SCHEMA_BYTES = 65536


def validate_extension(extension: str) -> None:
    if not isinstance(extension, str) or not EXTENSION_NAME.fullmatch(extension):
        raise CatalogError(
            ErrorCode.INVALID_EXTENSION_NAME,
            "the extension name must start with a lowercase letter and have 1 to 63 lowercase letters, digits or hyphens",
        )
    if extension == RESERVED_EXTENSION:
        raise CatalogError(ErrorCode.RESERVED_EXTENSION_NAME, f"the extension name {RESERVED_EXTENSION!r} is reserved")


def validate_version(version: str) -> None:
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise CatalogError(
            ErrorCode.INVALID_VERSION,
            "the version must have 1 to 64 letters, digits, dots, plus signs or hyphens, starting with a letter or digit",
        )


def validate_tools(tools: Sequence[ManifestTool]) -> tuple[Tool, ...]:
    """The validated tools sorted by name; nothing is returned unless every declaration is acceptable."""
    if not tools:
        raise CatalogError(ErrorCode.NO_TOOLS, "a version must offer at least one tool")
    if len(tools) > MAX_TOOLS:
        raise CatalogError(ErrorCode.TOO_MANY_TOOLS, f"a version can offer at most {MAX_TOOLS} tools")
    validated: dict[str, Tool] = {}
    for declaration in tools:
        tool = _validate_tool(declaration)
        if tool.name in validated:
            raise CatalogError(ErrorCode.DUPLICATE_TOOL, f"the tool {tool.name!r} is declared more than once")
        validated[tool.name] = tool
    return tuple(validated[name] for name in sorted(validated))


@dataclass(frozen=True)
class ValidatedManifest:
    """A manifest the catalog accepts: what is stored, and the hash that names it."""

    name: str
    version: str
    runtime: dict[str, Any]
    tools: tuple[Tool, ...]
    content_hash: str


def runtime_of(manifest: ExtensionManifest) -> dict[str, Any]:
    """The part of a manifest that is not its name, its version or its tools, as it is stored."""
    document = manifest.model_dump(mode="json")
    return {key: document[key] for key in RUNTIME_KEYS}


def canonical_manifest(
    name: str, version: str, schema: int, runtime: Mapping[str, Any], tools: Sequence[Tool]
) -> dict[str, Any]:
    """The manifest in the one form that is hashed, returned and compared, whatever the order it was written in.

    Registering and reading back both come here, so the hash of a stored version is the hash of what was registered.
    A credential and its prefix are always there (null and empty when the manifest left them out), so two ways of
    writing the same manifest are the same document.
    """
    return {
        "schema": schema,
        "name": name,
        "version": version,
        **runtime,
        "egress": sorted(runtime["egress"], key=lambda egress: egress["origin"]),
        "tools": [
            {
                "name": tool.name,
                "effect": tool.effect,
                "audience": tool.audience,
                "description": tool.description,
                "input_schema": tool.input_schema,
            }
            for tool in sorted(tools, key=lambda tool: tool.name)
        ],
    }


def manifest_hash(canonical: Mapping[str, Any]) -> str:
    """Identifies a whole manifest: any field that differs is another version."""
    return hashlib.sha256(canonical_json(dict(canonical)).encode()).hexdigest()


def validate_manifest(manifest: ExtensionManifest, settings: ExtensionSettings) -> ValidatedManifest:
    """What the form cannot say: the names, the tools, the environment, the origins and the limits of the installation."""
    validate_extension(manifest.name)
    validate_version(manifest.version)
    tools = validate_tools(manifest.tools)
    validate_exposed_names(manifest.name, tools)
    _validate_environment(manifest.env)
    _validate_egress(manifest, settings)
    _validate_limits(manifest, settings)
    runtime = runtime_of(manifest)
    canonical = canonical_manifest(manifest.name, manifest.version, SCHEMA, runtime, tools)
    return ValidatedManifest(manifest.name, manifest.version, runtime, tools, manifest_hash(canonical))


def _validate_environment(env: Mapping[str, str]) -> None:
    for name in env:
        if name.startswith(RESERVED_ENVIRONMENT_PREFIXES) or name in RESERVED_ENVIRONMENT_NAMES:
            raise CatalogError(
                ErrorCode.RESERVED_ENVIRONMENT_VARIABLE, f"the environment variable {name!r} is set by the sandbox"
            )


def _validate_egress(manifest: ExtensionManifest, settings: ExtensionSettings) -> None:
    seen: set[str] = set()
    for egress in manifest.egress:
        check_origin(egress.origin, settings)
        if egress.origin in seen:
            raise CatalogError(ErrorCode.DUPLICATE_ORIGIN, f"the origin {egress.origin!r} is declared more than once")
        seen.add(egress.origin)


def _validate_limits(manifest: ExtensionManifest, settings: ExtensionSettings) -> None:
    limits = manifest.limits
    if limits.timeout_seconds > settings.max_timeout_seconds:
        raise CatalogError(
            ErrorCode.LIMIT_TOO_HIGH,
            f"timeout_seconds must be at most {settings.max_timeout_seconds}, the limit of the installation",
        )
    if limits.max_response_bytes > settings.max_response_bytes:
        raise CatalogError(
            ErrorCode.LIMIT_TOO_HIGH,
            f"max_response_bytes must be at most {settings.max_response_bytes}, the limit of the installation",
        )


def _validate_tool(declaration: ManifestTool) -> Tool:
    name = declaration.name
    if not isinstance(name, str) or not TOOL_NAME.fullmatch(name):
        raise CatalogError(
            ErrorCode.INVALID_TOOL_NAME, "a tool name must have 1 to 64 letters, digits, underscores or hyphens"
        )
    description = declaration.description
    if not isinstance(description, str) or contains_nul(description):
        raise CatalogError(ErrorCode.INVALID_DESCRIPTION, f"the description of tool {name!r} must be text without NUL characters")
    if len(description) > MAX_DESCRIPTION:
        raise CatalogError(
            ErrorCode.DESCRIPTION_TOO_LONG, f"the description of tool {name!r} must be at most {MAX_DESCRIPTION} characters"
        )
    schema = _validate_input_schema(name, declaration.input_schema)
    return Tool(
        name, description, schema, tuple(sorted(schema.get("properties", {}))), declaration.effect, declaration.audience
    )


def _validate_input_schema(tool: str, schema: Mapping[str, Any]) -> dict[str, Any]:
    """A copy of the schema as JSON gives it back: only JSON types survive, anything else is refused."""
    if not isinstance(schema, Mapping) or schema.get("type") != "object":
        raise _invalid_schema(tool, "must be an object with type 'object'")
    properties = schema.get("properties", {})
    if not isinstance(properties, Mapping):
        raise _invalid_schema(tool, "properties must be an object")
    for key in properties:
        if not isinstance(key, str) or not 1 <= len(key) <= MAX_PARAMETER_NAME:
            raise _invalid_schema(tool, f"property names must be strings of 1 to {MAX_PARAMETER_NAME} characters")
    required = schema.get("required", [])
    if not isinstance(required, list) or any(not isinstance(item, str) or item not in properties for item in required):
        raise _invalid_schema(tool, "required must list names among the properties")
    try:
        text = canonical_json(dict(schema))
        stored = json.loads(text)
        faithful = stored == dict(schema) and not contains_nul(stored)
    except (TypeError, ValueError, RecursionError):
        faithful = False
    if not faithful:
        raise _invalid_schema(tool, "must contain only JSON values, without NUL characters")
    try:
        Draft202012Validator.check_schema(stored)
        resolver = Registry().resolver_with_root(DRAFT202012.create_resource(stored))
        for reference in _references(stored):
            resolver.lookup(reference)
    except (SchemaError, RecursionError):
        raise _invalid_schema(tool, "must be a valid JSON Schema (draft 2020-12)") from None
    except Unresolvable:
        raise _invalid_schema(tool, "must only refer to definitions it contains") from None
    if len(text.encode()) > MAX_INPUT_SCHEMA_BYTES:
        raise CatalogError(
            ErrorCode.INPUT_SCHEMA_TOO_LARGE, f"the input schema of tool {tool!r} must be at most {MAX_INPUT_SCHEMA_BYTES} bytes"
        )
    return stored


def input_validator(schema: Mapping[str, Any]) -> Draft202012Validator:
    """Checks arguments against an input schema of the catalog.

    The registry is empty on purpose: the default one downloads a `$ref` it does not know, and an extension could make
    the core call any address from inside the cluster.
    """
    return Draft202012Validator(schema, registry=Registry())


def _references(value: Any) -> Iterator[str]:
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ("$ref", "$dynamicRef") and isinstance(item, str):
                yield item
            else:
                yield from _references(item)
    elif isinstance(value, list):
        for item in value:
            yield from _references(item)


def _invalid_schema(tool: str, reason: str) -> CatalogError:
    return CatalogError(ErrorCode.INVALID_INPUT_SCHEMA, f"the input schema of tool {tool!r} {reason}")
