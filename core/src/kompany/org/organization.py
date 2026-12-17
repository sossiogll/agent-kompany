from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Connection, Select, insert, select, tuple_

from kompany import ledger
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.storage.tables import organization, policy

CREATED_KIND = "org.organization_created"


@dataclass(frozen=True)
class Organization:
    """`statute_version` is the version in force, None while the organization has no statute."""

    id: UUID
    name: str
    created_at: datetime
    statute_version: int | None


def create_organization(connection: Connection, name: str, now: datetime) -> UUID:
    require_aware(now)
    organization_id = uuid4()
    with statute_errors():
        connection.execute(insert(organization).values(id=organization_id, name=name, created_at=now))
    ledger.append(connection, CREATED_KIND, {"organization_id": str(organization_id)})
    return organization_id


def get_organization(connection: Connection, organization_id: UUID) -> Organization:
    row = connection.execute(_organizations().where(organization.c.id == organization_id)).first()
    if row is None:
        raise _unknown(organization_id)
    return Organization(*row)


def list_organizations(connection: Connection, after: UUID | None, limit: int) -> list[Organization]:
    """The organizations by creation, oldest first, those following `after` when it is given; at most `limit`."""
    query = _organizations().order_by(organization.c.created_at, organization.c.id).limit(limit)
    if after is not None:
        created_at = connection.execute(
            select(organization.c.created_at).where(organization.c.id == after)
        ).scalar_one_or_none()
        if created_at is None:
            raise _unknown(after)
        query = query.where(tuple_(organization.c.created_at, organization.c.id) > (created_at, after))
    return [Organization(*row) for row in connection.execute(query)]


def lock_organization(connection: Connection, organization_id: UUID) -> None:
    """Hold the organization's row until the transaction ends: whoever changes its statute waits for the others."""
    locked = connection.execute(
        select(organization.c.id).where(organization.c.id == organization_id).with_for_update()
    ).first()
    if locked is None:
        raise _unknown(organization_id)


def require_organization(connection: Connection, organization_id: UUID) -> None:
    if connection.execute(select(organization.c.id).where(organization.c.id == organization_id)).first() is None:
        raise _unknown(organization_id)


def require_aware(now: datetime) -> None:
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")


def _organizations() -> Select:
    return select(organization.c.id, organization.c.name, organization.c.created_at, policy.c.version).select_from(
        organization.outerjoin(policy, policy.c.organization_id == organization.c.id)
    )


def _unknown(organization_id: UUID) -> StatuteError:
    return StatuteError(ErrorCode.UNKNOWN_ORGANIZATION, f"the organization {organization_id} does not exist")
