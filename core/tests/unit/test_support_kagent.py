import pytest
from support_kagent import FakeKagent

from kompany.kagent import AgentSpec, KagentError, KagentErrorCode, render


def obj(name="ka-a", prompt="p", labels=None):
    spec = AgentSpec(name, labels or {"team": "x"}, {}, prompt, "m", ("t",), ())
    return render(spec, "agents", "claude", "core-mcp")


def test_the_generation_grows_only_when_the_spec_changes():
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.apply(obj())
    assert kagent.objects["ka-a"]["metadata"]["generation"] == 1
    kagent.apply(obj(prompt="other"))
    assert kagent.objects["ka-a"]["metadata"]["generation"] == 2
    kagent.apply(obj(prompt="other", labels={"team": "y"}))
    assert kagent.objects["ka-a"]["metadata"]["generation"] == 2


def test_the_same_content_is_the_same_revision():
    first, second = FakeKagent(), FakeKagent()
    first.apply(obj())
    second.apply(obj())
    second.apply(obj(prompt="other"))
    second.apply(obj())
    assert first.revision("ka-a") == second.revision("ka-a")
    assert first.agents({}).states[0].desired_revision == first.revision("ka-a")
    first.apply(obj(prompt="other"))
    assert first.revision("ka-a") != second.revision("ka-a")


def test_a_ready_agent_has_its_generation_observed_and_its_revision_prepared():
    kagent = FakeKagent()
    kagent.apply(obj())
    (state,) = kagent.agents({}).states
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
    (state,) = kagent.agents({}).states
    assert state.observed_generation == observed
    assert (state.latest_successful_revision is not None) == bool(latest)
    assert (state.conditions[0][1] if state.conditions else None) == ready
    assert len(state.warnings) == warnings


def test_delete_is_idempotent():
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.delete("ka-a")
    kagent.delete("ka-a")
    assert kagent.agents({}).states == ()


def test_list_keeps_only_the_objects_with_every_label_of_the_selector():
    kagent = FakeKagent()
    kagent.apply(obj("ka-a", labels={"team": "x", "kind": "k"}))
    kagent.apply(obj("ka-b", labels={"team": "x"}))
    kagent.apply(obj("ka-c", labels={"team": "y"}))
    assert [state.name for state in kagent.agents({"team": "x"}).states] == ["ka-a", "ka-b"]
    assert [state.name for state in kagent.agents({"team": "x", "kind": "k"}).states] == ["ka-a"]
    assert kagent.agents({"team": "z"}).states == ()


@pytest.mark.parametrize(
    "call",
    [
        lambda k: k.apply(obj()),
        lambda k: k.delete("ka-a"),
        lambda k: k.agents({}),
        lambda k: list(k.watch({}, "0", 1)),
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
    listing = kagent.agents({})
    assert list(kagent.watch({}, listing.resource_version, 1)) == []
    kagent.apply(obj("ka-b"))
    kagent.apply(obj("ka-a", prompt="other"))
    kagent.apply(obj("ka-a", prompt="other"))
    assert [(state.name, state.generation) for state in kagent.watch({}, listing.resource_version, 1)] == [
        ("ka-b", 1),
        ("ka-a", 2),
    ]


def test_a_watch_skips_what_was_deleted_and_what_the_selector_leaves_out():
    kagent = FakeKagent()
    version = kagent.agents({}).resource_version
    kagent.apply(obj("ka-a", labels={"team": "x"}))
    kagent.apply(obj("ka-b", labels={"team": "y"}))
    kagent.apply(obj("ka-c", labels={"team": "x"}))
    kagent.delete("ka-c")
    assert [state.name for state in kagent.watch({"team": "x"}, version, 1)] == ["ka-a"]


def test_the_agents_are_ready_only_after_the_watch_events_that_were_asked_for():
    kagent = FakeKagent()
    kagent.ready_after = 3
    kagent.apply(obj("ka-a"))
    kagent.apply(obj("ka-b"))
    version = kagent.agents({}).resource_version
    assert all(state.latest_successful_revision is None for state in kagent.agents({}).states)
    ready = [state.latest_successful_revision is not None for state in kagent.watch({}, version, 1)]
    assert ready == [False, False]
    version = kagent.agents({}).resource_version
    ready = [state.latest_successful_revision is not None for state in kagent.watch({}, version, 1)]
    assert ready == [True, True]
    assert all(state.latest_successful_revision for state in kagent.agents({}).states)


def test_the_next_watch_can_be_made_to_expire_once():
    kagent = FakeKagent()
    kagent.expire_next_watch = True
    with pytest.raises(KagentError) as error:
        list(kagent.watch({}, "0", 1))
    assert error.value.code == KagentErrorCode.EXPIRED
    assert list(kagent.watch({}, "0", 1)) == []
