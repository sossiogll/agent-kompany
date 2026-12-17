"""Where an approved version stands on its way to being in force.

An approval opens a deployment as `pending`; whoever applies the version moves it on. A newer approval replaces the
deployments that did not get there, and leaves the one in force alone until the new one takes its place: the
organization is never without a version in force because a later one was refused.

Every move is an UPDATE conditional on the state the caller expects, and says whether it happened: two workers, or a
worker and a newer approval, cannot both win, and the loser learns it from the answer instead of from a read that
may already be old.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, and_, insert, or_, select, text, update

from kompany import ledger
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.org.organization import require_organization
from kompany.storage.tables import agent_revision, policy_deployment

PENDING = "pending"
APPLYING = "applying"
IN_FORCE = "in_force"
REJECTED = "rejected"
SUPERSEDABLE = (PENDING, APPLYING, REJECTED)
SUPERSEDED = "superseded"
# What `open_deployment` sends to whoever listens: there is a deployment to apply.
NOTIFY_CHANNEL = "kompany_deployment"
REJECTED_KIND = "org.policy_rejected"
IN_FORCE_KIND = "org.policy_in_force"
# The size the column allows; a longer message is cut, not refused, because the code already says what happened.
MAX_MESSAGE_LENGTH = 1000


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


@dataclass(frozen=True)
class RecordedRevision:
    """The revision kagent prepared for an agent and phase, and the tools it exposes (`free` and `approval`)."""

    agent_id: str
    phase_id: str
    kagent_name: str
    revision: str
    tools: dict[str, list[str]]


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
        # Delivered at commit: whoever listens never hears of a deployment that is not there yet.
        connection.execute(text("SELECT pg_notify(:channel, '')"), {"channel": NOTIFY_CHANNEL})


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


def claimable(connection: Connection, now: datetime, limit: int) -> list[tuple[UUID, int]]:
    """The deployments to work on, oldest first: the pending ones whose time has come, and the applying ones, which a
    crash left half done (a worker that is alive holds its organization, so none is taken twice)."""
    rows = connection.execute(
        select(policy_deployment.c.organization_id, policy_deployment.c.version)
        .where(or_(_due(now), policy_deployment.c.state == APPLYING))
        .order_by(policy_deployment.c.updated_at, policy_deployment.c.organization_id, policy_deployment.c.version)
        .limit(limit)
    )
    return [(row.organization_id, row.version) for row in rows]


def start(connection: Connection, organization_id: UUID, version: int, now: datetime) -> bool:
    """Begin an attempt, on a pending deployment whose time has come or an applying one a crash left.

    The time is checked here as well as in `claimable`: between the two, another worker may have postponed it.
    """
    return _move(
        connection,
        organization_id,
        version,
        or_(_due(now), policy_deployment.c.state == APPLYING),
        state=APPLYING,
        attempts=policy_deployment.c.attempts + 1,
        updated_at=now,
        next_attempt_at=None,
    )


def postpone(
    connection: Connection, organization_id: UUID, version: int, now: datetime, next_attempt_at: datetime
) -> bool:
    """Give an attempt up for now, to be made again at `next_attempt_at`."""
    return _move(
        connection,
        organization_id,
        version,
        policy_deployment.c.state == APPLYING,
        state=PENDING,
        updated_at=now,
        next_attempt_at=next_attempt_at,
    )


def reject(connection: Connection, organization_id: UUID, version: int, code: str, message: str, now: datetime) -> bool:
    if not _move(
        connection,
        organization_id,
        version,
        policy_deployment.c.state == APPLYING,
        state=REJECTED,
        error_code=code,
        error_message=message[:MAX_MESSAGE_LENGTH],
        updated_at=now,
    ):
        return False
    ledger.append(connection, REJECTED_KIND, {"organization_id": str(organization_id), "version": version, "code": code})
    return True


def put_in_force(
    connection: Connection, organization_id: UUID, version: int, revisions: list[RecordedRevision], now: datetime
) -> bool:
    """Bring an applying version into force, replacing the one that was, and record what kagent prepared for it.

    Nothing else is written when the version is no longer applying: a newer approval got there first.
    """
    if not _move(
        connection,
        organization_id,
        version,
        policy_deployment.c.state == APPLYING,
        state=IN_FORCE,
        in_force_at=now,
        updated_at=now,
    ):
        return False
    connection.execute(
        update(policy_deployment)
        .where(
            policy_deployment.c.organization_id == organization_id,
            policy_deployment.c.version != version,
            policy_deployment.c.state == IN_FORCE,
        )
        .values(state=SUPERSEDED, updated_at=now)
    )
    if revisions:
        connection.execute(
            insert(agent_revision),
            [
                {
                    "organization_id": organization_id,
                    "version": version,
                    "agent_id": recorded.agent_id,
                    "phase_id": recorded.phase_id,
                    "kagent_name": recorded.kagent_name,
                    "revision": recorded.revision,
                    "tools": recorded.tools,
                    "recorded_at": now,
                }
                for recorded in revisions
            ],
        )
    ledger.append(
        connection,
        IN_FORCE_KIND,
        {"organization_id": str(organization_id), "version": version, "agents": len(revisions)},
    )
    return True


def is_current(connection: Connection, organization_id: UUID, version: int) -> bool:
    """Whether the version is still being applied, that is, no newer approval has replaced it."""
    return (
        connection.execute(
            select(policy_deployment.c.version).where(
                policy_deployment.c.organization_id == organization_id,
                policy_deployment.c.version == version,
                policy_deployment.c.state == APPLYING,
            )
        ).first()
        is not None
    )


def _due(now: datetime) -> Any:
    return and_(
        policy_deployment.c.state == PENDING,
        or_(policy_deployment.c.next_attempt_at.is_(None), policy_deployment.c.next_attempt_at <= now),
    )


def _move(connection: Connection, organization_id: UUID, version: int, expected: Any, **values: Any) -> bool:
    result = connection.execute(
        update(policy_deployment)
        .where(policy_deployment.c.organization_id == organization_id, policy_deployment.c.version == version, expected)
        .values(**values)
    )
    return result.rowcount == 1
