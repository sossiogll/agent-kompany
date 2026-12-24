"""What running an admitted call needs and gives back, apart from whoever runs it."""
from dataclasses import dataclass, field
from typing import Any, Protocol
from uuid import UUID

from kompany.catalog import ExtensionVersion
from kompany.org import RecordedExtension


@dataclass(frozen=True)
class Call:
    """An admitted call: whose it is, the version of the extension to run with what the deployment in force checked of
    it, and the tool with its arguments. `deadline` is the time, on the monotonic clock, by which it must have ended."""

    organization_id: UUID
    session_id: str
    version: ExtensionVersion
    checked: RecordedExtension
    tool: str
    # Kept out of the repr: they may hold what the core must not log.
    arguments: dict[str, Any] = field(repr=False)
    deadline: float


@dataclass(frozen=True)
class Outcome:
    """What the tool answered, a content each; with a `code` it failed, and the texts are the message."""

    texts: tuple[str, ...]
    code: str | None = None


class Executor(Protocol):
    def execute(self, call: Call) -> Outcome:
        """Run the call. It is blocking and runs after the admission was committed: no lock or connection is held."""
