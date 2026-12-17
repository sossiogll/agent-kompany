from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Connection, insert, select

from kompany import ledger
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.storage.tables import organization

CREATED_KIND = "org.organization_created"


def create_organization(connection: Connection, name: str, now: datetime) -> UUID:
    require_aware(now)
    organization_id = uuid4()
    with statute_errors():
        connection.execute(insert(organization).values(id=organization_id, name=name, created_at=now))
    ledger.append(connection, CREATED_KIND, {"organization_id": str(organization_id)})
    return organization_id


def lock_organization(connection: Connection, organization_id: UUID) -> None:
    """Hold the organization's row until the transaction ends: whoever changes its statute waits for the others."""
    locked = connection.execute(
        select(organization.c.id).where(organization.c.id == organization_id).with_for_update()
    ).first()
    if locked is None:
        raise StatuteError(ErrorCode.UNKNOWN_ORGANIZATION, f"the organization {organization_id} does not exist")


def require_aware(now: datetime) -> None:
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
