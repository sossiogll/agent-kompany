from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from support import NOW, approve_next, events, minimal_with, rich, rows

from kompany.org import (
    Approval,
    ErrorCode,
    StatuteError,
    approved_version,
    deployment,
    deployments,
    read_statute,
    reapply_statute,
    save_statute,
)

pytestmark = pytest.mark.db

THREADS = 6


def reapply(engine, org, owner, base_version, reason="after the update of kagent"):
    with engine.begin() as connection:
        return reapply_statute(connection, org, base_version, owner, reason, NOW)


def put_in_force(engine, org, version):
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
        assert deployments.put_in_force(connection, org, version, [], [], NOW)


def state(engine, org, version) -> str:
    with engine.connect() as connection:
        return deployment(connection, org, version).state


def test_a_version_in_force_is_saved_again_as_the_next_one_with_the_same_document_and_the_reason_given(engine, org, owner):
    version = approve_next(engine, org, owner, rich())
    put_in_force(engine, org, version)
    before = rows(engine, "SELECT count(*) FROM kompany.event")
    approval = reapply(engine, org, owner, version)
    assert isinstance(approval, Approval)
    assert (approval.version, approval.reason, approval.approved_by) == (2, "after the update of kagent", owner)
    with engine.connect() as connection:
        assert approved_version(connection, org, 2).document == approved_version(connection, org, 1).document
        assert read_statute(connection, org) == approved_version(connection, org, 1).document
    assert (state(engine, org, 1), state(engine, org, 2)) == ("in_force", "pending")
    assert rows(engine, "SELECT count(*) FROM kompany.event") > before
    assert events(engine)[-1][0] == "org.policy_approved" and events(engine)[-1][1]["version"] == 2


@pytest.mark.parametrize("moves", ["pending", "applying", "rejected"])
def test_a_version_that_is_not_in_force_is_not_applied_again(engine, org, owner, moves):
    version = approve_next(engine, org, owner, minimal_with())
    with engine.begin() as connection:
        if moves != "pending":
            assert deployments.start(connection, org, version, NOW)
        if moves == "rejected":
            assert deployments.reject(connection, org, version, "kagent_refused", "Accepted is False", NOW)
    before = events(engine)
    with pytest.raises(StatuteError) as error:
        reapply(engine, org, owner, version)
    assert error.value.code == ErrorCode.NOT_IN_FORCE == "not_in_force"
    assert moves in str(error.value)
    assert events(engine) == before
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(1,)]


def test_a_version_that_is_not_the_latest_is_stale(engine, org, owner):
    first = approve_next(engine, org, owner, minimal_with())
    put_in_force(engine, org, first)
    second = approve_next(engine, org, owner, rich())
    put_in_force(engine, org, second)
    with pytest.raises(StatuteError) as error:
        reapply(engine, org, owner, first)
    assert error.value.code == ErrorCode.STALE_PROPOSAL
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(2,)]


def test_an_organization_without_a_statute_has_nothing_to_apply_again(engine, org, owner):
    with pytest.raises(StatuteError) as error:
        reapply(engine, org, owner, 1)
    assert error.value.code == ErrorCode.NO_STATUTE


def test_the_latest_version_in_force_is_the_one_that_counts_when_an_older_one_is_still_in_force(engine, org, owner):
    first = approve_next(engine, org, owner, minimal_with())
    put_in_force(engine, org, first)
    approve_next(engine, org, owner, rich())
    with pytest.raises(StatuteError) as error:
        reapply(engine, org, owner, first)
    assert error.value.code == ErrorCode.STALE_PROPOSAL
    with pytest.raises(StatuteError) as error:
        reapply(engine, org, owner, 2)
    assert error.value.code == ErrorCode.NOT_IN_FORCE


def test_a_reapplication_is_a_save_and_the_only_way_is_the_one_of_a_save(engine, org, owner):
    version = approve_next(engine, org, owner, rich())
    put_in_force(engine, org, version)
    with engine.begin() as connection:
        saved = save_statute(connection, org, read_statute(connection, org), 1, owner, "r", NOW)
    assert saved.version == 2


def test_concurrent_reapplications_have_exactly_one_winner(engine, org, owner):
    version = approve_next(engine, org, owner, rich())
    put_in_force(engine, org, version)
    start = Barrier(THREADS)

    def worker(n: int):
        with engine.connect() as connection:
            start.wait()
            try:
                with connection.begin():
                    return reapply_statute(connection, org, version, owner, f"reapply {n}", NOW)
            except StatuteError as error:
                return error

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        results = [future.result() for future in [pool.submit(worker, n) for n in range(THREADS)]]
    assert sum(isinstance(result, Approval) for result in results) == 1
    assert {result.code for result in results if isinstance(result, StatuteError)} == {ErrorCode.STALE_PROPOSAL}
    assert rows(engine, "SELECT version FROM kompany.policy_approval ORDER BY version") == [(1,), (2,)]
