import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from sqlalchemy import insert, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from support import NOW, canonical_adr, document_hash, events, minimal_with, rich, rows

from kompany.ledger import Valid, verify
from kompany.org import (
    Approval,
    ErrorCode,
    StatuteError,
    VersionSummary,
    approve,
    approved_version,
    approved_versions,
    create_organization,
    propose,
    read_statute,
    save_statute,
    statute_in_force,
)
from kompany.storage.tables import policy_version

pytestmark = pytest.mark.db


def propose_in(engine, org, owner, document, reason="a reason"):
    with engine.begin() as connection:
        return propose(connection, org, document, owner, reason, NOW)


def approve_in(engine, org, owner, number, now=NOW) -> Approval:
    with engine.begin() as connection:
        return approve(connection, org, number, owner, now)


def refused_approval(engine, org, owner, number) -> StatuteError:
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            approve(connection, org, number, owner, NOW)
    return error.value


def save_in(engine, org, owner, document, base_version, reason="a reason", now=NOW) -> Approval:
    with engine.begin() as connection:
        return save_statute(connection, org, document, base_version, owner, reason, now)


def in_force(engine, org) -> dict | None:
    with engine.connect() as connection:
        return read_statute(connection, org)


def test_the_first_statute_becomes_version_one(engine, org, owner, adr_example):
    proposal = propose_in(engine, org, owner, adr_example, "first statute")
    approval = approve_in(engine, org, owner, proposal.number)
    expected = canonical_adr(adr_example)
    assert approval == Approval(1, 1, proposal.document_hash, expected, "first statute", owner, NOW)
    assert in_force(engine, org) == expected
    assert rows(engine, "SELECT organization_id, version, proposal_number, approved_by, approved_at FROM kompany.policy_approval") == [
        (org, 1, 1, owner, NOW)
    ]
    assert rows(engine, "SELECT version FROM kompany.policy") == [(1,)]
    with engine.connect() as connection:
        assert statute_in_force(connection, org) == approval
        assert approved_version(connection, org, 1) == approval


def test_a_second_version_follows_and_the_first_snapshot_stays(engine, org, owner, adr_example):
    first = approve_in(engine, org, owner, propose_in(engine, org, owner, adr_example).number)
    second_proposal = propose_in(engine, org, owner, rich(), "bigger")
    assert second_proposal.base_version == 1
    second = approve_in(engine, org, owner, second_proposal.number, NOW + timedelta(hours=1))
    assert (second.version, second.proposal_number, second.reason) == (2, 2, "bigger")
    assert second.approved_at == NOW + timedelta(hours=1)
    assert in_force(engine, org) == second.document != first.document
    with engine.connect() as connection:
        assert statute_in_force(connection, org) == second
        assert approved_version(connection, org, 1) == first
        assert approved_version(connection, org, 1).document == canonical_adr(adr_example)
    assert rows(engine, "SELECT count(*) FROM kompany.policy") == [(1,)]


def test_the_approval_is_recorded_in_the_ledger_with_no_document(engine, org, owner, adr_example):
    proposal = propose_in(engine, org, owner, adr_example)
    approve_in(engine, org, owner, proposal.number)
    kind, data = events(engine)[-1]
    assert kind == "org.policy_approved"
    assert data == {
        "organization_id": str(org), "version": 1, "number": 1, "document_hash": proposal.document_hash,
    }
    stored = " ".join(row[0] for row in rows(engine, "SELECT data FROM kompany.event"))
    assert adr_example["mission"] not in stored
    with engine.connect() as connection:
        assert verify(connection) == Valid(len(events(engine)))


def test_a_proposal_from_a_version_that_is_no_longer_in_force_is_stale(engine, org, owner, adr_example):
    first = propose_in(engine, org, owner, adr_example)
    other = propose_in(engine, org, owner, rich())
    assert first.base_version == other.base_version is None
    approve_in(engine, org, owner, first.number)
    before = events(engine)
    error = refused_approval(engine, org, owner, other.number)
    assert error.code == ErrorCode.STALE_PROPOSAL
    assert in_force(engine, org) == canonical_adr(adr_example)
    assert rows(engine, "SELECT version FROM kompany.policy_approval") == [(1,)]
    assert events(engine) == before


def test_a_proposal_from_version_one_is_stale_once_a_second_is_in_force(engine, org, owner, adr_example):
    approve_in(engine, org, owner, propose_in(engine, org, owner, adr_example).number)
    first = propose_in(engine, org, owner, rich())
    second = propose_in(engine, org, owner, minimal_with())
    approve_in(engine, org, owner, first.number)
    assert refused_approval(engine, org, owner, second.number).code == ErrorCode.STALE_PROPOSAL


def test_a_proposal_is_approved_once(engine, org, owner, adr_example):
    number = propose_in(engine, org, owner, adr_example).number
    approve_in(engine, org, owner, number)
    before = events(engine)
    assert refused_approval(engine, org, owner, number).code == ErrorCode.ALREADY_APPROVED
    assert events(engine) == before


def test_a_proposal_cannot_have_two_approvals_in_the_data(engine, org, owner, adr_example):
    number = propose_in(engine, org, owner, adr_example).number
    approve_in(engine, org, owner, number)
    with engine.connect() as connection:
        with pytest.raises(IntegrityError) as error:
            connection.execute(
                text(
                    "INSERT INTO kompany.policy_approval VALUES (:org, 2, :number, :owner, :now)"
                ),
                {"org": org, "number": number, "owner": owner, "now": NOW},
            )
    assert error.value.orig.diag.constraint_name == "policy_approval_organization_id_proposal_number_key"


def test_an_unknown_proposal_or_organization_is_refused(engine, org, owner):
    assert refused_approval(engine, org, owner, 1).code == ErrorCode.UNKNOWN_PROPOSAL
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    number = propose_in(engine, other, owner, minimal_with()).number
    assert refused_approval(engine, org, owner, number).code == ErrorCode.UNKNOWN_PROPOSAL
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            approve(connection, uuid4(), 1, owner, NOW)
    assert error.value.code == ErrorCode.UNKNOWN_ORGANIZATION


def test_an_unknown_approver_is_refused_and_nothing_stays(engine, org, owner):
    number = propose_in(engine, org, owner, minimal_with()).number
    before = events(engine)
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            approve(connection, org, number, uuid4(), NOW)
    assert (error.value.code, error.value.constraint) == (ErrorCode.MISSING_REFERENCE, "policy_approval_approved_by_fkey")
    assert in_force(engine, org) is None
    assert events(engine) == before


def test_a_naive_time_is_refused(engine, org, owner):
    number = propose_in(engine, org, owner, minimal_with()).number
    with engine.begin() as connection:
        with pytest.raises(ValueError):
            approve(connection, org, number, owner, datetime(2026, 12, 17))
        with pytest.raises(ValueError):
            save_statute(connection, org, minimal_with(), None, owner, "r", datetime(2026, 12, 17))


# Canonical but for the budget, which the canonical form writes as 10.
WHOLE_NUMBER_AS_FLOAT = {
    "schema": 1, "mission": "m", "extensions": {}, "phases": [], "agents": [], "actions": {},
    "budget": {"currency": "EUR", "monthly": 10.0, "unknown_cost": "stop"}, "approver": "owner", "goals": [],
}


def insert_proposal(engine, org, owner, document, hash_of):
    with engine.begin() as connection:
        connection.execute(
            insert(policy_version).values(
                organization_id=org, number=1, base_version=None, document=document, document_hash=hash_of,
                proposed_by=owner, reason="r", proposed_at=NOW,
            )
        )


@pytest.mark.parametrize(
    "document, hash_of",
    [
        pytest.param(minimal_with(), "0" * 64, id="a hash that is not the document's"),
        pytest.param(WHOLE_NUMBER_AS_FLOAT, document_hash(WHOLE_NUMBER_AS_FLOAT), id="a document that is not in canonical form"),
    ],
)
def test_a_statute_that_is_not_the_proposal_is_not_approved(engine, org, owner, document, hash_of):
    """The tables read back the canonical form: a stored proposal that differs from it was never canonical."""
    insert_proposal(engine, org, owner, document, hash_of)
    before = events(engine)
    error = refused_approval(engine, org, owner, 1)
    assert error.code == ErrorCode.SNAPSHOT_MISMATCH
    assert in_force(engine, org) is None
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(0,)]
    assert events(engine) == before


def test_an_approval_and_its_statute_stay_or_go_together(engine, org, owner, adr_example):
    number = propose_in(engine, org, owner, adr_example).number
    before = events(engine)
    with pytest.raises(RuntimeError):
        with engine.begin() as connection:
            approve(connection, org, number, owner, NOW)
            raise RuntimeError("the caller failed after the approval")
    assert in_force(engine, org) is None
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(0,)]
    assert rows(engine, "SELECT count(*) FROM kompany.agent") == [(0,)]
    assert events(engine) == before


def test_a_reference_that_the_catalog_lost_is_a_typed_error_at_approval(engine, org, owner):
    """The deferred keys are checked inside the approval, so a dangling one is refused as a statute error, not at commit."""
    number = propose_in(engine, org, owner, rich()).number
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.extension_version WHERE extension = 'files'"))
    error = refused_approval(engine, org, owner, number)
    assert error.code == ErrorCode.MISSING_REFERENCE and error.constraint


def test_after_an_approval_the_constraints_are_deferred_again(engine, org, owner, adr_example):
    number = propose_in(engine, org, owner, adr_example).number
    with engine.connect() as connection:
        transaction = connection.begin()
        approve(connection, org, number, owner, NOW)
        # An action rule gone under its grant: refused at once if the constraints were left immediate.
        connection.execute(text("DELETE FROM kompany.action_rule WHERE tool = 'create_pull_request'"))
        with pytest.raises(IntegrityError) as error:
            transaction.commit()
        assert error.value.orig.sqlstate == "23503"


def test_every_deferrable_constraint_starts_deferred(engine):
    """Approving restores the mode with DEFERRED: that is the mode of every constraint that can be deferred."""
    query = """
        SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'kompany' AND c.condeferrable AND c.condeferred = :deferred
    """
    with engine.connect() as connection:
        assert connection.execute(text(query), {"deferred": False}).scalar_one() == 0
        assert connection.execute(text(query), {"deferred": True}).scalar_one() > 0


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.policy_approval SET approved_at = now()",
        "UPDATE kompany.policy_approval SET version = 9",
        "UPDATE kompany.policy_approval SET proposal_number = 9",
    ],
)
def test_an_approval_cannot_be_updated(engine, org, owner, statement):
    approve_in(engine, org, owner, propose_in(engine, org, owner, minimal_with()).number)
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="immutable"):
            connection.execute(text(statement))


def test_deleting_an_organization_deletes_its_approvals(engine, org, owner):
    approve_in(engine, org, owner, propose_in(engine, org, owner, minimal_with()).number)
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.organization"))
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(0,)]


def test_deleting_a_proposal_deletes_its_approval(engine, org, owner):
    approve_in(engine, org, owner, propose_in(engine, org, owner, minimal_with()).number)
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.policy_version"))
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(0,)]


def test_the_statute_in_force_of_an_organization_without_one(engine, org):
    with engine.connect() as connection:
        with pytest.raises(StatuteError) as none:
            statute_in_force(connection, org)
        with pytest.raises(StatuteError) as unknown:
            statute_in_force(connection, uuid4())
    assert (none.value.code, unknown.value.code) == (ErrorCode.NO_STATUTE, ErrorCode.UNKNOWN_ORGANIZATION)


def test_a_version_that_does_not_exist(engine, org, owner):
    approve_in(engine, org, owner, propose_in(engine, org, owner, minimal_with()).number)
    with engine.connect() as connection:
        for version in (0, 2):
            with pytest.raises(StatuteError) as error:
                approved_version(connection, org, version)
            assert error.value.code == ErrorCode.UNKNOWN_VERSION
        with pytest.raises(StatuteError) as unknown:
            approved_version(connection, uuid4(), 1)
    assert unknown.value.code == ErrorCode.UNKNOWN_ORGANIZATION


def test_the_versions_come_newest_first_and_in_pages(engine, org, owner):
    for n in range(1, 5):
        save_in(engine, org, owner, minimal_with(mission=f"v{n}"), n - 1 or None, f"reason {n}", NOW + timedelta(minutes=n))
    with engine.connect() as connection:
        everything = approved_versions(connection, org, None, 10)
        assert [item.version for item in everything] == [4, 3, 2, 1]
        assert everything[0] == VersionSummary(
            4, 4, everything[0].document_hash, "reason 4", owner, NOW + timedelta(minutes=4)
        )
        assert [item.version for item in approved_versions(connection, org, None, 2)] == [4, 3]
        assert [item.version for item in approved_versions(connection, org, 3, 2)] == [2, 1]
        assert approved_versions(connection, org, 1, 2) == []


def test_an_organization_without_versions_has_an_empty_list_and_an_unknown_one_is_refused(engine, org):
    with engine.connect() as connection:
        assert approved_versions(connection, org, None, 10) == []
        with pytest.raises(StatuteError) as error:
            approved_versions(connection, uuid4(), None, 10)
    assert error.value.code == ErrorCode.UNKNOWN_ORGANIZATION


def test_saving_is_a_proposal_and_its_approval(engine, org, owner, adr_example):
    approval = save_in(engine, org, owner, adr_example, None, "first")
    assert (approval.version, approval.proposal_number, approval.reason) == (1, 1, "first")
    assert approval.document == canonical_adr(adr_example)
    second = save_in(engine, org, owner, rich(), 1, "second")
    assert (second.version, second.proposal_number) == (2, 2)
    assert [kind for kind, _ in events(engine)][-4:] == [
        "org.policy_proposed", "org.policy_approved", "org.policy_proposed", "org.policy_approved",
    ]


@pytest.mark.parametrize("base_version", [1, 2, 0])
def test_saving_from_a_base_that_is_not_in_force_is_stale(engine, org, owner, base_version):
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            save_statute(connection, org, minimal_with(), base_version, owner, "r", NOW)
    assert error.value.code == ErrorCode.STALE_PROPOSAL
    assert rows(engine, "SELECT count(*) FROM kompany.policy_version") == [(0,)]


def test_saving_from_no_statute_when_there_is_one_is_stale(engine, org, owner):
    save_in(engine, org, owner, minimal_with(), None)
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            save_statute(connection, org, minimal_with(mission="other"), None, owner, "r", NOW)
    assert error.value.code == ErrorCode.STALE_PROPOSAL


def test_a_save_that_is_refused_leaves_nothing(engine, org, owner, adr_example):
    save_in(engine, org, owner, adr_example, None)
    before = events(engine)
    cycle = minimal_with(agents=[{"id": "a", "name": "A", "role": "", "reports_to": "a", "model": "m", "tools": {}}])
    with pytest.raises(StatuteError) as error:
        with engine.begin() as connection:
            save_statute(connection, org, cycle, 1, owner, "r", NOW)
    assert error.value.code == ErrorCode.ORG_CHART_CYCLE
    assert in_force(engine, org) == canonical_adr(adr_example)
    assert events(engine) == before
    assert rows(engine, "SELECT count(*) FROM kompany.policy_version") == [(1,)]


THREADS = 6


def test_concurrent_saves_from_the_same_base_have_exactly_one_winner(engine, org, owner):
    start = Barrier(THREADS)

    def worker(n: int):
        with engine.connect() as connection:
            start.wait()
            try:
                with connection.begin():
                    return save_statute(connection, org, minimal_with(mission=f"save {n}"), None, owner, f"save {n}", NOW)
            except StatuteError as error:
                return error

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        results = [future.result() for future in [pool.submit(worker, n) for n in range(THREADS)]]
    wins = [result for result in results if isinstance(result, Approval)]
    refusals = [result for result in results if isinstance(result, StatuteError)]
    assert len(wins) == 1 and len(refusals) == THREADS - 1
    assert {error.code for error in refusals} == {ErrorCode.STALE_PROPOSAL}
    assert in_force(engine, org)["mission"] == wins[0].document["mission"]
    assert rows(engine, "SELECT version FROM kompany.policy_approval") == [(1,)]
    assert rows(engine, "SELECT count(*) FROM kompany.policy_version") == [(1,)]


def test_concurrent_approvals_of_proposals_from_the_same_base_have_exactly_one_winner(engine, org, owner):
    numbers = [propose_in(engine, org, owner, minimal_with(mission=f"p{n}")).number for n in range(THREADS)]
    start = Barrier(THREADS)

    def worker(number: int):
        with engine.connect() as connection:
            start.wait()
            try:
                with connection.begin():
                    return approve(connection, org, number, owner, NOW)
            except StatuteError as error:
                return error

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        results = [future.result() for future in [pool.submit(worker, number) for number in numbers]]
    assert sum(isinstance(result, Approval) for result in results) == 1
    assert {result.code for result in results if isinstance(result, StatuteError)} == {ErrorCode.STALE_PROPOSAL}
    assert rows(engine, "SELECT version FROM kompany.policy_approval") == [(1,)]


def test_approving_holds_the_row_of_the_organization_until_the_transaction_ends(engine, org, owner):
    """The races above may or may not hit the window; this one proves the lock that closes it.

    The foreign keys of the statute rows take a weaker lock on the organization, one that does not conflict with this one.
    """
    number = propose_in(engine, org, owner, minimal_with()).number
    lock = "SELECT id FROM kompany.organization WHERE id = :org FOR NO KEY UPDATE NOWAIT"
    with engine.connect() as approving, engine.connect() as other:
        transaction = approving.begin()
        approve(approving, org, number, owner, NOW)
        with other.begin(), pytest.raises(DBAPIError) as error:
            other.execute(text(lock), {"org": org})
        assert error.value.orig.sqlstate == "55P03"
        transaction.commit()
        with other.begin():
            assert other.execute(text(lock), {"org": org}).scalar_one() == org


def test_saving_holds_the_row_of_the_organization_until_the_transaction_ends(engine, org, owner):
    lock = "SELECT id FROM kompany.organization WHERE id = :org FOR NO KEY UPDATE NOWAIT"
    with engine.connect() as saving, engine.connect() as other:
        transaction = saving.begin()
        save_statute(saving, org, minimal_with(), None, owner, "r", NOW)
        with other.begin(), pytest.raises(DBAPIError) as error:
            other.execute(text(lock), {"org": org})
        assert error.value.orig.sqlstate == "55P03"
        transaction.rollback()


def test_the_ledger_stays_valid_across_saves(engine, org, owner, adr_example):
    save_in(engine, org, owner, adr_example, None)
    save_in(engine, org, owner, rich(), 1)
    with engine.connect() as connection:
        assert verify(connection) == Valid(len(events(engine)))
    assert json.loads(rows(engine, "SELECT data FROM kompany.event ORDER BY seq DESC LIMIT 1")[0][0])["version"] == 2
