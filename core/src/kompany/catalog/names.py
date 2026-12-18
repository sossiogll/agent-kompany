"""The name under which the MCP server shows a tool to the model, and the way back to the id the statute uses.

The statute writes `github.get_issue`; the dot is not accepted by every provider, so the model sees
`github__get_issue`. The name of an extension never contains `_` (`[a-z][a-z0-9-]*`), so the first `__` always
separates the two parts and the translation is exact in both directions. Nothing else maps one to the other.
"""
from collections.abc import Sequence

from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.catalog.types import Tool
from kompany.catalog.validation import EXTENSION_NAME, TOOL_NAME

# OpenAI and Gemini accept 64 characters; a harness prefix such as `mcp__kompany__` (14) takes some of them, and 16
# leaves room for a longer one. The limit sits where the name is born: a tool that exceeds it cannot be registered.
MAX_EXPOSED_NAME = 48
SEPARATOR = "__"


def exposed_name(tool_id: str) -> str:
    """`github.get_issue` becomes `github__get_issue`; the tools of the core, `kompany.x`, `kompany__x`."""
    return tool_id.replace(".", SEPARATOR, 1)


def tool_id(exposed: str) -> str | None:
    """The inverse of `exposed_name`, or None for a name that is not `<extension>__<tool>`."""
    extension, separator, tool = exposed.partition(SEPARATOR)
    if not separator or not EXTENSION_NAME.fullmatch(extension) or not TOOL_NAME.fullmatch(tool):
        return None
    return f"{extension}.{tool}"


def validate_exposed_names(extension: str, tools: Sequence[Tool]) -> None:
    for tool in tools:
        if len(exposed_name(f"{extension}.{tool.name}")) > MAX_EXPOSED_NAME:
            raise CatalogError(
                ErrorCode.EXPOSED_NAME_TOO_LONG,
                f"the tool {tool.name!r} of {extension!r} is shown to the model as <extension>{SEPARATOR}<tool>, "
                f"which must be at most {MAX_EXPOSED_NAME} characters",
            )
