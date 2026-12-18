"""What running an admitted call needs and gives back, apart from whoever runs it."""
from dataclasses import dataclass, field
from typing import Any, Protocol
from uuid import UUID

from kompany.mcp.errors import ServerCode


@dataclass(frozen=True)
class Call:
    """An admitted call: who made it, which version of which extension to run, and the tool with its arguments."""

    organization_id: UUID
    agent_id: str
    phase_id: str
    session_id: str
    extension: str
    version: str
    tool: str
    # Kept out of the repr: they may hold what the core must not log.
    arguments: dict[str, Any] = field(repr=False)


@dataclass(frozen=True)
class Outcome:
    """What the tool answered; with a `code` it failed, and `text` is the message."""

    text: str
    code: str | None = None


class Executor(Protocol):
    def execute(self, call: Call) -> Outcome:
        """Run the call. It is blocking and runs after the admission was committed: no lock or connection is held."""


class NoExecutor:
    """The executor of a core that has no way to run extensions yet: every admitted call says so."""

    def execute(self, call: Call) -> Outcome:
        return Outcome("no extension can run this tool yet", code=ServerCode.TOOL_UNAVAILABLE)
