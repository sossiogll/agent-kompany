import hashlib
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, func, insert, select, text

from kompany import ledger
from kompany.ledger.chain import canonical_json
from kompany.org.document import Statute, parse_document
from kompany.org.errors import statute_errors
from kompany.org.organization import lock_organization, require_aware
from kompany.org.statute import read_statute, write_statute
from kompany.storage.tables import policy, policy_version

PROPOSED_KIND = "org.policy_proposed"


@dataclass(frozen=True)
class Proposal:
    """`document` is in canonical form and `document_hash` is the hash of its canonical JSON."""

    number: int
    base_version: int | None
    document_hash: str
    document: dict[str, Any]


def propose(
    connection: Connection, organization_id: UUID, document: Any, proposed_by: UUID, reason: str, now: datetime
) -> Proposal:
    """Store a document as the next proposal of the organization, if the database would accept it as its statute."""
    require_aware(now)
    # The lock serializes the proposals of one organization, and the approvals that will follow them.
    lock_organization(connection, organization_id)
    statute = parse_document(document)
    base_version = connection.execute(
        select(policy.c.version).where(policy.c.organization_id == organization_id)
    ).scalar_one_or_none()
    canonical = _canonical_if_valid(connection, organization_id, statute, (base_version or 0) + 1)
    document_hash = hashlib.sha256(canonical_json(canonical).encode()).hexdigest()
    last = connection.execute(
        select(func.max(policy_version.c.number)).where(policy_version.c.organization_id == organization_id)
    ).scalar_one()
    number = (last or 0) + 1
    with statute_errors():
        connection.execute(
            insert(policy_version).values(
                organization_id=organization_id,
                number=number,
                base_version=base_version,
                document=canonical,
                document_hash=document_hash,
                proposed_by=proposed_by,
                reason=reason,
                proposed_at=now,
            )
        )
    ledger.append(
        connection,
        PROPOSED_KIND,
        {"organization_id": str(organization_id), "number": number, "document_hash": document_hash},
    )
    return Proposal(number, base_version, document_hash, canonical)


def _canonical_if_valid(
    connection: Connection, organization_id: UUID, statute: Statute, version: int
) -> dict[str, Any]:
    """Apply the statute to the tables and read it back, then undo it all: the database is the only validator.

    The deferred constraints are checked before the undo; rolling back the savepoint also rolls back that check mode,
    so the rest of the transaction keeps its deferral.
    """
    savepoint = connection.begin_nested()
    try:
        with statute_errors():
            write_statute(connection, organization_id, statute, version)
            connection.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
            return read_statute(connection, organization_id)
    finally:
        savepoint.rollback()
