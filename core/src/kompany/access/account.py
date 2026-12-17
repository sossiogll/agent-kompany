from dataclasses import dataclass
from uuid import UUID

from kompany.access.errors import AccessError, ErrorCode


@dataclass(frozen=True)
class Account:
    id: UUID
    name: str
    email: str
    role: str


def require_owner(account: Account) -> None:
    """What only the owner may do; the other roles arrive with the organization's roles, and this is where they go."""
    if account.role != "owner":
        raise AccessError(ErrorCode.NOT_ALLOWED, "only the owner may do this")
