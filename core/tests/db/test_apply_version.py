import dataclasses
from datetime import timedelta

import pytest
from sqlalchemy import text
from support import NOW, agent, approve_next, events, minimal_with, policy_kinds, rows
from support_kagent import FakeKagent

from kompany.catalog import exposed_name
from kompany.config import KagentSettings
from kompany.kagent import AgentSpec, KagentError, KagentErrorCode, agent_name, render
from kompany.org import approved_version, deployment, deployments
from kompany.runs import Outcome, Result, apply_version, desired_agents, selector
from kompany.runs.apply import BACKOFF_BASE_SECONDS, MAX_ATTEMPTS, MAX_WATCH_SECONDS

pytestmark = pytest.mark.db

SETTINGS = KagentSettings(
    namespace="agents",
    harness="claude",
    mcp_server="core-mcp",
    api_url="https://k8s.example:6443",
    token_file="/token",
    ca_file="/ca.crt",
    ready_timeout=60,
)
FREE, APPROVAL = "github.get_issue", "github.create_pull_request"


class Clock:
    """The time the worker sees; it moves by `step` at every look, so a wait runs out without anyone waiting."""

    def __init__(self, step: int = 0) -> None:
        self.now = NOW
        self.step = timedelta(seconds=step)

    def __call__(self):
        now = self.now
        self.now += self.step
        return now


def statute(*agents) -> dict:
    return minimal_with(agents=list(agents), actions={FREE: {"class": "free"}, APPROVAL: {"class": "approval"}})


def developer(**tools) -> dict:
    return agent("dev", tools=tools or {"plan": [FREE, APPROVAL]})


def attempt(engine, kagent, org, version, clock=None, uniform=lambda low, high: high) -> Outcome:
    clock = clock or Clock()
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, clock.now)
    return apply_version(engine, kagent, SETTINGS, org, version, clock, uniform)


def deploy(engine, org, owner, document, kagent=None, clock=None, **options) -> tuple[int, Outcome]:
    version = approve_next(engine, org, owner, document)
    return version, attempt(engine, kagent or FakeKagent(), org, version, clock, **options)


def read(engine, org, version):
    with engine.connect() as connection:
        return deployment(connection, org, version)


def recorded(engine) -> list[tuple]:
    return rows(
        engine,
        "SELECT version, agent_id, phase_id, kagent_name, revision, tools FROM kompany.agent_revision "
        "ORDER BY version, agent_id, phase_id",
    )


def test_the_first_statute_comes_into_force_with_what_kagent_prepared(engine, org, owner):
    kagent = FakeKagent()
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    name = agent_name(str(org), "dev", "plan")
    assert outcome == Outcome(Result.IN_FORCE)
    assert (read(engine, org, version).state, read(engine, org, version).in_force_at) == ("in_force", NOW)
    assert recorded(engine) == [
        (version, "dev", "plan", name, kagent.revision(name), {"free": [exposed_name(FREE)], "approval": [exposed_name(APPROVAL)]})
    ]
    assert events(engine)[-1] == (
        "org.policy_in_force",
        {"agents": 1, "organization_id": str(org), "version": version},
    )
    assert set(kagent.objects) == {name}


def test_the_agents_are_written_as_the_statute_and_the_settings_say(engine, org, owner):
    kagent = FakeKagent()
    version, _ = deploy(engine, org, owner, statute(developer()), kagent)
    with engine.connect() as connection:
        (spec,) = desired_agents(org, approved_version(connection, org, version).document)
    (obj,) = kagent.objects.values()
    assert obj["spec"] == render(spec, "agents", "claude", "core-mcp")["spec"]
    assert (obj["metadata"]["namespace"], obj["metadata"]["labels"]) == ("agents", selector(org))


def test_a_second_version_supersedes_the_first_in_force(engine, org, owner):
    kagent = FakeKagent()
    first, _ = deploy(engine, org, owner, statute(developer()), kagent)
    second, outcome = deploy(engine, org, owner, statute(developer(plan=[FREE])), kagent)
    name = agent_name(str(org), "dev", "plan")
    assert outcome == Outcome(Result.IN_FORCE)
    assert (read(engine, org, first).state, read(engine, org, second).state) == ("superseded", "in_force")
    assert [(row[0], row[5]) for row in recorded(engine)] == [
        (first, {"free": [exposed_name(FREE)], "approval": [exposed_name(APPROVAL)]}),
        (second, {"free": [exposed_name(FREE)], "approval": []}),
    ]
    assert recorded(engine)[0][4] != recorded(engine)[1][4]
    assert kagent.objects[name]["metadata"]["generation"] == 2
    assert policy_kinds(engine).count("org.policy_in_force") == 2


def test_the_agents_of_an_agent_or_phase_that_is_gone_are_deleted_and_no_others(engine, org, owner):
    kagent = FakeKagent()
    deploy(engine, org, owner, statute(developer(), agent("ops", tools={"plan": [FREE]})), kagent)
    foreign = render(AgentSpec("ka-ffffffffffffffffffff", {"app.kubernetes.io/managed-by": "kompany"}, {}, "p", "m", (), ()), "agents", "claude", "core-mcp")
    unlabelled = render(AgentSpec("ka-eeeeeeeeeeeeeeeeeeee", {}, {}, "p", "m", (), ()), "agents", "claude", "core-mcp")
    kagent.apply(foreign)
    kagent.apply(unlabelled)
    _, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome.result == Result.IN_FORCE
    assert set(kagent.objects) == {agent_name(str(org), "dev", "plan"), "ka-ffffffffffffffffffff", "ka-eeeeeeeeeeeeeeeeeeee"}


def test_a_statute_with_no_agents_comes_into_force_and_clears_what_was_there(engine, org, owner):
    kagent = FakeKagent()
    deploy(engine, org, owner, statute(developer()), kagent)
    version, outcome = deploy(engine, org, owner, statute(), kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.objects == {}
    assert [row[0] for row in recorded(engine)] == [1]
    assert events(engine)[-1][1]["agents"] == 0


def test_an_attempt_repeated_after_one_that_got_halfway_changes_nothing_in_kagent(engine, org, owner):
    class Vanishing(FakeKagent):
        vanishing = True

        def agents(self, selector):
            self.unreachable = self.vanishing
            return super().agents(selector)

    kagent = Vanishing()
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome.result == Result.POSTPONED
    written = {name: obj["metadata"]["generation"] for name, obj in kagent.objects.items()}
    kagent.vanishing = kagent.unreachable = False
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW + timedelta(hours=1))
    assert apply_version(engine, kagent, SETTINGS, org, version, Clock()) == Outcome(Result.IN_FORCE)
    assert {name: obj["metadata"]["generation"] for name, obj in kagent.objects.items()} == written
    assert read(engine, org, version).attempts == 2


def test_agents_that_become_ready_only_after_some_watch_events_are_waited_for(engine, org, owner):
    kagent = FakeKagent()
    kagent.ready_after = 5
    _, outcome = deploy(engine, org, owner, statute(developer(), agent("ops")), kagent)
    assert outcome.result == Result.IN_FORCE


class Counting(FakeKagent):
    def __init__(self) -> None:
        super().__init__()
        self.listed = 0
        self.watched = 0

    def agents(self, selector):
        self.listed += 1
        return super().agents(selector)

    def watch(self, selector, resource_version, timeout_seconds):
        self.watched += 1
        return super().watch(selector, resource_version, timeout_seconds)


def test_a_version_kagent_forgot_makes_the_worker_list_again_and_carry_on(engine, org, owner):
    kagent = Counting()
    kagent.ready_after = 2
    kagent.expire_next_watch = True
    _, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.watched >= 2 and kagent.listed == kagent.watched + 1


def test_the_watch_runs_for_the_time_that_is_left(engine, org, owner):
    asked = []

    class Asking(FakeKagent):
        def watch(self, selector, resource_version, timeout_seconds):
            asked.append(timeout_seconds)
            return super().watch(selector, resource_version, timeout_seconds)

    kagent = Asking()
    kagent.ready_after = 3
    deploy(engine, org, owner, statute(developer(), agent("ops")), kagent, Clock(step=10))
    assert asked and all(1 <= seconds <= SETTINGS.ready_timeout for seconds in asked)
    assert asked == sorted(asked, reverse=True) and asked[0] < SETTINGS.ready_timeout


def test_a_watch_is_never_longer_than_half_a_minute_however_long_kagent_is_given(engine, org, owner):
    asked = []

    class Asking(FakeKagent):
        def watch(self, selector, resource_version, timeout_seconds):
            asked.append(timeout_seconds)
            return super().watch(selector, resource_version, timeout_seconds)

    kagent = Asking()
    kagent.ready_after = 3
    version = approve_next(engine, org, owner, statute(developer()))
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
    patient = dataclasses.replace(SETTINGS, ready_timeout=3600)
    assert apply_version(engine, kagent, patient, org, version, Clock()).result == Result.IN_FORCE
    assert asked and max(asked) == MAX_WATCH_SECONDS


def test_a_stop_request_ends_the_wait_and_leaves_the_deployment_applying(engine, org, owner):
    kagent = FakeKagent()
    kagent.mode = "not_observed"
    version = approve_next(engine, org, owner, statute(developer()))
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
    # The clock moves, so without the stop the deadline would end the wait instead of hanging the test.
    outcome = apply_version(engine, kagent, SETTINGS, org, version, Clock(step=25), stopping=lambda: True)
    assert outcome == Outcome(Result.INTERRUPTED)
    assert read(engine, org, version).state == "applying"


@pytest.mark.parametrize("condition", ["Accepted", "ResolvedRefs", "Compatible", "EgressPoliciesApplied"])
def test_a_condition_that_is_false_is_a_definitive_refusal(engine, org, owner, condition):
    kagent = FakeKagent()
    kagent.mode, kagent.refused_condition = "refused", condition
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "kagent_refused")
    found = read(engine, org, version)
    assert (found.state, found.error_code) == ("rejected", "kagent_refused")
    assert condition in found.error_message
    assert "ToolsNotFound" in found.error_message and "the server has no such tool" in found.error_message
    assert events(engine)[-1] == (
        "org.policy_rejected",
        {"code": "kagent_refused", "organization_id": str(org), "version": version},
    )
    assert recorded(engine) == []


def test_a_refusal_is_read_as_soon_as_it_is_seen_and_not_after_the_deadline(engine, org, owner):
    kagent = Counting()
    kagent.mode = "refused"
    deploy(engine, org, owner, statute(developer()), kagent, Clock(step=1))
    assert (kagent.listed, kagent.watched) == (2, 0)


def test_a_condition_that_is_false_for_an_older_generation_is_not_read(engine, org, owner):
    class Behind(FakeKagent):
        def _state(self, obj):
            state = super()._state(obj)
            return type(state)(
                state.name,
                state.generation,
                state.generation - 1,
                state.desired_revision,
                None,
                (("Accepted", "False", "Old", "spec before"),),
                ("old warning",),
            )

    version, outcome = deploy(engine, org, owner, statute(developer()), Behind(), Clock(step=20))
    assert outcome == Outcome(Result.REJECTED, "kagent_not_ready")
    assert "spec before" not in read(engine, org, version).error_message


def test_a_warning_means_the_tools_are_not_limited_and_the_version_is_never_in_force(engine, org, owner):
    kagent = FakeKagent()
    kagent.mode = "warning"
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "kagent_warning")
    found = read(engine, org, version)
    assert (found.state, found.error_code) == ("rejected", "kagent_warning")
    assert "the harness cannot limit the tools" in found.error_message
    assert recorded(engine) == []
    assert "org.policy_in_force" not in policy_kinds(engine)


def test_a_version_whose_agents_are_not_ready_by_the_deadline_is_rejected_with_what_kagent_says(engine, org, owner):
    kagent = FakeKagent()
    kagent.ready_after = 10**9
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "kagent_not_ready")
    found = read(engine, org, version)
    assert found.error_code == "kagent_not_ready"
    assert "Progressing" in found.error_message and "preparing the revision" in found.error_message


def test_an_agent_that_reports_nothing_is_not_ready_either(engine, org, owner):
    kagent = FakeKagent()
    kagent.mode = "not_observed"
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "kagent_not_ready")
    assert "no Ready condition" in read(engine, org, version).error_message


def test_a_message_longer_than_the_column_is_cut_not_refused(engine, org, owner):
    class Wordy(FakeKagent):
        def _state(self, obj):
            state = super()._state(obj)
            return type(state)(
                state.name, state.generation, state.generation, state.desired_revision, None,
                (("Accepted", "False", "Long", "x" * 5000),), (),
            )

    version, outcome = deploy(engine, org, owner, statute(developer()), Wordy())
    assert outcome.code == "kagent_refused"
    assert len(read(engine, org, version).error_message) == 1000


def test_a_request_kagent_refuses_rejects_the_version_with_its_message(engine, org, owner):
    class Refusing(FakeKagent):
        def apply(self, obj):
            raise KagentError(KagentErrorCode.REFUSED, "kagent answered 422 Invalid spec.tools is wrong", 422)

    version, outcome = deploy(engine, org, owner, statute(developer()), Refusing())
    assert outcome == Outcome(Result.REJECTED, "kagent_refused")
    assert read(engine, org, version).error_message == "kagent answered 422 Invalid spec.tools is wrong"


def next_attempt(engine, org, version):
    return rows(
        engine,
        f"SELECT next_attempt_at FROM kompany.policy_deployment WHERE organization_id = '{org}' AND version = {version}",
    )[0][0]


def test_an_unreachable_kagent_postpones_the_attempt_by_a_wait_within_the_backoff(engine, org, owner):
    kagent = FakeKagent()
    kagent.unreachable = True
    version = approve_next(engine, org, owner, statute(developer()))
    seen = []

    def uniform(low, high):
        seen.append((low, high))
        return high / 2

    outcome = attempt(engine, kagent, org, version, uniform=uniform)
    assert outcome == Outcome(Result.POSTPONED, "kagent_unreachable")
    assert seen == [(0, BACKOFF_BASE_SECONDS)]
    found = read(engine, org, version)
    assert (found.state, found.attempts, found.error_code) == ("pending", 1, None)
    assert next_attempt(engine, org, version) == NOW + timedelta(seconds=BACKOFF_BASE_SECONDS / 2)
    assert policy_kinds(engine) == ["org.policy_approved"]


def test_the_wait_between_attempts_is_random_inside_its_bounds(engine, org, owner):
    kagent = FakeKagent()
    kagent.unreachable = True
    version = approve_next(engine, org, owner, statute(developer()))
    attempt(engine, kagent, org, version)
    assert next_attempt(engine, org, version) == NOW + timedelta(seconds=BACKOFF_BASE_SECONDS)
    with engine.begin() as connection:
        deployments.start(connection, org, version, NOW + timedelta(seconds=BACKOFF_BASE_SECONDS))
    apply_version(engine, kagent, SETTINGS, org, version, Clock())
    waited = (next_attempt(engine, org, version) - NOW).total_seconds()
    assert 0 <= waited <= 2 * BACKOFF_BASE_SECONDS


def test_an_unreachable_kagent_after_the_agents_were_written_postpones_too(engine, org, owner):
    class Vanishing(FakeKagent):
        def agents(self, selector):
            self.unreachable = True
            return super().agents(selector)

    version, outcome = deploy(engine, org, owner, statute(developer()), Vanishing())
    assert outcome.result == Result.POSTPONED
    assert read(engine, org, version).state == "pending"


def set_attempts(engine, org, version, attempts):
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE kompany.policy_deployment SET attempts = :attempts WHERE version = :version"),
            {"attempts": attempts, "version": version},
        )


def test_the_last_attempt_that_may_fail_is_postponed_and_the_next_rejects(engine, org, owner):
    kagent = FakeKagent()
    kagent.unreachable = True
    version = approve_next(engine, org, owner, statute(developer()))
    set_attempts(engine, org, version, MAX_ATTEMPTS - 2)
    assert attempt(engine, kagent, org, version).result == Result.POSTPONED
    assert read(engine, org, version).attempts == MAX_ATTEMPTS - 1
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW + timedelta(hours=1))
    assert read(engine, org, version).attempts == MAX_ATTEMPTS
    outcome = apply_version(engine, kagent, SETTINGS, org, version, Clock())
    assert outcome == Outcome(Result.REJECTED, "kagent_unreachable")
    found = read(engine, org, version)
    assert (found.state, found.error_code) == ("rejected", "kagent_unreachable")
    assert f"after {MAX_ATTEMPTS} attempts" in found.error_message
    assert events(engine)[-1][0] == "org.policy_rejected"


def test_a_version_replaced_before_the_first_look_is_left_alone(engine, org, owner):
    kagent = FakeKagent()
    old = approve_next(engine, org, owner, statute(developer()))
    with engine.begin() as connection:
        assert deployments.start(connection, org, old, NOW)
    approve_next(engine, org, owner, statute(developer(plan=[FREE])))
    assert apply_version(engine, kagent, SETTINGS, org, old, Clock()) == Outcome(Result.SUPERSEDED)
    assert kagent.objects == {}


def test_a_version_replaced_while_it_waits_puts_nothing_in_force_and_leaves_the_new_one_pending(engine, org, owner):
    class Replaced(FakeKagent):
        replaced = False
        watches = 0

        def watch(self, selector, resource_version, timeout_seconds):
            self.watches += 1
            if not self.replaced:
                self.replaced = True
                approve_next(engine, org, owner, statute(developer(plan=[FREE])))
            return super().watch(selector, resource_version, timeout_seconds)

    kagent = Replaced()
    kagent.ready_after = 10**9
    old, outcome = deploy(engine, org, owner, statute(developer()), kagent, Clock(step=1))
    assert outcome == Outcome(Result.SUPERSEDED)
    assert kagent.watches == 1
    assert (read(engine, org, old).state, read(engine, org, old + 1).state) == ("superseded", "pending")
    assert recorded(engine) == []
    assert policy_kinds(engine) == ["org.policy_approved", "org.policy_approved"]


def test_a_version_replaced_once_its_agents_are_ready_is_not_put_in_force(engine, org, owner):
    class ReplacedWhenReady(FakeKagent):
        lists = 0

        def agents(self, selector):
            listing = super().agents(selector)
            self.lists += 1
            if self.lists == 2:
                approve_next(engine, org, owner, statute(developer(plan=[FREE])))
            return listing

    old, outcome = deploy(engine, org, owner, statute(developer()), ReplacedWhenReady())
    assert outcome == Outcome(Result.SUPERSEDED)
    assert (read(engine, org, old).state, read(engine, org, old + 1).state) == ("superseded", "pending")
    assert recorded(engine) == []
    assert "org.policy_in_force" not in policy_kinds(engine)


def test_a_version_replaced_while_it_is_refused_is_not_recorded_as_rejected(engine, org, owner):
    class ReplacedWhenRefused(FakeKagent):
        lists = 0

        def agents(self, selector):
            listing = super().agents(selector)
            self.lists += 1
            if self.lists == 2:
                approve_next(engine, org, owner, statute(developer(plan=[FREE])))
            return listing

    kagent = ReplacedWhenRefused()
    kagent.mode = "refused"
    old, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome == Outcome(Result.SUPERSEDED)
    assert read(engine, org, old).error_code is None
    assert "org.policy_rejected" not in policy_kinds(engine)
