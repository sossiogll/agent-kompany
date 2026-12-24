import dataclasses
import logging
from datetime import timedelta

import pytest
from sqlalchemy import text
from support import NOW, agent, approve_next, events, minimal_with, policy_kinds, rows
from support_manifest import register
from support_manifest import tool as declared
from support_kagent import AGENT, POLICY, SETTINGS, TEMPLATE, FakeKagent, closed
from support_sandboxes import FakeSandboxes, answer

from kompany.catalog import exposed_name
from kompany.kagent import AgentSpec, KagentError, KagentErrorCode, ServiceState, object_name, render, selector
from kompany.org import approved_version, create_organization, deployment, deployments
from kompany.runs import Outcome, Result, apply_version, desired_agents
from kompany.runs.apply import BACKOFF_BASE_SECONDS, MAX_ATTEMPTS, MAX_WATCH_SECONDS

pytestmark = pytest.mark.db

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


def attempt(engine, kagent, org, version, clock=None, uniform=lambda low, high: high, sandboxes=None) -> Outcome:
    clock = clock or Clock()
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, clock.now)
    return apply_version(engine, kagent, sandboxes or FakeSandboxes(), SETTINGS, closed, org, version, clock, uniform)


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
    name = object_name(str(org), "dev", "plan")
    assert outcome == Outcome(Result.IN_FORCE)
    assert (read(engine, org, version).state, read(engine, org, version).in_force_at) == ("in_force", NOW)
    assert recorded(engine) == [
        (version, "dev", "plan", name, kagent.revision(name), {"free": [exposed_name(FREE)], "approval": [exposed_name(APPROVAL)]})
    ]
    assert events(engine)[-1] == (
        "org.policy_in_force",
        {"agents": 1, "organization_id": str(org), "version": version},
    )
    assert kagent.names(AGENT) == {name}


def test_the_agents_are_written_as_the_statute_and_the_settings_say(engine, org, owner):
    kagent = FakeKagent()
    version, _ = deploy(engine, org, owner, statute(developer()), kagent)
    with engine.connect() as connection:
        (spec,) = desired_agents(org, approved_version(connection, org, version).document)
    obj = kagent.objects[AGENT, spec.name]
    assert obj["spec"] == render(spec, "agents", "claude", "core-mcp")["spec"]
    assert (obj["metadata"]["namespace"], obj["metadata"]["labels"]) == ("agents", selector(org))


def test_a_second_version_supersedes_the_first_in_force(engine, org, owner):
    kagent = FakeKagent()
    first, _ = deploy(engine, org, owner, statute(developer()), kagent)
    second, outcome = deploy(engine, org, owner, statute(developer(plan=[FREE])), kagent)
    name = object_name(str(org), "dev", "plan")
    assert outcome == Outcome(Result.IN_FORCE)
    assert (read(engine, org, first).state, read(engine, org, second).state) == ("superseded", "in_force")
    assert [(row[0], row[5]) for row in recorded(engine)] == [
        (first, {"free": [exposed_name(FREE)], "approval": [exposed_name(APPROVAL)]}),
        (second, {"free": [exposed_name(FREE)], "approval": []}),
    ]
    assert recorded(engine)[0][4] != recorded(engine)[1][4]
    assert kagent.objects[AGENT, name]["metadata"]["generation"] == 2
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
    assert kagent.names(AGENT) == {object_name(str(org), "dev", "plan"), "ka-ffffffffffffffffffff", "ka-eeeeeeeeeeeeeeeeeeee"}


def test_a_statute_with_no_agents_comes_into_force_and_clears_what_was_there(engine, org, owner):
    kagent = FakeKagent()
    deploy(engine, org, owner, statute(developer()), kagent)
    version, outcome = deploy(engine, org, owner, statute(), kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.names(AGENT) == set()
    assert [row[0] for row in recorded(engine)] == [1]
    assert events(engine)[-1][1]["agents"] == 0


def test_an_attempt_repeated_after_one_that_got_halfway_changes_nothing_in_kagent(engine, org, owner):
    class Vanishing(FakeKagent):
        vanishing = True

        def listing(self, kind, selector):
            self.unreachable = self.vanishing
            return super().listing(kind, selector)

    kagent = Vanishing()
    version, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome.result == Result.POSTPONED
    written = {key: obj["metadata"]["generation"] for key, obj in kagent.objects.items()}
    kagent.vanishing = kagent.unreachable = False
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW + timedelta(hours=1))
    outcome = apply_version(engine, kagent, FakeSandboxes(), SETTINGS, closed, org, version, Clock())
    assert outcome == Outcome(Result.IN_FORCE)
    assert {key: obj["metadata"]["generation"] for key, obj in kagent.objects.items()} == written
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

    def listing(self, kind, selector):
        self.listed += kind == AGENT
        return super().listing(kind, selector)

    def watch(self, kind, selector, resource_version, timeout_seconds):
        self.watched += kind == AGENT
        return super().watch(kind, selector, resource_version, timeout_seconds)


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
        def watch(self, kind, selector, resource_version, timeout_seconds):
            asked.append(timeout_seconds)
            return super().watch(kind, selector, resource_version, timeout_seconds)

    kagent = Asking()
    kagent.ready_after = 3
    deploy(engine, org, owner, statute(developer(), agent("ops")), kagent, Clock(step=10))
    assert asked and all(1 <= seconds <= SETTINGS.ready_timeout for seconds in asked)
    assert asked == sorted(asked, reverse=True) and asked[0] < SETTINGS.ready_timeout


def test_a_watch_is_never_longer_than_half_a_minute_however_long_kagent_is_given(engine, org, owner):
    asked = []

    class Asking(FakeKagent):
        def watch(self, kind, selector, resource_version, timeout_seconds):
            asked.append(timeout_seconds)
            return super().watch(kind, selector, resource_version, timeout_seconds)

    kagent = Asking()
    kagent.ready_after = 3
    version = approve_next(engine, org, owner, statute(developer()))
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
    patient = dataclasses.replace(SETTINGS, ready_timeout=3600)
    assert apply_version(engine, kagent, FakeSandboxes(), patient, closed, org, version, Clock()).result == Result.IN_FORCE
    assert asked and max(asked) == MAX_WATCH_SECONDS


def test_a_stop_request_ends_the_wait_and_leaves_the_deployment_applying(engine, org, owner):
    kagent = FakeKagent()
    kagent.mode = "not_observed"
    version = approve_next(engine, org, owner, statute(developer()))
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
    # The clock moves, so without the stop the deadline would end the wait instead of hanging the test.
    outcome = apply_version(
        engine, kagent, FakeSandboxes(), SETTINGS, closed, org, version, Clock(step=25), stopping=lambda: True
    )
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
        def _state(self, kind, obj):
            state = super()._state(kind, obj)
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
        def _state(self, kind, obj):
            state = super()._state(kind, obj)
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
    apply_version(engine, kagent, FakeSandboxes(), SETTINGS, closed, org, version, Clock())
    waited = (next_attempt(engine, org, version) - NOW).total_seconds()
    assert 0 <= waited <= 2 * BACKOFF_BASE_SECONDS


def test_an_unreachable_kagent_after_the_agents_were_written_postpones_too(engine, org, owner):
    class Vanishing(FakeKagent):
        def listing(self, kind, selector):
            self.unreachable = True
            return super().listing(kind, selector)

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
    outcome = apply_version(engine, kagent, FakeSandboxes(), SETTINGS, closed, org, version, Clock())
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
    assert apply_version(engine, kagent, FakeSandboxes(), SETTINGS, closed, org, old, Clock()) == Outcome(Result.SUPERSEDED)
    assert kagent.objects == {}


def test_a_version_replaced_while_it_waits_puts_nothing_in_force_and_leaves_the_new_one_pending(engine, org, owner):
    class Replaced(FakeKagent):
        replaced = False
        watches = 0

        def watch(self, kind, selector, resource_version, timeout_seconds):
            self.watches += 1
            if not self.replaced:
                self.replaced = True
                approve_next(engine, org, owner, statute(developer(plan=[FREE])))
            return super().watch(kind, selector, resource_version, timeout_seconds)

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

        def listing(self, kind, selector):
            listing = super().listing(kind, selector)
            self.lists += kind == AGENT
            if kind == AGENT and self.lists == 2:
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

        def listing(self, kind, selector):
            listing = super().listing(kind, selector)
            self.lists += kind == AGENT
            if kind == AGENT and self.lists == 2:
                approve_next(engine, org, owner, statute(developer(plan=[FREE])))
            return listing

    kagent = ReplacedWhenRefused()
    kagent.mode = "refused"
    old, outcome = deploy(engine, org, owner, statute(developer()), kagent)
    assert outcome == Outcome(Result.SUPERSEDED)
    assert read(engine, org, old).error_code is None
    assert "org.policy_rejected" not in policy_kinds(engine)


# The extensions: what is written for them, what is refused before anything is, and what is kept or removed when the
# version of an extension changes.

RADARR = "http://radarr.arr.svc.cluster.local:7878"
PLAIN = ServiceState("ClusterIP", True)


def pinned(**extensions) -> dict:
    """The statute of `developer()` that also pins `extensions`, besides the github of the catalog."""
    return statute(developer()) | {"extensions": {"github": "1.2.0", **extensions}}


def register_radarr(engine, version="1.0.0"):
    with engine.begin() as connection:
        register(connection, "arr", version, [declared("read")], egress=[{"origin": RADARR, "credential": None}])


def register_github(engine, version):
    with engine.begin() as connection:
        register(connection, "github", version, [declared("get_issue"), declared("create_pull_request")])


def strict(*, internal=frozenset({RADARR})):
    extensions = dataclasses.replace(SETTINGS.extensions, internal_origins=internal)
    return dataclasses.replace(SETTINGS, extensions=extensions)


def template_name(org, extension="github", version="1.2.0"):
    return object_name(str(org), extension, version)


def refusing(error):
    def check():
        raise error

    return check


def run_attempt(engine, kagent, org, version, settings=SETTINGS, require_closed=closed, clock=None):
    clock = clock or Clock()
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, clock.now)
    return apply_version(engine, kagent, FakeSandboxes(), settings, require_closed, org, version, clock)


def test_an_extension_of_the_statute_gets_a_policy_and_a_template_written_before_the_agents(engine, org, owner):
    kagent = FakeKagent()
    version, outcome = deploy(engine, org, owner, pinned(), kagent)
    name = template_name(org)
    assert outcome == Outcome(Result.IN_FORCE)
    assert [(verb, kind) for verb, kind, _ in kagent.calls][:3] == [("apply", POLICY), ("apply", TEMPLATE), ("apply", AGENT)]
    policy, template = kagent.objects[POLICY, name], kagent.objects[TEMPLATE, name]
    assert policy["spec"]["destinations"] == [
        {
            "origin": "https://api.example.com",
            "authentication": {
                "header": "Authorization",
                "secretKeyRef": {"name": object_name(str(org), "github"), "key": "token"},
            },
        }
    ]
    assert template["spec"]["egressPolicyRefs"] == [{"name": name}]
    assert template["spec"]["substrate"] == {
        "workerPoolRef": {"name": "pool"},
        "snapshotPolicy": {"location": "s3://snapshots/kompany"},
    }
    assert template["metadata"]["namespace"] == "agents"
    assert template["metadata"]["annotations"] == {"kompany/extension": "github", "kompany/version": "1.2.0"}
    assert template["metadata"]["labels"] == selector(org)


def test_kagent_open_rejects_the_version_before_anything_is_written(engine, org, owner):
    kagent = FakeKagent()
    check = refusing(KagentError(KagentErrorCode.OPEN, "kagent answered to a call without a credential"))
    version = approve_next(engine, org, owner, pinned())
    outcome = run_attempt(engine, kagent, org, version, require_closed=check)
    assert outcome == Outcome(Result.REJECTED, "kagent_open")
    assert (read(engine, org, version).state, read(engine, org, version).error_code) == ("rejected", "kagent_open")
    assert kagent.calls == [] and kagent.objects == {}


def test_when_the_check_cannot_be_answered_the_attempt_is_postponed_and_nothing_is_written(engine, org, owner):
    kagent = FakeKagent()
    version = approve_next(engine, org, owner, pinned())
    check = refusing(KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE"))
    assert run_attempt(engine, kagent, org, version, require_closed=check) == Outcome(Result.POSTPONED, "kagent_unreachable")
    assert read(engine, org, version).state == "pending" and kagent.calls == []


def test_an_origin_taken_off_the_list_rejects_the_version_before_anything_is_written(engine, org, owner):
    register_radarr(engine)
    kagent = FakeKagent()
    kagent.services["arr", "radarr"] = PLAIN
    version = approve_next(engine, org, owner, pinned(arr="1.0.0"))
    outcome = run_attempt(engine, kagent, org, version, strict(internal=frozenset()))
    assert outcome == Outcome(Result.REJECTED, "origin_not_allowed")
    assert RADARR in read(engine, org, version).error_message
    assert kagent.calls == []


@pytest.mark.parametrize(
    ("service", "problem"),
    [
        (None, "does not exist"),
        (ServiceState("ExternalName", False), "is an ExternalName"),
        (ServiceState("ExternalName", True), "is an ExternalName"),
        (ServiceState("ClusterIP", False), "has no selector"),
    ],
)
def test_a_service_that_is_missing_an_alias_or_without_a_selector_is_not_an_origin_and_nothing_is_written(
    engine, org, owner, service, problem
):
    register_radarr(engine)
    kagent = FakeKagent()
    if service is not None:
        kagent.services["arr", "radarr"] = service
    version = approve_next(engine, org, owner, pinned(arr="1.0.0"))
    outcome = run_attempt(engine, kagent, org, version)
    assert outcome == Outcome(Result.REJECTED, "origin_not_allowed")
    message = read(engine, org, version).error_message
    assert "radarr" in message and "arr" in message and problem in message
    assert kagent.calls == []


def test_an_origin_of_the_list_that_is_a_plain_service_comes_into_force_with_a_policy_without_credentials(engine, org, owner):
    register_radarr(engine)
    kagent = FakeKagent()
    kagent.services["arr", "radarr"] = PLAIN
    _, outcome = deploy(engine, org, owner, pinned(arr="1.0.0"), kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.objects[POLICY, template_name(org, "arr", "1.0.0")]["spec"]["destinations"] == [{"origin": RADARR}]


def test_a_service_that_cannot_be_read_is_refused_by_kagent_and_not_taken_for_absent(engine, org, owner):
    register_radarr(engine)

    class Forbidden(FakeKagent):
        def service(self, namespace, name):
            raise KagentError(KagentErrorCode.REFUSED, "kagent answered 403 Forbidden", 403)

    kagent = Forbidden()
    version, outcome = deploy(engine, org, owner, pinned(arr="1.0.0"), kagent)
    assert outcome == Outcome(Result.REJECTED, "kagent_refused")
    assert kagent.calls == []


CREDENTIAL_HINT = "Secret {name} of the namespace agents, which must hold the keys token"


@pytest.mark.parametrize("reason", ["InvalidEgressPolicy", "EgressGrantConflict"])
def test_a_policy_kagent_refuses_rejects_the_version_at_once_and_says_which_secret_and_key_to_write(engine, org, owner, reason):
    kagent = FakeKagent()
    kagent.egress_reason, kagent.template_reads_left = reason, 10**9
    version, outcome = deploy(engine, org, owner, pinned(), kagent, Clock(step=1))
    assert outcome == Outcome(Result.REJECTED, "egress_refused")
    message = read(engine, org, version).error_message
    assert reason in message and CREDENTIAL_HINT.format(name=object_name(str(org), "github")) in message
    assert "github 1.2.0" in message
    # A long message is cut at its end, so what the installation must write comes before what kagent says.
    assert message.index("Secret") < message.index(reason)
    assert recorded(engine) == []


def test_a_policy_that_kagent_has_not_seen_yet_is_waited_for(engine, org, owner):
    kagent = FakeKagent()
    kagent.egress_reason, kagent.template_reads_left = "EgressPolicyNotFound", 3
    _, outcome = deploy(engine, org, owner, pinned(), kagent)
    assert outcome.result == Result.IN_FORCE


def test_a_policy_that_is_still_not_found_at_the_deadline_is_refused_with_the_secret_to_write(engine, org, owner):
    kagent = FakeKagent()
    kagent.egress_reason, kagent.template_reads_left = "EgressPolicyNotFound", 10**9
    version, outcome = deploy(engine, org, owner, pinned(), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "egress_refused")
    message = read(engine, org, version).error_message
    assert "EgressPolicyNotFound" in message and object_name(str(org), "github") in message


def test_a_template_that_is_never_ready_is_rejected_with_what_kagent_says(engine, org, owner):
    kagent = FakeKagent()
    kagent.template_ready = False
    version, outcome = deploy(engine, org, owner, pinned(), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "kagent_not_ready")
    assert "preparing the image" in read(engine, org, version).error_message
    assert recorded(engine) == []


def test_an_egress_not_applied_for_a_reason_the_core_does_not_know_is_refused_at_the_deadline(engine, org, owner):
    kagent = FakeKagent()
    kagent.egress_reason, kagent.template_reads_left = "SomethingElse", 10**9
    version, outcome = deploy(engine, org, owner, pinned(), kagent, Clock(step=25))
    assert outcome == Outcome(Result.REJECTED, "egress_refused")
    assert "SomethingElse" in read(engine, org, version).error_message


def test_a_statute_without_extensions_writes_no_template_and_no_policy(engine, org, owner):
    kagent = FakeKagent()
    document = minimal_with(extensions={}, actions={}, agents=[agent("dev")])
    _, outcome = deploy(engine, org, owner, document, kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.names(TEMPLATE) == kagent.names(POLICY) == set()


class Watching(FakeKagent):
    """Remembers which templates and policies kagent held each time the templates were listed."""

    def __init__(self) -> None:
        super().__init__()
        self.seen: list[tuple[set[str], set[str]]] = []

    def listing(self, kind, selector):
        if kind == TEMPLATE:
            self.seen.append((self.names(TEMPLATE), self.names(POLICY)))
        return super().listing(kind, selector)


def test_the_new_version_of_an_extension_is_prepared_beside_the_one_in_force_and_the_old_one_goes_afterwards(engine, org, owner):
    register_github(engine, "1.3.0")
    kagent = Watching()
    deploy(engine, org, owner, pinned(), kagent)
    kagent.seen.clear()
    old = template_name(org, version="1.2.0")
    new = template_name(org, version="1.3.0")
    _, outcome = deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.seen and all(entry == ({old, new}, {old, new}) for entry in kagent.seen)
    assert kagent.names(TEMPLATE) == kagent.names(POLICY) == {new}
    deletions = [(kind, name) for verb, kind, name in kagent.calls if verb == "delete" and kind != AGENT]
    assert deletions == [(TEMPLATE, old), (POLICY, old)]


def test_the_old_version_stays_when_the_new_one_is_refused(engine, org, owner):
    register_github(engine, "1.3.0")
    kagent = FakeKagent()
    deploy(engine, org, owner, pinned(), kagent)
    kagent.template_ready = False
    version, outcome = deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent, Clock(step=25))
    assert outcome.code == "kagent_not_ready"
    assert kagent.names(TEMPLATE) == {template_name(org, version="1.2.0"), template_name(org, version="1.3.0")}
    assert [verb for verb, kind, _ in kagent.calls if kind != AGENT and verb == "delete"] == []
    assert read(engine, org, 1).state == "in_force"


def test_nothing_is_deleted_when_a_newer_approval_replaced_the_version_that_became_ready(engine, org, owner):
    register_github(engine, "1.3.0")

    class Replaced(FakeKagent):
        replace = False

        def listing(self, kind, selector):
            found = super().listing(kind, selector)
            if kind == TEMPLATE and self.replace:
                self.replace = False
                approve_next(engine, org, owner, pinned())
            return found

    kagent = Replaced()
    deploy(engine, org, owner, pinned(), kagent)
    kagent.replace = True
    _, outcome = deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent)
    assert outcome == Outcome(Result.SUPERSEDED)
    assert [call for call in kagent.calls if call[0] == "delete" and call[1] != AGENT] == []
    assert len(kagent.names(TEMPLATE)) == 2


def test_the_objects_of_another_organization_are_never_removed(engine, org, owner, catalog):
    register_github(engine, "1.3.0")
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    kagent = FakeKagent()
    deploy(engine, other, owner, pinned(), kagent)
    deploy(engine, org, owner, pinned(), kagent)
    deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent)
    assert template_name(other) in kagent.names(TEMPLATE) and template_name(other) in kagent.names(POLICY)
    assert template_name(org) not in kagent.names(TEMPLATE)


def test_a_failure_while_removing_leaves_the_version_in_force_and_the_next_deployment_removes_them(engine, org, owner, caplog):
    register_github(engine, "1.3.0")

    class Failing(FakeKagent):
        failing = False

        def delete(self, kind, name):
            if self.failing and kind != AGENT:
                raise KagentError(KagentErrorCode.UNREACHABLE, "kagent answered 503")
            super().delete(kind, name)

    kagent = Failing()
    deploy(engine, org, owner, pinned(), kagent)
    kagent.failing = True
    caplog.set_level(logging.WARNING, logger="kompany.runs.apply")
    version, outcome = deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent)
    assert outcome == Outcome(Result.IN_FORCE)
    assert read(engine, org, version).state == "in_force"
    assert len(kagent.names(TEMPLATE)) == 2
    (record,) = caplog.records
    assert str(org) in record.getMessage() and f"version={version}" in record.getMessage()
    assert "kagent_unreachable" in record.getMessage()
    kagent.failing = False
    _, outcome = deploy(engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent)
    assert outcome.result == Result.IN_FORCE
    assert kagent.names(TEMPLATE) == kagent.names(POLICY) == {template_name(org, version="1.3.0")}


# The check of each extension in a sandbox of its template, once everything is ready.


def checked(engine) -> list[tuple]:
    return rows(
        engine,
        "SELECT version, extension, extension_version, kagent_name, revision FROM kompany.extension_revision "
        "ORDER BY version, extension",
    )


def with_two(engine, org) -> dict:
    """A statute that pins two extensions, and nothing else to prepare for the second."""
    with engine.begin() as connection:
        register(connection, "files", "1.1.0", [declared("read")], egress=[])
    return pinned(files="1.1.0")


def test_a_version_comes_into_force_with_the_revision_each_extension_was_checked_at(engine, org, owner):
    document = with_two(engine, org)
    sandboxes = FakeSandboxes()
    version, outcome = deploy(engine, org, owner, document, sandboxes=sandboxes)
    github, files = template_name(org), template_name(org, "files", "1.1.0")
    assert outcome == Outcome(Result.IN_FORCE)
    assert checked(engine) == [
        (version, "files", "1.1.0", files, f"revision-of-{files}"),
        (version, "github", "1.2.0", github, f"revision-of-{github}"),
    ]
    assert sandboxes.alive == set()


def test_the_extensions_are_checked_one_after_the_other_in_the_order_of_their_templates(engine, org, owner):
    sandboxes = FakeSandboxes()
    deploy(engine, org, owner, with_two(engine, org), sandboxes=sandboxes)
    assert [call[0] for call in sandboxes.calls] == ["create", "write_file", "run", "delete"] * 2
    names = sorted([template_name(org), template_name(org, "files", "1.1.0")])
    assert [call[0] for call in sandboxes.of("create")] == names


def test_the_check_is_made_after_kagent_has_prepared_the_templates(engine, org, owner):
    kagent = FakeKagent()
    kagent.template_ready = False
    sandboxes = FakeSandboxes()
    _, outcome = deploy(engine, org, owner, pinned(), kagent, Clock(step=25), sandboxes=sandboxes)
    assert outcome == Outcome(Result.REJECTED, "kagent_not_ready")
    assert sandboxes.calls == []


def test_a_statute_without_extensions_asks_for_no_sandbox(engine, org, owner):
    sandboxes = FakeSandboxes()
    document = minimal_with(extensions={}, actions={}, agents=[agent("dev")])
    _, outcome = deploy(engine, org, owner, document, sandboxes=sandboxes)
    assert outcome.result == Result.IN_FORCE
    assert sandboxes.calls == [] and checked(engine) == []


@pytest.mark.parametrize(
    ("result", "code", "message"),
    [
        (
            answer(outcome="extension_changed", missing=["get_issue"], detail="private"),
            "extension_changed",
            "github 1.3.0: the server's tools are not the approved ones; missing: get_issue",
        ),
        (
            answer(outcome="extension_timeout", detail="private"),
            "extension_timeout",
            "github 1.3.0: the server did not list its tools within 20 seconds",
        ),
        (
            answer(outcome="extension_failed", detail="private"),
            "extension_failed",
            "github 1.3.0: the server's tools could not be listed",
        ),
    ],
)
def test_an_extension_that_fails_its_check_rejects_the_version_and_leaves_the_one_in_force_alone(
    engine, org, owner, result, code, message
):
    register_github(engine, "1.3.0")
    kagent = FakeKagent()
    first, _ = deploy(engine, org, owner, pinned(), kagent)
    before = checked(engine)
    sandboxes = FakeSandboxes()
    sandboxes.outcomes[template_name(org, version="1.3.0")] = result
    second, outcome = deploy(
        engine, org, owner, pinned() | {"extensions": {"github": "1.3.0"}}, kagent, sandboxes=sandboxes
    )
    assert outcome == Outcome(Result.REJECTED, code)
    found = read(engine, org, second)
    assert (found.state, found.error_code, found.error_message) == ("rejected", code, message)
    assert read(engine, org, first).state == "in_force"
    assert checked(engine) == before and [row[0] for row in recorded(engine)] == [first]
    assert template_name(org) in kagent.names(TEMPLATE) and template_name(org) in kagent.names(POLICY)
    assert sandboxes.alive == set() and len(sandboxes.templates) == 1


def test_an_extension_after_a_rejected_one_is_not_checked(engine, org, owner):
    document = with_two(engine, org)
    first, second = sorted([template_name(org), template_name(org, "files", "1.1.0")])
    sandboxes = FakeSandboxes()
    sandboxes.outcomes[first] = answer(outcome="extension_failed")
    _, outcome = deploy(engine, org, owner, document, sandboxes=sandboxes)
    assert outcome == Outcome(Result.REJECTED, "extension_failed")
    assert [call[0] for call in sandboxes.of("create")] == [first]
    assert checked(engine) == []


@pytest.mark.parametrize("verb", ["create", "write_file", "run"])
def test_an_unreachable_kagent_during_the_check_postpones_the_attempt(engine, org, owner, verb):
    sandboxes = FakeSandboxes()
    sandboxes.failures[verb] = KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE")
    version, outcome = deploy(engine, org, owner, pinned(), sandboxes=sandboxes)
    assert outcome == Outcome(Result.POSTPONED, "kagent_unreachable")
    assert read(engine, org, version).state == "pending"
    assert sandboxes.alive == set() and checked(engine) == []


@pytest.mark.parametrize(
    ("verb", "code"), [("create", "kagent_refused"), ("write_file", "kagent_refused"), ("run", "extension_failed")]
)
def test_what_kagent_refuses_during_the_check_rejects_the_version(engine, org, owner, verb, code):
    sandboxes = FakeSandboxes()
    sandboxes.failures[verb] = KagentError(KagentErrorCode.REFUSED, "kagent answered INVALID_ARGUMENT")
    _, outcome = deploy(engine, org, owner, pinned(), sandboxes=sandboxes)
    assert outcome == Outcome(Result.REJECTED, code)
    assert sandboxes.alive == set()


def test_a_sandbox_that_cannot_be_deleted_does_not_stop_the_version(engine, org, owner):
    sandboxes = FakeSandboxes()
    sandboxes.failures["delete"] = KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE")
    version, outcome = deploy(engine, org, owner, pinned(), sandboxes=sandboxes)
    assert outcome == Outcome(Result.IN_FORCE)
    assert [row[0] for row in checked(engine)] == [version]


def test_a_postponed_attempt_asks_for_its_sandbox_under_a_new_request_id(engine, org, owner):
    sandboxes = FakeSandboxes()
    sandboxes.failures["run"] = KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE")
    version, _ = deploy(engine, org, owner, pinned(), sandboxes=sandboxes)
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW + timedelta(hours=1))
    apply_version(engine, FakeKagent(), sandboxes, SETTINGS, closed, org, version, Clock())
    first, second = (call[1] for call in sandboxes.of("create"))
    assert first != second


def test_a_version_replaced_once_everything_is_ready_is_not_checked(engine, org, owner):
    class ReplacedWhenReady(FakeKagent):
        replaced = False

        def listing(self, kind, selector):
            if kind == TEMPLATE and not self.replaced:
                self.replaced = True
                approve_next(engine, org, owner, pinned())
            return super().listing(kind, selector)

    sandboxes = FakeSandboxes()
    old, outcome = deploy(engine, org, owner, pinned(), ReplacedWhenReady(), sandboxes=sandboxes)
    assert outcome == Outcome(Result.SUPERSEDED)
    assert sandboxes.calls == [] and read(engine, org, old).state == "superseded"


def test_a_version_replaced_during_a_check_does_not_check_the_next_extension(engine, org, owner):
    document = with_two(engine, org)

    class Replacing(FakeSandboxes):
        def run(self, *arguments, **options):
            approve_next(engine, org, owner, document)
            return super().run(*arguments, **options)

    sandboxes = Replacing()
    _, outcome = deploy(engine, org, owner, document, sandboxes=sandboxes)
    assert outcome == Outcome(Result.SUPERSEDED)
    assert len(sandboxes.of("create")) == 1 and sandboxes.alive == set()
    assert checked(engine) == []


@pytest.mark.parametrize("stop_after", [0, 1])
def test_a_stop_request_is_seen_before_each_check(engine, org, owner, stop_after):
    sandboxes = FakeSandboxes()
    version = approve_next(engine, org, owner, with_two(engine, org))
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
    outcome = apply_version(
        engine, FakeKagent(), sandboxes, SETTINGS, closed, org, version, Clock(),
        stopping=lambda: len(sandboxes.of("create")) >= stop_after,
    )
    assert outcome == Outcome(Result.INTERRUPTED)
    assert len(sandboxes.of("create")) == stop_after and sandboxes.alive == set()
    assert read(engine, org, version).state == "applying"
