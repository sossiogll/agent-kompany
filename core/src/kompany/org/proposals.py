from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, func, insert, select, text

from kompany import ledger
from kompany.catalog import VersionOverview, overviews
from kompany.org.changes import Change, changes
from kompany.org.document import Statute, parse_document
from kompany.org.errors import statute_errors
from kompany.org.organization import lock_organization, require_aware
from kompany.org.statute import document_hash, read_statute, version_in_force, write_statute
from kompany.storage.tables import policy_version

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
    base_version = version_in_force(connection, organization_id)
    canonical = canonical_if_valid(connection, organization_id, statute, (base_version or 0) + 1)
    proposed_hash = document_hash(canonical)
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
                document_hash=proposed_hash,
                proposed_by=proposed_by,
                reason=reason,
                proposed_at=now,
            )
        )
    ledger.append(
        connection,
        PROPOSED_KIND,
        {"organization_id": str(organization_id), "number": number, "document_hash": proposed_hash},
    )
    return Proposal(number, base_version, proposed_hash, canonical)


@dataclass(frozen=True)
class Preview:
    """What saving a document would change, against the statute in force at `base_version`."""

    base_version: int | None
    changes: list[Change]
    # The extensions the document adds or moves to another version, by name.
    extensions: list[VersionOverview]


def preview(connection: Connection, organization_id: UUID, document: Any) -> Preview:
    """Validate a document as `propose` would and say what it changes; nothing is written and nothing is recorded."""
    lock_organization(connection, organization_id)
    statute = parse_document(document)
    base_version = version_in_force(connection, organization_id)
    canonical = canonical_if_valid(connection, organization_id, statute, (base_version or 0) + 1)
    before = read_statute(connection, organization_id)
    in_force = {} if before is None else before["extensions"]
    moved = [(name, version) for name, version in canonical["extensions"].items() if in_force.get(name) != version]
    found = overviews(connection, moved)
    return Preview(base_version, changes(before, canonical), [found[key] for key in sorted(moved)])


def canonical_if_valid(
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
