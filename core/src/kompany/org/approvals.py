"""Approving a proposal: the only way a statute comes into force.

An approval replaces every row of the statute (delete and insert) and does not edit the rows that changed: no other
table references the rows of the statute yet, so nothing can be left pointing at a row that is deleted. When something
does, this is the place to turn the replacement into a difference.

The snapshot of an approved version is the stored document of its proposal; the approval only says who approved it,
when, and as which version. Before it is recorded, the statute is read back from the tables and its hash must be the
proposal's: what is in force is exactly what was proposed.

Approving also opens the deployment of the version, in the same transaction: an approved version without one cannot
be told from one that nobody is applying.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, Select, and_, insert, select, text

from kompany import ledger
from kompany.org.deployments import IN_FORCE, deployment, open_deployment
from kompany.org.document import parse_document
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.org.organization import lock_organization, require_aware, require_organization
from kompany.org.proposals import propose
from kompany.org.statute import document_hash, read_statute, version_in_force, write_statute
from kompany.storage.tables import policy, policy_approval, policy_version

APPROVED_KIND = "org.policy_approved"


@dataclass(frozen=True)
class Approval:
    """An approved version; `document` is its snapshot, in canonical form, and `reason` is the proposal's."""

    version: int
    proposal_number: int
    document_hash: str
    document: dict[str, Any]
    reason: str
    approved_by: UUID
    approved_at: datetime


@dataclass(frozen=True)
class VersionSummary:
    version: int
    proposal_number: int
    document_hash: str
    reason: str
    approved_by: UUID
    approved_at: datetime


SUMMARY_FIELDS = tuple(VersionSummary.__dataclass_fields__)


def approve(connection: Connection, organization_id: UUID, number: int, approved_by: UUID, now: datetime) -> Approval:
    """Put a proposal in force as the next version, all or nothing: any error leaves it for the caller to roll back."""
    require_aware(now)
    lock_organization(connection, organization_id)
    proposal = connection.execute(
        select(policy_version).where(
            policy_version.c.organization_id == organization_id, policy_version.c.number == number
        )
    ).mappings().first()
    if proposal is None:
        raise StatuteError(ErrorCode.UNKNOWN_PROPOSAL, f"the organization has no proposal {number}")
    if _is_approved(connection, organization_id, number):
        raise StatuteError(ErrorCode.ALREADY_APPROVED, f"the proposal {number} is already approved")
    in_force = version_in_force(connection, organization_id)
    if in_force != proposal["base_version"]:
        raise StatuteError(
            ErrorCode.STALE_PROPOSAL, f"the proposal {number} starts from another version than the one in force"
        )
    version = (in_force or 0) + 1
    with statute_errors():
        write_statute(connection, organization_id, parse_document(proposal["document"]), version)
        # The foreign keys of the statute are deferred, so a reference left dangling would be found at commit, as a
        # raw error. Checking them here makes it a typed one. Every deferrable constraint of the schema is initially
        # deferred, so DEFERRED restores exactly the mode the transaction had.
        connection.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
        connection.execute(text("SET CONSTRAINTS ALL DEFERRED"))
    document = read_statute(connection, organization_id)
    if document_hash(document) != proposal["document_hash"]:
        raise StatuteError(ErrorCode.SNAPSHOT_MISMATCH, f"the statute written for the proposal {number} is not the proposal")
    with statute_errors():
        connection.execute(
            insert(policy_approval).values(
                organization_id=organization_id,
                version=version,
                proposal_number=number,
                approved_by=approved_by,
                approved_at=now,
            )
        )
    ledger.append(
        connection,
        APPROVED_KIND,
        {
            "organization_id": str(organization_id),
            "version": version,
            "number": number,
            "document_hash": proposal["document_hash"],
        },
    )
    open_deployment(connection, organization_id, version, now)
    return Approval(
        version, number, proposal["document_hash"], document, proposal["reason"], approved_by, now
    )


def save_statute(
    connection: Connection,
    organization_id: UUID,
    document: Any,
    base_version: int | None,
    saved_by: UUID,
    reason: str,
    now: datetime,
) -> Approval:
    """The owner's save: a proposal and its approval in one transaction, if the statute is still at `base_version`.

    The single entry point of a save that is also an approval, so that no caller can propose and approve apart.
    """
    require_aware(now)
    lock_organization(connection, organization_id)
    if version_in_force(connection, organization_id) != base_version:
        raise StatuteError(ErrorCode.STALE_PROPOSAL, "the statute in force is not the version this save starts from")
    proposal = propose(connection, organization_id, document, saved_by, reason, now)
    return approve(connection, organization_id, proposal.number, saved_by, now)


def reapply_statute(
    connection: Connection,
    organization_id: UUID,
    base_version: int,
    requested_by: UUID,
    reason: str,
    now: datetime,
) -> Approval:
    """Save the statute again, unchanged, as the next version: what makes kagent prepare it afresh.

    Only the latest version can be applied again, and only once it is in force: a version still on its way, or one
    kagent refused, already has its own way (waiting, or the retry). It is a save and not a move of the deployment, so
    the version before stays in force until the new one is ready and the recorded revisions stay as they were.
    """
    require_aware(now)
    lock_organization(connection, organization_id)
    latest = version_in_force(connection, organization_id)
    if latest is None:
        raise StatuteError(ErrorCode.NO_STATUTE, "the organization has no statute to apply again")
    if latest != base_version:
        raise StatuteError(ErrorCode.STALE_PROPOSAL, "the latest approved version is not the one to apply again")
    state = deployment(connection, organization_id, latest).state
    if state != IN_FORCE:
        raise StatuteError(ErrorCode.NOT_IN_FORCE, f"version {latest} is {state}, only a version in force is applied again")
    document = approved_version(connection, organization_id, latest).document
    return save_statute(connection, organization_id, document, base_version, requested_by, reason, now)


def statute_in_force(connection: Connection, organization_id: UUID) -> Approval:
    row = connection.execute(
        _approved(organization_id).join(
            policy,
            and_(
                policy.c.organization_id == policy_approval.c.organization_id,
                policy.c.version == policy_approval.c.version,
            ),
        )
    ).mappings().first()
    if row is None:
        require_organization(connection, organization_id)
        raise StatuteError(ErrorCode.NO_STATUTE, "the organization has no statute in force")
    return _approval(row)


def approved_version(connection: Connection, organization_id: UUID, version: int) -> Approval:
    row = connection.execute(
        _approved(organization_id).where(policy_approval.c.version == version)
    ).mappings().first()
    if row is None:
        require_organization(connection, organization_id)
        raise StatuteError(ErrorCode.UNKNOWN_VERSION, f"the organization has no approved version {version}")
    return _approval(row)


def approved_versions(
    connection: Connection, organization_id: UUID, before: int | None, limit: int
) -> list[VersionSummary]:
    """The approved versions, newest first, those below `before` when it is given; at most `limit`."""
    query = _approved(organization_id, with_document=False).order_by(policy_approval.c.version.desc()).limit(limit)
    if before is not None:
        query = query.where(policy_approval.c.version < before)
    rows = connection.execute(query).mappings().all()
    if not rows:
        require_organization(connection, organization_id)
    return [VersionSummary(**{field: row[field] for field in SUMMARY_FIELDS}) for row in rows]


def _approved(organization_id: UUID, with_document: bool = True) -> Select:
    """The approvals of an organization with what their proposals say: the reason, the hash and the snapshot."""
    columns = [
        policy_approval.c.version,
        policy_approval.c.proposal_number,
        policy_version.c.document_hash,
        policy_version.c.reason,
        policy_approval.c.approved_by,
        policy_approval.c.approved_at,
    ]
    if with_document:
        columns.append(policy_version.c.document)
    return (
        select(*columns)
        .select_from(
            policy_approval.join(
                policy_version,
                and_(
                    policy_version.c.organization_id == policy_approval.c.organization_id,
                    policy_version.c.number == policy_approval.c.proposal_number,
                ),
            )
        )
        .where(policy_approval.c.organization_id == organization_id)
    )


def _approval(row: Any) -> Approval:
    return Approval(**{field: row[field] for field in SUMMARY_FIELDS}, document=row["document"])


def _is_approved(connection: Connection, organization_id: UUID, number: int) -> bool:
    return (
        connection.execute(
            select(policy_approval.c.version).where(
                policy_approval.c.organization_id == organization_id, policy_approval.c.proposal_number == number
            )
        ).first()
        is not None
    )
