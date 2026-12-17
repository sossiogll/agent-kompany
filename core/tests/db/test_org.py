import copy
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from support import NOW, agent, canonical_adr, document_hash, events, goal, minimal_with, reorder_document, rich, rows

from kompany.ledger import Valid, verify
from kompany.ledger.chain import canonical_json
from kompany.org import (
    ErrorCode,
    Proposal,
    StatuteError,
    create_organization,
    parse_document,
    propose,
    read_statute,
    write_statute,
)

pytestmark = pytest.mark.db


def propose_in(engine, org, owner, document, reason="a reason") -> Proposal:
    with engine.begin() as connection:
        return propose(connection, org, document, owner, reason, NOW)


def refusal(engine, org, owner, document) -> StatuteError:
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as error:
            propose(connection, org, document, owner, "a reason", NOW)
    return error.value


def stored_statute(engine, org, document) -> dict:
    """The document as the tables give it back, after the transaction that wrote it committed (so it is valid)."""
    with engine.begin() as connection:
        write_statute(connection, org, parse_document(document), 1)
    with engine.connect() as connection:
        return read_statute(connection, org)


def test_the_adr_example_is_proposed(engine, org, owner, adr_example):
    proposal = propose_in(engine, org, owner, adr_example, "first statute")
    expected = canonical_adr(adr_example)
    assert (proposal.number, proposal.base_version) == (1, None)
    assert proposal.document == expected
    assert proposal.document_hash == document_hash(expected)
    (row,) = rows(engine, "SELECT number, base_version, document, document_hash, reason, proposed_by FROM kompany.policy_version")
    assert row == (1, None, expected, proposal.document_hash, "first statute", owner)
    assert events(engine)[-1] == (
        "org.policy_proposed",
        {"organization_id": str(org), "number": 1, "document_hash": proposal.document_hash},
    )
    with engine.connect() as connection:
        assert verify(connection) == Valid(len(events(engine)))


@pytest.mark.parametrize("make", [lambda adr: adr, lambda adr: rich(), lambda adr: smallest(adr)])
def test_the_canonical_form_is_a_fixed_point(engine, org, adr_example, make):
    first = stored_statute(engine, org, make(adr_example))
    assert stored_statute(engine, org, first) == first
    assert canonical_json(first) == canonical_json(stored_statute(engine, org, first))


def smallest(adr_example: dict) -> dict:
    """A document with no agent, goal or action."""
    return {**adr_example, "agents": [], "actions": {}, "goals": [], "extensions": {}}


def test_the_canonical_form_of_a_document_with_every_optional_part(engine, org):
    canonical = stored_statute(engine, org, rich())
    assert [agent["id"] for agent in canonical["agents"]] == ["boss", "lead", "scout", "worker"]
    agents = {agent["id"]: agent for agent in canonical["agents"]}
    assert agents["lead"]["tools"] == {"plan": ["files.read", "files.write", "github.create_pull_request"]}
    assert agents["scout"]["tools"] == {} and agents["worker"]["tools"] == {}
    assert [cap["per"] for cap in canonical["actions"]["github.create_pull_request"]["caps"]] == ["hour", "day", "month"]
    assert canonical["actions"]["files.read"] == {"class": "free", "caps": [], "arguments": {}}
    assert canonical["actions"]["github.get_issue"]["arguments"]["repository"]["one_of"] == [
        "b", "a", 2, 1.5, None, True, {"y": [1, 2], "x": 0},
    ]
    assert canonical["budget"]["monthly"] == 12.5
    first, second, third = canonical["goals"]
    assert first["for"] == ["lead", "worker"] and first["target"] == {"min": 2.5} and first["deadline"] == "2026-12-31"
    assert first["cadence"] == {"every": "week", "day": "mon"}
    assert second["for"] == "all" and second["description"] == "" and second["target"] is None
    assert second["measure"] is None and second["responsible"] is None and second["cadence"] == {"every": "manual"}
    assert third["target"] == {"max": 10}


def test_the_canonical_form_does_not_depend_on_the_order_of_the_document(engine, org):
    original = stored_statute(engine, org, rich())
    other = stored_statute(engine, org, reorder_document(rich()))
    assert canonical_json(other) == canonical_json(original)
    assert other == original


def test_proposals_in_another_order_have_the_same_hash(engine, org, owner):
    first = propose_in(engine, org, owner, rich())
    second = propose_in(engine, org, owner, reorder_document(rich()))
    assert (first.number, second.number) == (1, 2)
    assert first.document_hash == second.document_hash and first.document == second.document


def test_an_organization_without_a_statute_reads_as_none(engine, org):
    with engine.connect() as connection:
        assert read_statute(connection, org) is None


def test_writing_again_replaces_the_statute(engine, org, adr_example):
    stored_statute(engine, org, rich())
    assert stored_statute(engine, org, adr_example) == canonical_adr(adr_example)
    assert rows(engine, "SELECT count(*) FROM kompany.agent") == [(1,)]



DATABASE_REFUSALS = [
    pytest.param(
        {"agents": [agent("dev", tools={"plan": ["github.count_open_issues"]})]},
        ErrorCode.MISSING_REFERENCE, "tool_grant_organization_id_extension_tool_fkey", id="a grant without its action rule",
    ),
    pytest.param(
        {"agents": [agent("dev"), agent("other", name="DEV")]},
        ErrorCode.DUPLICATE, "agent_name_key", id="two agent names that differ in case",
    ),
    pytest.param(
        {"actions": {"files.read": {"class": "free"}}},
        ErrorCode.MISSING_REFERENCE, "action_rule_organization_id_extension_version_fkey",
        id="a tool of an extension that is not pinned",
    ),
    pytest.param(
        {"extensions": {"github": "9.9.9"}},
        ErrorCode.MISSING_REFERENCE, "policy_extension_extension_version_fkey", id="a version that is not registered",
    ),
    pytest.param(
        {"actions": {"github.nothing": {"class": "free"}}},
        ErrorCode.MISSING_REFERENCE, "action_rule_extension_version_tool_fkey", id="a tool the version does not offer",
    ),
    pytest.param(
        {"actions": {"github.get_issue": {"class": "free", "arguments": {"colour": {"one_of": ["x"]}}}}},
        ErrorCode.MISSING_REFERENCE, "argument_rule_extension_version_tool_parameter_fkey",
        id="an argument the tool does not have",
    ),
    pytest.param(
        {"actions": {"github.get_issue": {"class": "free", "caps": [{"max": 1, "per": "day"}, {"max": 2, "per": "day"}]}}},
        ErrorCode.DUPLICATE, "action_cap_pkey", id="two caps for a period",
    ),
    pytest.param(
        {"agents": [agent("dev", tools={"nowhere": ["github.get_issue"]})]},
        ErrorCode.MISSING_REFERENCE, "tool_grant_organization_id_phase_id_fkey", id="a grant in a phase that does not exist",
    ),
    pytest.param(
        {"phases": [{"id": "plan", "name": "A", "plan_confirmation": False}, {"id": "plan", "name": "B", "plan_confirmation": False}]},
        ErrorCode.DUPLICATE, "phase_pkey", id="a phase twice",
    ),
    pytest.param(
        {
            "agents": [agent("dev", tools={"plan": ["github.get_issue"]}), agent("other")],
            "goals": [goal(**{"for": ["other"], "responsible": "dev", "measure": {"phase": "plan", "tool": "github.get_issue"}})],
        },
        ErrorCode.MISSING_REFERENCE, "goal_audience_responsible_fkey", id="a responsible outside the audience of the goal",
    ),
    pytest.param(
        {"goals": [goal(**{"for": ["dev"], "responsible": "dev", "measure": {"phase": "plan", "tool": "github.get_issue"}})]},
        ErrorCode.MISSING_REFERENCE, "goal_organization_id_responsible_id_measure_phase_measure__fkey",
        id="a goal measured by a tool its responsible does not have",
    ),
    pytest.param({"goals": [goal(**{"for": ["ghost"]})]}, ErrorCode.MISSING_REFERENCE, "goal_audience_organization_id_agent_id_fkey", id="an audience agent that does not exist"),
    pytest.param({"goals": [goal(**{"for": ["dev", "dev"]})]}, ErrorCode.DUPLICATE, "goal_audience_pkey", id="an agent twice in an audience"),
    pytest.param({"goals": [goal(cadence={"every": "week", "day": "mon"})]}, ErrorCode.INVALID_VALUE, "goal_check5", id="a weekly goal without a responsible"),
]


@pytest.mark.parametrize("changes, code, constraint", DATABASE_REFUSALS)
def test_a_database_refusal_is_a_typed_error(engine, org, owner, changes, code, constraint):
    error = refusal(engine, org, owner, minimal_with(**changes))
    assert (error.code, error.constraint) == (code, constraint)
    assert error.path is None


def test_a_cycle_in_the_org_chart_is_refused_with_the_path_of_an_agent_in_it(engine, org, owner):
    document = minimal_with(agents=[agent("tail", "a"), agent("a", "b"), agent("b", "c"), agent("c", "a")])
    error = refusal(engine, org, owner, document)
    assert error.code == ErrorCode.ORG_CHART_CYCLE
    assert error.path in ("agents[1]", "agents[2]", "agents[3]") and error.constraint is None


def test_an_agent_that_reports_to_itself_is_a_cycle(engine, org, owner):
    error = refusal(engine, org, owner, minimal_with(agents=[agent("dev", "dev")]))
    assert (error.code, error.path) == (ErrorCode.ORG_CHART_CYCLE, "agents[0]")


def test_a_chain_as_long_as_the_agents_is_not_a_cycle(engine, org, owner):
    chain = [agent(f"a{n}", f"a{n + 1}" if n < 5 else None) for n in range(6)]
    assert propose_in(engine, org, owner, minimal_with(agents=chain)).number == 1


def test_a_superior_that_is_not_in_the_document_is_a_missing_reference(engine, org, owner):
    error = refusal(engine, org, owner, minimal_with(agents=[agent("dev", "nobody"), agent("under", "dev")]))
    assert error.code == ErrorCode.MISSING_REFERENCE
    assert error.constraint == "agent_organization_id_parent_id_parent_depth_fkey"


def test_an_error_does_not_carry_the_document(engine, org, owner):
    error = refusal(engine, org, owner, minimal_with(mission="secret " * 700))
    assert "secret" not in str(error) and error.__cause__ is None


@pytest.mark.parametrize(
    "document, code",
    [
        ([], ErrorCode.INVALID_DOCUMENT),
        ({"schema": 2}, ErrorCode.UNSUPPORTED_SCHEMA),
        (minimal_with(mission=1), ErrorCode.INVALID_DOCUMENT),
    ],
)
def test_a_document_of_the_wrong_shape_is_refused_before_the_database(engine, org, owner, document, code):
    assert refusal(engine, org, owner, document).code == code


def in_force(engine, org, document, version=1):
    with engine.begin() as connection:
        write_statute(connection, org, parse_document(document), version)


def test_validating_leaves_the_statute_in_force_untouched(engine, org, owner, adr_example):
    in_force(engine, org, adr_example)
    before = canonical_adr(adr_example)
    with engine.begin() as connection:
        proposal = propose(connection, org, rich(), owner, "r", NOW)
        assert read_statute(connection, org) == before
    assert proposal.document != before
    with engine.connect() as connection:
        assert read_statute(connection, org) == before


def test_a_refused_proposal_leaves_the_statute_in_force_untouched(engine, org, owner, adr_example):
    in_force(engine, org, adr_example)
    before = canonical_adr(adr_example)
    with engine.begin() as connection:
        for document in (minimal_with(agents=[agent("dev", "nobody")]), minimal_with(agents=[agent("a", "a")])):
            with pytest.raises(StatuteError):
                propose(connection, org, document, owner, "r", NOW)
            assert read_statute(connection, org) == before
    with engine.connect() as connection:
        assert read_statute(connection, org) == before


@pytest.mark.parametrize("valid", [True, False])
def test_validating_restores_the_deferral_of_the_constraints(engine, org, owner, adr_example, valid):
    in_force(engine, org, adr_example)
    with engine.connect() as connection:
        transaction = connection.begin()
        if valid:
            propose(connection, org, rich(), owner, "r", NOW)
        else:
            with pytest.raises(StatuteError):
                propose(connection, org, minimal_with(agents=[agent("dev", "nobody")]), owner, "r", NOW)
        # An action rule gone under its grant: refused at once if the constraints were left immediate.
        connection.execute(text("DELETE FROM kompany.action_rule WHERE tool = 'create_pull_request'"))
        with pytest.raises(IntegrityError) as error:
            transaction.commit()
        assert error.value.orig.sqlstate == "23503"


def test_a_refused_proposal_writes_no_row_and_no_ledger_entry(engine, org, owner):
    before = events(engine)
    with engine.begin() as connection:
        for document in (minimal_with(agents=[agent("dev", "nobody")]), minimal_with(agents=[agent("a", "a")]), []):
            with pytest.raises(StatuteError):
                propose(connection, org, document, owner, "r", NOW)
        assert connection.execute(text("SELECT count(*) FROM kompany.policy_version")).scalar_one() == 0
        assert connection.execute(text("SELECT count(*) FROM kompany.policy")).scalar_one() == 0
    assert events(engine) == before


def test_a_proposal_with_an_unknown_proposer_or_a_long_reason_is_refused(engine, org, owner):
    before = events(engine)
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as unknown:
            propose(connection, org, minimal_with(), uuid4(), "r", NOW)
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as long:
            propose(connection, org, minimal_with(), owner, "r" * 1001, NOW)
    assert (unknown.value.code, unknown.value.constraint) == (ErrorCode.MISSING_REFERENCE, "policy_version_proposed_by_fkey")
    assert (long.value.code, long.value.constraint) == (ErrorCode.INVALID_VALUE, "policy_version_reason_check")
    assert events(engine) == before


def test_a_nul_character_is_refused_before_the_database(engine, org, owner, adr_example):
    in_force(engine, org, adr_example)
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as error:
            propose(connection, org, minimal_with(mission="a\x00b"), owner, "r", NOW)
        assert error.value.code == ErrorCode.INVALID_DOCUMENT
        assert propose(connection, org, minimal_with(), owner, "r", NOW).number == 1
    with engine.connect() as connection:
        assert read_statute(connection, org) == canonical_adr(adr_example)


def test_a_cap_too_large_for_the_database_is_refused_before_it(engine, org, owner, adr_example):
    document = copy.deepcopy(adr_example)
    document["actions"]["github.create_pull_request"]["caps"] = [{"max": 2**31, "per": "day"}]
    error = refusal(engine, org, owner, document)
    assert (error.code, error.path) == (ErrorCode.INVALID_DOCUMENT, "actions.github.create_pull_request.caps[0].max")


def test_the_second_proposal_is_number_two_from_the_version_in_force(engine, org, owner, adr_example):
    first = propose_in(engine, org, owner, adr_example)
    in_force(engine, org, adr_example)
    with engine.begin() as connection:
        connection.execute(text("UPDATE kompany.policy SET version = 3"))
    second = propose_in(engine, org, owner, rich())
    third = propose_in(engine, org, owner, rich())
    assert (first.number, first.base_version) == (1, None)
    assert (second.number, second.base_version) == (2, 3)
    assert (third.number, third.base_version) == (3, 3)


def test_each_organization_numbers_its_own_proposals(engine, org, owner):
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    assert [propose_in(engine, org, owner, minimal_with()).number for _ in range(2)] == [1, 2]
    assert propose_in(engine, other, owner, minimal_with()).number == 1


def test_an_unknown_organization_is_refused(engine, owner):
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as error:
            propose(connection, uuid4(), minimal_with(), owner, "r", NOW)
    assert error.value.code == ErrorCode.UNKNOWN_ORGANIZATION


def test_a_naive_time_is_refused(engine, org, owner):
    with engine.begin() as connection:
        with pytest.raises(ValueError):
            propose(connection, org, minimal_with(), owner, "r", datetime(2026, 12, 17))
        with pytest.raises(ValueError):
            create_organization(connection, "Naive", datetime(2026, 12, 17))


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.policy_version SET reason = 'changed'",
        "UPDATE kompany.policy_version SET document = '{}'::jsonb",
        "UPDATE kompany.policy_version SET number = 9",
    ],
)
def test_a_proposal_cannot_be_updated(engine, org, owner, statement):
    propose_in(engine, org, owner, minimal_with())
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="immutable"):
            connection.execute(text(statement))


def test_deleting_an_organization_deletes_its_proposals(engine, org, owner):
    propose_in(engine, org, owner, minimal_with())
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.organization"))
    assert rows(engine, "SELECT count(*) FROM kompany.policy_version") == [(0,)]


THREADS = 6


def test_concurrent_proposals_of_one_organization_are_numbered_without_gaps(engine, org, owner):
    start = Barrier(THREADS)

    def worker(n: int):
        with engine.connect() as connection:
            start.wait()
            with connection.begin():
                return propose(connection, org, rich(), owner, f"proposal {n}", NOW)

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        proposals = [future.result() for future in [pool.submit(worker, n) for n in range(THREADS)]]
    assert sorted(proposal.number for proposal in proposals) == list(range(1, THREADS + 1))
    assert len({proposal.document_hash for proposal in proposals}) == 1
    assert rows(engine, "SELECT number FROM kompany.policy_version ORDER BY number") == [(n,) for n in range(1, THREADS + 1)]
    with engine.connect() as connection:
        assert verify(connection) == Valid(len(events(engine)))


def test_proposing_holds_the_row_of_the_organization_until_the_transaction_ends(engine, org, owner):
    """The race above may or may not hit the window; this one proves the lock that closes it.

    The foreign keys of the statute rows take a weaker lock on the organization, one that does not conflict with this one.
    """
    lock = "SELECT id FROM kompany.organization WHERE id = :org FOR NO KEY UPDATE NOWAIT"
    with engine.connect() as proposing, engine.connect() as other:
        transaction = proposing.begin()
        propose(proposing, org, minimal_with(), owner, "r", NOW)
        with other.begin(), pytest.raises(DBAPIError) as error:
            other.execute(text(lock), {"org": org})
        assert error.value.orig.sqlstate == "55P03"
        transaction.commit()
        with other.begin():
            assert other.execute(text(lock), {"org": org}).scalar_one() == org


def test_an_organization_is_created_with_a_ledger_entry(engine):
    with engine.begin() as connection:
        organization_id = create_organization(connection, "Acme", NOW)
    assert rows(engine, "SELECT id, name, created_at FROM kompany.organization") == [(organization_id, "Acme", NOW)]
    assert events(engine) == [("org.organization_created", {"organization_id": str(organization_id)})]


@pytest.mark.parametrize("name, code", [("", "organization_name_check"), ("x" * 121, "organization_name_check")])
def test_an_organization_name_out_of_bounds_is_an_invalid_value(engine, name, code):
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as error:
            create_organization(connection, name, NOW)
    assert (error.value.code, error.value.constraint) == (ErrorCode.INVALID_VALUE, code)
    assert events(engine) == []


def test_a_missing_name_is_an_invalid_value(engine):
    with engine.begin() as connection:
        with pytest.raises(StatuteError) as error:
            create_organization(connection, None, NOW)
    assert error.value.code == ErrorCode.INVALID_VALUE
