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

from sqlalchemy import Connection, Select, and_, func, insert, or_, select, text, update

from kompany import ledger
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.org.organization import require_organization
from kompany.storage.tables import agent_revision, extension_revision, policy_deployment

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
RETRY_KIND = "org.policy_retry_requested"
# The size the column allows; a longer message is cut, not refused, because the code already says what happened.
MAX_MESSAGE_LENGTH = 1000


@dataclass(frozen=True)
class Deployment:
    """`error_code` and `error_message` say why a version was rejected, also once superseded; `in_force_at` when it
    came into force; `next_attempt_at` when a pending one is tried again."""

    organization_id: UUID
    version: int
    state: str
    error_code: str | None
    error_message: str | None
    attempts: int
    updated_at: datetime
    in_force_at: datetime | None
    next_attempt_at: datetime | None


@dataclass(frozen=True)
class Overview:
    """The deployment of the highest approved version, and the one in force; the same when the latest is in force."""

    latest: Deployment | None
    in_force: Deployment | None


@dataclass(frozen=True)
class RecordedRevision:
    """The revision kagent prepared for an agent and phase, and the tools it exposes (`free` and `approval`)."""

    agent_id: str
    phase_id: str
    kagent_name: str
    revision: str
    tools: dict[str, list[str]]


@dataclass(frozen=True)
class RecordedExtension:
    """The revision of a template at which the tools of a version of an extension were checked."""

    extension: str
    version: str
    kagent_name: str
    revision: str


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
        _wake(connection)


def deployment(connection: Connection, organization_id: UUID, version: int) -> Deployment:
    row = connection.execute(
        _deployments().where(policy_deployment.c.organization_id == organization_id, policy_deployment.c.version == version)
    ).mappings().first()
    if row is None:
        require_organization(connection, organization_id)
        raise StatuteError(ErrorCode.UNKNOWN_VERSION, f"the organization has no deployment of version {version}")
    return Deployment(**row)


def deployment_overview(connection: Connection, organization_id: UUID) -> Overview:
    """Both deployments in one read, so they agree; each is None while there is none."""
    require_organization(connection, organization_id)
    latest_version = (
        select(func.max(policy_deployment.c.version))
        .where(policy_deployment.c.organization_id == organization_id)
        .scalar_subquery()
    )
    found = [
        Deployment(**row)
        for row in connection.execute(
            _deployments().where(
                policy_deployment.c.organization_id == organization_id,
                or_(policy_deployment.c.state == IN_FORCE, policy_deployment.c.version == latest_version),
            )
        ).mappings()
    ]
    return Overview(
        latest=max(found, key=lambda each: each.version, default=None),
        in_force=next((each for each in found if each.state == IN_FORCE), None),
    )


def recorded_revisions(connection: Connection, organization_id: UUID, version: int) -> list[RecordedRevision]:
    rows = connection.execute(
        select(*(agent_revision.c[name] for name in RecordedRevision.__dataclass_fields__))
        .where(agent_revision.c.organization_id == organization_id, agent_revision.c.version == version)
        .order_by(agent_revision.c.agent_id, agent_revision.c.phase_id)
    ).mappings()
    return [RecordedRevision(**row) for row in rows]


def checked_extension(
    connection: Connection, organization_id: UUID, extension: str, version: str
) -> RecordedExtension | None:
    """What the deployment in force of the organization checked of this version of an extension; None when nothing is in
    force or the one in force pins another version."""
    row = connection.execute(
        select(
            extension_revision.c.extension,
            extension_revision.c.extension_version.label("version"),
            extension_revision.c.kagent_name,
            extension_revision.c.revision,
        )
        .join(
            policy_deployment,
            and_(
                policy_deployment.c.organization_id == extension_revision.c.organization_id,
                policy_deployment.c.version == extension_revision.c.version,
            ),
        )
        .where(
            policy_deployment.c.organization_id == organization_id,
            policy_deployment.c.state == IN_FORCE,
            extension_revision.c.extension == extension,
            extension_revision.c.extension_version == version,
        )
    ).mappings().first()
    return None if row is None else RecordedExtension(**row)


def retry(connection: Connection, organization_id: UUID, version: int, requested_by: UUID, now: datetime) -> Deployment:
    """Try a rejected version again, from the first attempt.

    Only the latest version can be rejected: a newer approval supersedes a rejection, which then cannot be retried.
    """
    if not _move(
        connection,
        organization_id,
        version,
        policy_deployment.c.state == REJECTED,
        state=PENDING,
        attempts=0,
        error_code=None,
        error_message=None,
        next_attempt_at=None,
        updated_at=now,
    ):
        found = deployment(connection, organization_id, version)
        raise StatuteError(ErrorCode.NOT_REJECTED, f"version {version} is {found.state}, only a rejected one is retried")
    _wake(connection)
    ledger.append(
        connection,
        RETRY_KIND,
        {"organization_id": str(organization_id), "version": version, "requested_by": str(requested_by)},
    )
    return deployment(connection, organization_id, version)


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
    connection: Connection,
    organization_id: UUID,
    version: int,
    revisions: list[RecordedRevision],
    extensions: list[RecordedExtension],
    now: datetime,
) -> bool:
    """Bring an applying version into force, replacing the one that was, and record what kagent prepared for its agents
    and the revisions its extensions were checked at.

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
    if extensions:
        connection.execute(
            insert(extension_revision),
            [
                {
                    "organization_id": organization_id,
                    "version": version,
                    "extension": recorded.extension,
                    "extension_version": recorded.version,
                    "kagent_name": recorded.kagent_name,
                    "revision": recorded.revision,
                    "recorded_at": now,
                }
                for recorded in extensions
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


def _deployments() -> Select:
    return select(*(policy_deployment.c[name] for name in DEPLOYMENT_FIELDS))


def _wake(connection: Connection) -> None:
    # Delivered at commit: whoever listens never hears of a deployment that is not there yet.
    connection.execute(text("SELECT pg_notify(:channel, '')"), {"channel": NOTIFY_CHANNEL})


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
