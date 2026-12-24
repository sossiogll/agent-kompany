import logging
import threading
import time
from datetime import timedelta

import pytest
from support import NOW, approve_next, minimal_with, rows
from support_kagent import AGENT, SETTINGS, FakeKagent, closed
from support_sandboxes import FakeSandboxes

from kompany.org import create_organization, deployments
from kompany.runs import run
from kompany.runs.worker import claim_organization, release_organization

pytestmark = pytest.mark.db

FAST_SWEEP = 0.05
STOP_CHECK = 0.02


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self):
        return self.now


class Running:
    """A worker on its own thread, stopped and checked when the block ends."""

    def __init__(self, engine, kagent, clock=None, sweep_interval=FAST_SWEEP) -> None:
        self.stop = threading.Event()
        self.errors: list[BaseException] = []
        self.thread = threading.Thread(target=self._run, args=(engine, kagent, clock or Clock(), sweep_interval))

    def _run(self, engine, kagent, clock, sweep_interval) -> None:
        try:
            run(engine, kagent, FakeSandboxes(), SETTINGS, closed, self.stop, clock, sweep_interval, STOP_CHECK)
        except BaseException as error:
            self.errors.append(error)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc_info) -> None:
        self.stop.set()
        self.thread.join(5)
        assert not self.thread.is_alive()
        assert self.errors == []


def wait_for(condition, seconds=5.0) -> None:
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "the condition did not come true"
        time.sleep(0.005)


def states(engine) -> dict:
    return {
        org: state
        for org, state in rows(engine, "SELECT organization_id, state FROM kompany.policy_deployment")
    }


def listeners(engine) -> int:
    return rows(engine, "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'LISTEN %'")[0][0]


def organizations(engine, owner, count, first_at=NOW, document=None) -> list:
    """`count` organizations, each with a version approved, the first of them the oldest."""
    found = []
    for number in range(count):
        with engine.begin() as connection:
            found.append(create_organization(connection, f"Org {number}", NOW))
        approve_next(engine, found[-1], owner, document or minimal_with(), first_at + timedelta(seconds=number))
    return found


@pytest.fixture
def sessions(engine):
    """Connections of their own, closed for good at the end like a process that dies."""
    opened = []

    def connect():
        connection = engine.connect()
        opened.append(connection)
        return connection

    yield connect
    for connection in opened:
        connection.invalidate()
        connection.close()


def test_a_second_connection_cannot_take_an_organization_that_is_taken(org, sessions):
    first, second = sessions(), sessions()
    assert claim_organization(first, org)
    assert not claim_organization(second, org)


def test_another_organization_can_be_taken_meanwhile(engine, org, sessions):
    first, second = sessions(), sessions()
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    assert claim_organization(first, org)
    assert claim_organization(second, other)


def test_an_organization_that_was_released_can_be_taken_again(org, sessions):
    first, second = sessions(), sessions()
    assert claim_organization(first, org)
    release_organization(first, org)
    assert claim_organization(second, org)


def test_the_lock_of_a_connection_that_closes_is_released_with_it(org, sessions):
    first, second = sessions(), sessions()
    assert claim_organization(first, org)
    first.invalidate()
    assert claim_organization(second, org)


def test_an_organization_another_worker_holds_is_skipped_and_the_others_are_not(engine, catalog, owner, sessions):
    busy, free = organizations(engine, owner, 2)
    assert claim_organization(sessions(), busy)
    with Running(engine, FakeKagent()):
        wait_for(lambda: states(engine)[free] == "in_force")
    assert states(engine)[busy] == "pending"


def test_what_a_dead_worker_left_applying_is_taken_up_once_its_lock_is_gone(engine, catalog, owner, sessions):
    dead, free = organizations(engine, owner, 2)
    dying = sessions()
    assert claim_organization(dying, dead)
    with engine.begin() as connection:
        assert deployments.start(connection, dead, 1, NOW)
    with Running(engine, FakeKagent()):
        wait_for(lambda: states(engine)[free] == "in_force")
        assert states(engine)[dead] == "applying"
        dying.invalidate()
        wait_for(lambda: states(engine)[dead] == "in_force")
    assert rows(engine, f"SELECT attempts FROM kompany.policy_deployment WHERE organization_id = '{dead}'") == [(2,)]


def test_a_notification_wakes_the_worker_long_before_the_sweep(engine, org, owner):
    with Running(engine, FakeKagent(), sweep_interval=60):
        wait_for(lambda: listeners(engine) == 1)
        started = time.monotonic()
        approve_next(engine, org, owner)
        wait_for(lambda: states(engine)[org] == "in_force")
        assert time.monotonic() - started < 5


def test_what_is_pending_when_the_worker_starts_is_applied_without_waiting_for_the_sweep(engine, catalog, owner):
    found = organizations(engine, owner, 3)
    with Running(engine, FakeKagent(), sweep_interval=60):
        wait_for(lambda: all(states(engine)[org] == "in_force" for org in found))


def test_the_loop_works_through_every_pending_deployment(engine, catalog, owner):
    organizations(engine, owner, 5)
    kagent = FakeKagent()
    with Running(engine, kagent, sweep_interval=60):
        wait_for(lambda: set(states(engine).values()) == {"in_force"})
    assert len(kagent.names(AGENT)) == 5
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(5,)]


def test_a_postponed_attempt_is_made_again_when_its_time_comes(engine, org, owner):
    kagent = FakeKagent()
    kagent.unreachable = True
    clock = Clock()
    approve_next(engine, org, owner)
    with Running(engine, kagent, clock):
        wait_for(lambda: rows(engine, "SELECT attempts FROM kompany.policy_deployment") == [(1,)])
        wait_for(lambda: states(engine)[org] == "pending")
        time.sleep(0.1)
        assert rows(engine, "SELECT attempts FROM kompany.policy_deployment") == [(1,)]
        kagent.unreachable = False
        clock.now = NOW + timedelta(seconds=10)
        wait_for(lambda: states(engine)[org] == "in_force")
    assert rows(engine, "SELECT attempts FROM kompany.policy_deployment") == [(2,)]


def test_a_stop_request_ends_the_worker_between_two_sweeps_and_frees_what_it_held(engine, org, owner, sessions):
    approve_next(engine, org, owner)
    with Running(engine, FakeKagent(), sweep_interval=60) as worker:
        wait_for(lambda: states(engine)[org] == "in_force")
        wait_for(lambda: listeners(engine) == 1)
        started = time.monotonic()
        worker.stop.set()
        worker.thread.join(5)
        assert not worker.thread.is_alive() and time.monotonic() - started < 2
    assert listeners(engine) == 0
    assert claim_organization(sessions(), org)


@pytest.mark.parametrize(
    ("document", "left"),
    [(minimal_with(extensions={}, actions={}), "in_force"), (minimal_with(), "applying")],
    ids=["nothing to check", "an extension still to check"],
)
def test_a_stop_request_during_an_attempt_ends_it_before_a_check_and_starts_no_other(engine, catalog, owner, document, left):
    first, second = organizations(engine, owner, 2, document=document)
    writing, asked = threading.Event(), threading.Event()

    class Interrupted(FakeKagent):
        def apply(self, obj):
            # The attempt goes on only once the stop was asked, or it could end before.
            writing.set()
            assert asked.wait(5)
            return super().apply(obj)

    with Running(engine, Interrupted(), sweep_interval=60) as worker:
        assert writing.wait(5)
        worker.stop.set()
        asked.set()
        worker.thread.join(5)
        assert not worker.thread.is_alive()
    assert (states(engine)[first], states(engine)[second]) == (left, "pending")


def test_each_outcome_is_logged_with_the_deployment_and_nothing_else(engine, org, owner, caplog):
    caplog.set_level(logging.INFO, logger="kompany.runs.worker")
    approve_next(engine, org, owner)
    with Running(engine, FakeKagent()):
        wait_for(lambda: states(engine)[org] == "in_force")
        wait_for(lambda: caplog.records)
    assert [record.getMessage() for record in caplog.records] == [
        f"deployment organization={org} version=1 outcome=in_force code=None"
    ]
