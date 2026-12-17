from datetime import timedelta

import pytest
from sqlalchemy import text
from support import NOW, approve_next, events, minimal_with, policy_kinds, rich, rows

from kompany.org import approve, create_organization, deployment, deployments, propose

pytestmark = pytest.mark.db

LATER = NOW + timedelta(minutes=5)
EARLIER = NOW - timedelta(minutes=5)
NAME = "ka-0123456789abcdef0123"


def revision(agent="dev", phase="plan", name=NAME, free=("github.get_issue",), approval=()):
    return deployments.RecordedRevision(
        agent, phase, name, "r1", {"free": list(free), "approval": list(approval)}
    )


def read(engine, org, version):
    with engine.connect() as connection:
        return deployment(connection, org, version)


def next_attempt(engine, org, version):
    return rows(
        engine,
        f"SELECT next_attempt_at FROM kompany.policy_deployment WHERE organization_id = '{org}' AND version = {version}",
    )[0][0]


def move(engine, function, *args):
    with engine.begin() as connection:
        return function(connection, *args)


def applying(engine, org, owner, document=None, now=NOW) -> int:
    version = approve_next(engine, org, owner, document, now)
    assert move(engine, deployments.start, org, version, now)
    return version


def in_force(engine, org, owner, document=None, now=NOW) -> int:
    version = applying(engine, org, owner, document, now)
    assert move(engine, deployments.put_in_force, org, version, [revision()], now)
    return version


def set_state(engine, org, version, state, **columns):
    values = {"state": state, "error_code": None, "in_force_at": None, "next_attempt_at": None} | columns
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE kompany.policy_deployment SET state = :state, error_code = :error_code, "
                "in_force_at = :in_force_at, next_attempt_at = :next_attempt_at "
                "WHERE organization_id = :org AND version = :version"
            ),
            {"org": org, "version": version} | values,
        )


def state_of(engine, org, version) -> str:
    return read(engine, org, version).state


def test_a_new_deployment_waits_for_no_time(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert next_attempt(engine, org, version) is None


def test_only_what_can_be_worked_on_is_claimable(engine, org, owner):
    version = approve_next(engine, org, owner)
    with engine.connect() as connection:
        assert deployments.claimable(connection, NOW, 10) == [(org, version)]
    set_state(engine, org, version, "pending", next_attempt_at=LATER)
    with engine.connect() as connection:
        assert deployments.claimable(connection, NOW, 10) == []
        assert deployments.claimable(connection, LATER, 10) == [(org, version)]
    set_state(engine, org, version, "applying")
    with engine.connect() as connection:
        assert deployments.claimable(connection, EARLIER, 10) == [(org, version)]
    for state, columns in (
        ("in_force", {"in_force_at": NOW}),
        ("rejected", {"error_code": "boom"}),
        ("superseded", {}),
    ):
        set_state(engine, org, version, state, **columns)
        with engine.connect() as connection:
            assert deployments.claimable(connection, LATER, 10) == []


def test_the_oldest_deployments_come_first_and_no_more_than_the_limit(engine, org, owner):
    with engine.begin() as connection:
        others = [create_organization(connection, f"Other {n}", NOW) for n in range(3)]
    for number, other in enumerate(others):
        approve_next(engine, other, owner, now=NOW + timedelta(seconds=(5 - number)))
    with engine.connect() as connection:
        assert [key[0] for key in deployments.claimable(connection, LATER, 10)] == others[::-1]
        assert [key[0] for key in deployments.claimable(connection, LATER, 2)] == others[::-1][:2]


def test_start_begins_an_attempt_and_counts_it(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert move(engine, deployments.start, org, version, LATER)
    found = read(engine, org, version)
    assert (found.state, found.attempts, found.updated_at) == ("applying", 1, LATER)


def test_start_takes_up_what_a_crash_left_and_counts_that_attempt_too(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.start, org, version, LATER)
    assert read(engine, org, version).attempts == 2


def test_start_clears_the_time_of_the_next_attempt(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.postpone, org, version, NOW, LATER)
    assert next_attempt(engine, org, version) == LATER
    assert move(engine, deployments.start, org, version, LATER)
    assert next_attempt(engine, org, version) is None


def test_start_does_not_take_a_deployment_before_its_time(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.postpone, org, version, NOW, LATER)
    assert not move(engine, deployments.start, org, version, NOW)
    assert (state_of(engine, org, version), read(engine, org, version).attempts) == ("pending", 1)


@pytest.mark.parametrize(
    ("state", "columns"),
    [("in_force", {"in_force_at": NOW}), ("rejected", {"error_code": "boom"}), ("superseded", {})],
)
def test_start_leaves_what_has_ended(engine, org, owner, state, columns):
    version = approve_next(engine, org, owner)
    set_state(engine, org, version, state, **columns)
    assert not move(engine, deployments.start, org, version, NOW)
    assert (state_of(engine, org, version), read(engine, org, version).attempts) == (state, 0)


def test_postpone_returns_the_deployment_to_pending_with_the_time_of_the_next_attempt(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.postpone, org, version, LATER, LATER + timedelta(seconds=7))
    found = read(engine, org, version)
    assert (found.state, found.attempts, found.updated_at) == ("pending", 1, LATER)
    assert next_attempt(engine, org, version) == LATER + timedelta(seconds=7)
    with engine.connect() as connection:
        assert deployments.claimable(connection, LATER, 10) == []
        assert deployments.claimable(connection, LATER + timedelta(seconds=7), 10) == [(org, version)]


def test_postpone_only_moves_an_applying_deployment(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert not move(engine, deployments.postpone, org, version, NOW, LATER)
    assert next_attempt(engine, org, version) is None


def test_a_superseded_deployment_cannot_be_postponed_rejected_or_put_in_force(engine, org, owner):
    old = applying(engine, org, owner)
    new = approve_next(engine, org, owner, rich())
    assert not move(engine, deployments.postpone, org, old, NOW, LATER)
    assert not move(engine, deployments.reject, org, old, "kagent_refused", "no", NOW)
    assert not move(engine, deployments.put_in_force, org, old, [revision()], NOW)
    assert [(v, state_of(engine, org, v)) for v in (old, new)] == [(old, "superseded"), (new, "pending")]
    assert policy_kinds(engine) == ["org.policy_approved", "org.policy_approved"]
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]


def test_reject_records_why_and_says_so_in_the_ledger(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.reject, org, version, "kagent_refused", "Accepted is False", LATER)
    found = read(engine, org, version)
    assert (found.state, found.error_code, found.error_message, found.updated_at) == (
        "rejected",
        "kagent_refused",
        "Accepted is False",
        LATER,
    )
    assert events(engine)[-1] == (
        "org.policy_rejected",
        {"code": "kagent_refused", "organization_id": str(org), "version": version},
    )


def test_a_message_that_is_too_long_is_cut_to_what_the_column_holds(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.reject, org, version, "kagent_refused", "x" * 5000, NOW)
    assert read(engine, org, version).error_message == "x" * deployments.MAX_MESSAGE_LENGTH


def test_reject_only_moves_an_applying_deployment(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert not move(engine, deployments.reject, org, version, "kagent_refused", "no", NOW)
    assert state_of(engine, org, version) == "pending"
    assert policy_kinds(engine) == ["org.policy_approved"]


def test_put_in_force_records_the_revisions_and_says_so_in_the_ledger(engine, org, owner):
    version = applying(engine, org, owner)
    recorded = [
        revision("dev", "plan", free=("a.b",), approval=("c.d",)),
        revision("dev", "build", name="ka-fffffffffffffffffff0", free=()),
    ]
    assert move(engine, deployments.put_in_force, org, version, recorded, LATER)
    found = read(engine, org, version)
    assert (found.state, found.in_force_at, found.updated_at) == ("in_force", LATER, LATER)
    assert rows(
        engine,
        "SELECT agent_id, phase_id, kagent_name, revision, tools, recorded_at FROM kompany.agent_revision "
        "ORDER BY phase_id",
    ) == [
        ("dev", "build", "ka-fffffffffffffffffff0", "r1", {"free": [], "approval": []}, LATER),
        ("dev", "plan", NAME, "r1", {"free": ["a.b"], "approval": ["c.d"]}, LATER),
    ]
    assert events(engine)[-1] == (
        "org.policy_in_force",
        {"agents": 2, "organization_id": str(org), "version": version},
    )


def test_a_version_in_force_with_no_agents_records_none(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.put_in_force, org, version, [], NOW)
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]
    assert events(engine)[-1][1]["agents"] == 0


def test_putting_a_version_in_force_supersedes_the_one_that_was(engine, org, owner):
    first = in_force(engine, org, owner)
    second = applying(engine, org, owner, rich(), LATER)
    assert state_of(engine, org, first) == "in_force"
    assert move(engine, deployments.put_in_force, org, second, [revision()], LATER)
    assert (state_of(engine, org, first), state_of(engine, org, second)) == ("superseded", "in_force")
    assert read(engine, org, first).in_force_at == NOW
    assert rows(engine, "SELECT version FROM kompany.agent_revision ORDER BY version") == [(first,), (second,)]


def test_putting_a_version_in_force_leaves_the_other_organizations_alone(engine, org, owner):
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    kept = in_force(engine, other, owner)
    in_force(engine, org, owner)
    assert state_of(engine, other, kept) == "in_force"


def test_a_version_that_cannot_be_put_in_force_writes_nothing_else(engine, org, owner):
    first = in_force(engine, org, owner)
    pending = approve_next(engine, org, owner, rich(), LATER)
    before = (policy_kinds(engine), rows(engine, "SELECT count(*) FROM kompany.agent_revision"))
    assert not move(engine, deployments.put_in_force, org, pending, [revision(name="ka-fffffffffffffffffff0")], LATER)
    assert (policy_kinds(engine), rows(engine, "SELECT count(*) FROM kompany.agent_revision")) == before
    assert (state_of(engine, org, first), state_of(engine, org, pending)) == ("in_force", "pending")


def test_is_current_while_the_version_is_being_applied(engine, org, owner):
    version = approve_next(engine, org, owner)
    with engine.connect() as connection:
        assert not deployments.is_current(connection, org, version)
    move(engine, deployments.start, org, version, NOW)
    with engine.connect() as connection:
        assert deployments.is_current(connection, org, version)
    approve_next(engine, org, owner, rich())
    with engine.connect() as connection:
        assert not deployments.is_current(connection, org, version)


def listening(engine):
    connection = engine.connect().execution_options(isolation_level="AUTOCOMMIT")
    connection.execute(text(f"LISTEN {deployments.NOTIFY_CHANNEL}"))
    return connection


def heard(connection, wait: float) -> list[str]:
    return [n.channel for n in connection.connection.driver_connection.notifies(timeout=wait, stop_after=1)]


def test_an_approval_wakes_whoever_listens_once_it_is_committed(engine, org, owner):
    ear = listening(engine)
    try:
        with engine.begin() as connection:
            proposal = propose(connection, org, minimal_with(), owner, "r", NOW)
            approve(connection, org, proposal.number, owner, NOW)
            assert heard(ear, 0.05) == []
        assert heard(ear, 2) == [deployments.NOTIFY_CHANNEL]
    finally:
        ear.invalidate()
        ear.close()


def test_an_approval_that_fails_wakes_nobody(engine, org, owner):
    ear = listening(engine)
    try:
        with pytest.raises(RuntimeError):
            with engine.begin() as connection:
                proposal = propose(connection, org, minimal_with(), owner, "r", NOW)
                approve(connection, org, proposal.number, owner, NOW)
                raise RuntimeError
        assert heard(ear, 0.1) == []
    finally:
        ear.invalidate()
        ear.close()
