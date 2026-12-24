import threading
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text
from support import NOW, approve_next, events, minimal_with, policy_kinds, rich, rows

from kompany.org import (
    ErrorCode,
    StatuteError,
    approve,
    checked_extension,
    create_organization,
    deployment,
    deployment_overview,
    deployments,
    propose,
    recorded_revisions,
)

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
    assert move(engine, deployments.put_in_force, org, version, [revision()], [], now)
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
    assert not move(engine, deployments.put_in_force, org, old, [revision()], [], NOW)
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
    assert move(engine, deployments.put_in_force, org, version, recorded, [], LATER)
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


def test_put_in_force_records_the_revisions_the_extensions_were_checked_at(engine, org, owner):
    version = applying(engine, org, owner)
    checked = [deployments.RecordedExtension("github", "1.2.0", NAME, "r7")]
    assert move(engine, deployments.put_in_force, org, version, [], checked, LATER)
    assert rows(
        engine,
        "SELECT version, extension, extension_version, kagent_name, revision, recorded_at FROM kompany.extension_revision",
    ) == [(version, "github", "1.2.0", NAME, "r7", LATER)]


def test_a_version_that_is_not_applying_records_no_revision_of_an_extension(engine, org, owner):
    version = approve_next(engine, org, owner)
    checked = [deployments.RecordedExtension("github", "1.2.0", NAME, "r7")]
    assert not move(engine, deployments.put_in_force, org, version, [], checked, LATER)
    assert rows(engine, "SELECT count(*) FROM kompany.extension_revision") == [(0,)]


def checked(engine, org, extension="github", version="1.2.0"):
    with engine.connect() as connection:
        return checked_extension(connection, org, extension, version)


def recorded(revision_of_check="r7", version="1.2.0"):
    return deployments.RecordedExtension("github", version, NAME, revision_of_check)


def test_what_was_checked_of_an_extension_is_that_of_the_deployment_in_force(engine, org, owner):
    first = applying(engine, org, owner)
    assert checked(engine, org) is None
    assert move(engine, deployments.put_in_force, org, first, [], [recorded("r1")], NOW)
    assert checked(engine, org) == recorded("r1")
    assert checked(engine, org, version="9.9.9") is None
    assert checked(engine, org, extension="files") is None
    assert checked(engine, uuid4()) is None


def test_a_deployment_that_is_not_in_force_does_not_count(engine, org, owner):
    first = applying(engine, org, owner)
    assert move(engine, deployments.put_in_force, org, first, [], [recorded("r1")], NOW)
    # Neither a newer version on its way nor a rejected one replaces what is in force.
    second = applying(engine, org, owner)
    assert checked(engine, org) == recorded("r1")
    assert move(engine, deployments.reject, org, second, "kagent_refused", "no", NOW)
    assert checked(engine, org) == recorded("r1")
    third = applying(engine, org, owner)
    assert move(engine, deployments.put_in_force, org, third, [], [], NOW)
    # The superseded one still holds its rows.
    assert checked(engine, org) is None


def test_revisions_of_deployments_that_are_not_in_force_are_ignored(engine, org, owner):
    version = approve_next(engine, org, owner)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO kompany.extension_revision (organization_id, version, extension, extension_version, "
                "kagent_name, revision, recorded_at) VALUES (:org, :version, 'github', '1.2.0', :name, 'r', :now)"
            ),
            {"org": org, "version": version, "name": NAME, "now": NOW},
        )
    for state in ("pending", "applying", "rejected", "superseded"):
        with engine.begin() as connection:
            error = "'x'" if state == "rejected" else "NULL"
            connection.execute(
                text(f"UPDATE kompany.policy_deployment SET state = '{state}', error_code = {error}, error_message = {error}")
            )
        assert checked(engine, org) is None, state


def test_another_organization_has_nothing_checked(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.put_in_force, org, version, [], [recorded()], NOW)
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    assert checked(engine, other) is None
    theirs = applying(engine, other, owner)
    assert move(engine, deployments.put_in_force, other, theirs, [], [recorded("theirs")], NOW)
    assert checked(engine, org) == recorded()


def test_a_version_in_force_with_no_agents_records_none(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.put_in_force, org, version, [], [], NOW)
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]
    assert events(engine)[-1][1]["agents"] == 0


def test_putting_a_version_in_force_supersedes_the_one_that_was(engine, org, owner):
    first = in_force(engine, org, owner)
    second = applying(engine, org, owner, rich(), LATER)
    assert state_of(engine, org, first) == "in_force"
    assert move(engine, deployments.put_in_force, org, second, [revision()], [], LATER)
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
    assert not move(engine, deployments.put_in_force, org, pending, [revision(name="ka-fffffffffffffffffff0")], [], LATER)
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


def rejected(engine, org, owner, document=None, now=NOW) -> int:
    version = applying(engine, org, owner, document, now)
    assert move(engine, deployments.reject, org, version, "kagent_refused", "Accepted is False", now)
    return version


def overview(engine, org):
    with engine.connect() as connection:
        return deployment_overview(connection, org)


def retry(engine, org, version, owner, now=LATER):
    with engine.begin() as connection:
        return deployments.retry(connection, org, version, owner, now)


def test_an_organization_with_no_statute_has_no_deployment(engine, org):
    assert overview(engine, org) == deployments.Overview(None, None)


def test_the_overview_of_an_unknown_organization_is_an_error(engine, org):
    with pytest.raises(StatuteError) as error:
        overview(engine, uuid4())
    assert error.value.code == ErrorCode.UNKNOWN_ORGANIZATION


def test_a_pending_version_is_the_latest_and_nothing_is_in_force(engine, org, owner):
    version = approve_next(engine, org, owner)
    found = overview(engine, org)
    assert (found.latest.version, found.latest.state, found.in_force) == (version, "pending", None)


def test_a_version_in_force_is_both_the_latest_and_the_one_in_force(engine, org, owner):
    in_force(engine, org, owner)
    found = overview(engine, org)
    assert found.latest is found.in_force
    assert found.latest.state == "in_force"


def test_a_newer_pending_version_leaves_the_one_in_force_as_it_was(engine, org, owner):
    first = in_force(engine, org, owner)
    second = approve_next(engine, org, owner, rich(), LATER)
    found = overview(engine, org)
    assert [(found.latest.version, found.latest.state), (found.in_force.version, found.in_force.state)] == [
        (second, "pending"),
        (first, "in_force"),
    ]


def test_a_rejected_latest_leaves_the_older_one_in_force(engine, org, owner):
    first = in_force(engine, org, owner)
    second = rejected(engine, org, owner, rich(), LATER)
    found = overview(engine, org)
    assert [(found.latest.version, found.latest.state), (found.in_force.version, found.in_force.state)] == [
        (second, "rejected"),
        (first, "in_force"),
    ]
    assert found.latest.error_code == "kagent_refused"


def test_the_overview_carries_the_time_of_the_next_attempt(engine, org, owner):
    version = applying(engine, org, owner)
    assert move(engine, deployments.postpone, org, version, NOW, LATER)
    assert overview(engine, org).latest.next_attempt_at == LATER


def test_the_recorded_revisions_come_sorted_by_agent_and_phase(engine, org, owner):
    version = applying(engine, org, owner)
    recorded = [
        revision("dev", "plan"),
        revision("boss", "plan", name="ka-fffffffffffffffffff0"),
        revision("dev", "build", name="ka-eeeeeeeeeeeeeeeeeee0"),
    ]
    assert move(engine, deployments.put_in_force, org, version, recorded, [], NOW)
    with engine.connect() as connection:
        found = recorded_revisions(connection, org, version)
    assert [(each.agent_id, each.phase_id) for each in found] == [("boss", "plan"), ("dev", "build"), ("dev", "plan")]
    assert found[0] == recorded[1]
    with engine.connect() as connection:
        assert recorded_revisions(connection, org, version + 1) == []


def test_retrying_a_rejected_version_starts_it_over(engine, org, owner):
    version = rejected(engine, org, owner)
    set_state(engine, org, version, "rejected", error_code="kagent_refused", next_attempt_at=LATER)
    found = retry(engine, org, version, owner)
    assert (found.state, found.attempts, found.error_code, found.error_message, found.next_attempt_at) == (
        "pending",
        0,
        None,
        None,
        None,
    )
    assert found.updated_at == LATER
    assert read(engine, org, version) == found
    with engine.connect() as connection:
        assert deployments.claimable(connection, LATER, 10) == [(org, version)]


def test_a_retry_says_so_in_the_ledger(engine, org, owner):
    version = rejected(engine, org, owner)
    retry(engine, org, version, owner)
    assert events(engine)[-1] == (
        "org.policy_retry_requested",
        {"organization_id": str(org), "requested_by": str(owner), "version": version},
    )


def test_a_retry_wakes_whoever_listens_once_it_is_committed(engine, org, owner):
    version = rejected(engine, org, owner)
    ear = listening(engine)
    try:
        with engine.begin() as connection:
            deployments.retry(connection, org, version, owner, LATER)
            assert heard(ear, 0.05) == []
        assert heard(ear, 2) == [deployments.NOTIFY_CHANNEL]
    finally:
        ear.invalidate()
        ear.close()


def retry_error(engine, org, version, owner) -> StatuteError:
    before = events(engine)
    with pytest.raises(StatuteError) as error:
        retry(engine, org, version, owner)
    assert events(engine) == before
    return error.value


def test_a_pending_version_is_not_retried(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert retry_error(engine, org, version, owner).code == ErrorCode.NOT_REJECTED
    assert state_of(engine, org, version) == "pending"


def test_a_version_in_force_or_being_applied_is_not_retried(engine, org, owner):
    first = in_force(engine, org, owner)
    second = applying(engine, org, owner, rich(), LATER)
    for version in (first, second):
        assert retry_error(engine, org, version, owner).code == ErrorCode.NOT_REJECTED
    assert (state_of(engine, org, first), state_of(engine, org, second)) == ("in_force", "applying")


def test_a_rejection_that_a_newer_approval_superseded_is_not_retried(engine, org, owner):
    old = rejected(engine, org, owner)
    new = approve_next(engine, org, owner, rich(), LATER)
    assert state_of(engine, org, old) == "superseded"
    assert retry_error(engine, org, old, owner).code == ErrorCode.NOT_REJECTED
    assert (read(engine, org, old).error_code, state_of(engine, org, new)) == ("kagent_refused", "pending")


def test_an_unknown_version_is_not_retried(engine, org, owner):
    version = approve_next(engine, org, owner)
    assert retry_error(engine, org, version + 1, owner).code == ErrorCode.UNKNOWN_VERSION


def blocked_on_a_lock(engine) -> bool:
    return bool(rows(engine, "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'"))


def test_two_retries_at_once_let_exactly_one_through(engine, org, owner):
    version = rejected(engine, org, owner)
    outcomes: list = []

    def second_retry():
        try:
            with engine.begin() as connection:
                connection.execute(text("SET LOCAL lock_timeout = '10s'"))
                outcomes.append(deployments.retry(connection, org, version, owner, LATER))
        except StatuteError as error:
            outcomes.append(error.code)

    with engine.connect() as first:
        with first.begin():
            outcomes.append(deployments.retry(first, org, version, owner, LATER))
            thread = threading.Thread(target=second_retry)
            thread.start()
            # The second retry reaches the row the first holds and waits for it; the bound ends the wait if it never does.
            for _ in range(200):
                if blocked_on_a_lock(engine):
                    break
                thread.join(0.05)
    thread.join(15)
    assert not thread.is_alive()
    assert [type(outcome).__name__ if not isinstance(outcome, ErrorCode) else outcome for outcome in outcomes] == [
        "Deployment",
        ErrorCode.NOT_REJECTED,
    ]
    assert policy_kinds_of_retries(engine) == 1


def policy_kinds_of_retries(engine) -> int:
    return len([kind for kind, _ in events(engine) if kind == "org.policy_retry_requested"])
