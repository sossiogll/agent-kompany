import pytest
from support_kagent import AGENT, POLICY, TEMPLATE, FakeKagent

from kompany.kagent import (
    AgentSpec,
    Destination,
    KagentError,
    KagentErrorCode,
    ServiceState,
    TemplateSpec,
    render,
    render_policy,
    render_template,
)


def obj(name="ka-a", prompt="p", labels=None):
    spec = AgentSpec(name, labels or {"team": "x"}, {}, prompt, "m", ("t",), ())
    return render(spec, "agents", "claude", "core-mcp")


def test_the_generation_grows_only_when_the_spec_changes():
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.apply(obj())
    assert kagent.objects[AGENT, "ka-a"]["metadata"]["generation"] == 1
    kagent.apply(obj(prompt="other"))
    assert kagent.objects[AGENT, "ka-a"]["metadata"]["generation"] == 2
    kagent.apply(obj(prompt="other", labels={"team": "y"}))
    assert kagent.objects[AGENT, "ka-a"]["metadata"]["generation"] == 2


def test_the_same_content_is_the_same_revision():
    first, second = FakeKagent(), FakeKagent()
    first.apply(obj())
    second.apply(obj())
    second.apply(obj(prompt="other"))
    second.apply(obj())
    assert first.revision("ka-a") == second.revision("ka-a")
    assert first.listing(AGENT, {}).states[0].desired_revision == first.revision("ka-a")
    first.apply(obj(prompt="other"))
    assert first.revision("ka-a") != second.revision("ka-a")


def test_a_ready_agent_has_its_generation_observed_and_its_revision_prepared():
    kagent = FakeKagent()
    kagent.apply(obj())
    (state,) = kagent.listing(AGENT, {}).states
    assert (state.generation, state.observed_generation) == (1, 1)
    assert state.desired_revision == state.latest_successful_revision == kagent.revision("ka-a")
    assert state.conditions == (("Ready", "True", "Ready", None),)


@pytest.mark.parametrize(
    ("mode", "observed", "latest", "ready", "warnings"),
    [("not_observed", None, None, None, 0), ("refused", 1, None, "False", 0), ("warning", 1, True, "True", 1)],
)
def test_the_modes_change_what_kagent_reports(mode, observed, latest, ready, warnings):
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.mode = mode
    (state,) = kagent.listing(AGENT, {}).states
    assert state.observed_generation == observed
    assert (state.latest_successful_revision is not None) == bool(latest)
    assert (state.conditions[0][1] if state.conditions else None) == ready
    assert len(state.warnings) == warnings


def test_delete_is_idempotent():
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.delete(AGENT, "ka-a")
    kagent.delete(AGENT, "ka-a")
    assert kagent.listing(AGENT, {}).states == ()


def test_list_keeps_only_the_objects_with_every_label_of_the_selector():
    kagent = FakeKagent()
    kagent.apply(obj("ka-a", labels={"team": "x", "kind": "k"}))
    kagent.apply(obj("ka-b", labels={"team": "x"}))
    kagent.apply(obj("ka-c", labels={"team": "y"}))
    assert [state.name for state in kagent.listing(AGENT, {"team": "x"}).states] == ["ka-a", "ka-b"]
    assert [state.name for state in kagent.listing(AGENT, {"team": "x", "kind": "k"}).states] == ["ka-a"]
    assert kagent.listing(AGENT, {"team": "z"}).states == ()


@pytest.mark.parametrize(
    "call",
    [
        lambda k: k.apply(obj()),
        lambda k: k.delete(AGENT, "ka-a"),
        lambda k: k.listing(AGENT, {}),
        lambda k: list(k.watch(AGENT, {}, "0", 1)),
        lambda k: k.service("arr", "radarr"),
    ],
)
def test_an_unreachable_kagent_raises_on_every_call(call):
    kagent = FakeKagent()
    kagent.unreachable = True
    with pytest.raises(KagentError) as error:
        call(kagent)
    assert error.value.code == KagentErrorCode.UNREACHABLE


def test_apply_says_what_the_server_holds():
    kagent = FakeKagent()
    first = kagent.apply(obj())
    assert (first.name, first.generation) == ("ka-a", 1)
    assert kagent.apply(obj(prompt="other")).generation == 2


def test_the_listing_carries_a_version_that_a_watch_continues_from():
    kagent = FakeKagent()
    kagent.apply(obj("ka-a"))
    listing = kagent.listing(AGENT, {})
    assert list(kagent.watch(AGENT, {}, listing.resource_version, 1)) == []
    kagent.apply(obj("ka-b"))
    kagent.apply(obj("ka-a", prompt="other"))
    kagent.apply(obj("ka-a", prompt="other"))
    assert [(state.name, state.generation) for state in kagent.watch(AGENT, {}, listing.resource_version, 1)] == [
        ("ka-b", 1),
        ("ka-a", 2),
    ]


def test_a_watch_skips_what_was_deleted_and_what_the_selector_leaves_out():
    kagent = FakeKagent()
    version = kagent.listing(AGENT, {}).resource_version
    kagent.apply(obj("ka-a", labels={"team": "x"}))
    kagent.apply(obj("ka-b", labels={"team": "y"}))
    kagent.apply(obj("ka-c", labels={"team": "x"}))
    kagent.delete(AGENT, "ka-c")
    assert [state.name for state in kagent.watch(AGENT, {"team": "x"}, version, 1)] == ["ka-a"]


def test_the_agents_are_ready_only_after_the_watch_events_that_were_asked_for():
    kagent = FakeKagent()
    kagent.ready_after = 3
    kagent.apply(obj("ka-a"))
    kagent.apply(obj("ka-b"))
    version = kagent.listing(AGENT, {}).resource_version
    assert all(state.latest_successful_revision is None for state in kagent.listing(AGENT, {}).states)
    ready = [state.latest_successful_revision is not None for state in kagent.watch(AGENT, {}, version, 1)]
    assert ready == [False, False]
    version = kagent.listing(AGENT, {}).resource_version
    ready = [state.latest_successful_revision is not None for state in kagent.watch(AGENT, {}, version, 1)]
    assert ready == [True, True]
    assert all(state.latest_successful_revision for state in kagent.listing(AGENT, {}).states)


def test_the_next_watch_can_be_made_to_expire_once():
    kagent = FakeKagent()
    kagent.expire_next_watch = True
    with pytest.raises(KagentError) as error:
        list(kagent.watch(AGENT, {}, "0", 1))
    assert error.value.code == KagentErrorCode.EXPIRED
    assert list(kagent.watch(AGENT, {}, "0", 1)) == []


def sandbox(name="ka-t", labels=None):
    spec = TemplateSpec(name, labels or {"team": "x"}, {}, "img@sha256:0", {}, (Destination("https://api.example.com", None),), "ka-s")
    return render_policy(spec, "agents"), render_template(spec, "agents", "pool", "s3://snapshots")


def test_the_same_name_of_two_kinds_is_two_objects():
    kagent = FakeKagent()
    policy, template = sandbox()
    kagent.apply(policy)
    kagent.apply(template)
    kagent.apply(obj("ka-t"))
    assert kagent.names(POLICY) == kagent.names(TEMPLATE) == kagent.names(AGENT) == {"ka-t"}
    assert [state.name for state in kagent.listing(TEMPLATE, {}).states] == ["ka-t"]
    kagent.delete(TEMPLATE, "ka-t")
    assert kagent.names(TEMPLATE) == set() and kagent.names(POLICY) == {"ka-t"}
    assert [kind for _, kind, _ in kagent.calls] == [POLICY, TEMPLATE, AGENT, TEMPLATE]
    assert [verb for verb, _, _ in kagent.calls] == ["apply", "apply", "apply", "delete"]


def test_a_template_is_ready_with_its_policy_applied_unless_the_test_says_otherwise():
    kagent = FakeKagent()
    kagent.apply(sandbox()[1])
    (ready,) = kagent.listing(TEMPLATE, {}).states
    assert (ready.observed_generation, ready.desired_revision) == (1, None)
    assert ready.conditions == (("EgressPoliciesApplied", "True", "Applied", None), ("Ready", "True", "Prepared", None))
    kagent.template_ready = False
    (preparing,) = kagent.listing(TEMPLATE, {}).states
    assert ("Ready", "False", "Preparing", "preparing the image") in preparing.conditions


def test_the_policy_is_not_applied_for_as_many_reads_as_the_test_says():
    kagent = FakeKagent()
    kagent.apply(sandbox()[1])
    kagent.egress_reason, kagent.template_reads_left = "EgressPolicyNotFound", 2
    first = kagent.listing(TEMPLATE, {})
    assert ("EgressPoliciesApplied", "False", "EgressPolicyNotFound", "the policy is not applied") in first.states[0].conditions
    events = list(kagent.watch(TEMPLATE, {}, first.resource_version, 1))
    applied = ("EgressPoliciesApplied", "True", "Applied", None)
    assert [applied in state.conditions for state in events] == [True]
    assert applied in kagent.listing(TEMPLATE, {}).states[0].conditions


def test_a_service_is_found_by_namespace_and_name():
    kagent = FakeKagent()
    kagent.services["arr", "radarr"] = ServiceState("ClusterIP", True)
    assert kagent.service("arr", "radarr") == ServiceState("ClusterIP", True)
    assert kagent.service("arr", "sonarr") is None
    assert kagent.service("other", "radarr") is None
