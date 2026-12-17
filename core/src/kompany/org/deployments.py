"""Where an approved version stands on its way to being in force.

An approval opens a deployment as `pending`; whoever applies the version moves it on. A newer approval replaces the
deployments that did not get there, and leaves the one in force alone until the new one takes its place: the
organization is never without a version in force because a later one was refused.
"""
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import Connection, insert, select, update

from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.org.organization import require_organization
from kompany.storage.tables import policy_deployment

PENDING = "pending"
SUPERSEDABLE = (PENDING, "applying", "rejected")
SUPERSEDED = "superseded"


@dataclass(frozen=True)
class Deployment:
    """`error_code` and `error_message` say why a version was rejected, also once superseded; `in_force_at` when it
    came into force."""

    organization_id: UUID
    version: int
    state: str
    error_code: str | None
    error_message: str | None
    attempts: int
    updated_at: datetime
    in_force_at: datetime | None


DEPLOYMENT_FIELDS = tuple(Deployment.__dataclass_fields__)


def open_deployment(connection: Connection, organization_id: UUID, version: int, now: datetime) -> None:
    """Start the deployment of a version just approved, replacing those of earlier versions that never got there.

    A rejection is replaced too, and keeps its reason: what kagent refused stays readable after a newer approval.
    """
    with statute_errors():
        connection.execute(
            update(policy_deployment)
            .where(policy_deployment.c.organization_id == organization_id, policy_deployment.c.state.in_(SUPERSEDABLE))
            .values(state=SUPERSEDED, updated_at=now)
        )
        connection.execute(
            insert(policy_deployment).values(
                organization_id=organization_id, version=version, state=PENDING, attempts=0, updated_at=now
            )
        )


def deployment(connection: Connection, organization_id: UUID, version: int) -> Deployment:
    row = connection.execute(
        select(*(policy_deployment.c[name] for name in DEPLOYMENT_FIELDS)).where(
            policy_deployment.c.organization_id == organization_id, policy_deployment.c.version == version
        )
    ).mappings().first()
    if row is None:
        require_organization(connection, organization_id)
        raise StatuteError(ErrorCode.UNKNOWN_VERSION, f"the organization has no deployment of version {version}")
    return Deployment(**row)
