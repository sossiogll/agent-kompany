import hashlib
import json
import re
from collections.abc import Iterator, Mapping, Sequence
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from referencing import Registry
from referencing.exceptions import Unresolvable
from referencing.jsonschema import DRAFT202012

from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.catalog.types import Tool, ToolDeclaration
from kompany.ledger.chain import canonical_json
from kompany.storage.text import contains_nul

# Reserved for the tools the core itself offers.
RESERVED_EXTENSION = "kompany"
EXTENSION_NAME = re.compile(r"[a-z][a-z0-9-]{0,62}")
VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+-]{0,63}")
# No dot: the policy names a tool `<extension>.<tool>`.
TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")
MAX_TOOLS = 256
MAX_DESCRIPTION = 4096
MAX_PARAMETER_NAME = 128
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


def validate_tools(tools: Sequence[ToolDeclaration]) -> tuple[Tool, ...]:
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


def content_hash(tools: Sequence[Tool]) -> str:
    """Identifies the content of a version, whatever the order it was declared in."""
    ordered = sorted(tools, key=lambda tool: tool.name)
    entries = [{"name": tool.name, "description": tool.description, "input_schema": tool.input_schema} for tool in ordered]
    return hashlib.sha256(canonical_json({"tools": entries}).encode()).hexdigest()


def _validate_tool(declaration: ToolDeclaration) -> Tool:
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
    return Tool(name, description, schema, tuple(sorted(schema.get("properties", {}))))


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
