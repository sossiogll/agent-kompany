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
    assert first.agents({})[0].desired_revision == first.revision("ka-a")
    first.apply(obj(prompt="other"))
    assert first.revision("ka-a") != second.revision("ka-a")


def test_a_ready_agent_has_its_generation_observed_and_its_revision_prepared():
    kagent = FakeKagent()
    kagent.apply(obj())
    (state,) = kagent.agents({})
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
    (state,) = kagent.agents({})
    assert state.observed_generation == observed
    assert (state.latest_successful_revision is not None) == bool(latest)
    assert (state.conditions[0][1] if state.conditions else None) == ready
    assert len(state.warnings) == warnings


def test_delete_is_idempotent():
    kagent = FakeKagent()
    kagent.apply(obj())
    kagent.delete("ka-a")
    kagent.delete("ka-a")
    assert kagent.agents({}) == []


def test_list_keeps_only_the_objects_with_every_label_of_the_selector():
    kagent = FakeKagent()
    kagent.apply(obj("ka-a", labels={"team": "x", "kind": "k"}))
    kagent.apply(obj("ka-b", labels={"team": "x"}))
    kagent.apply(obj("ka-c", labels={"team": "y"}))
    assert [state.name for state in kagent.agents({"team": "x"})] == ["ka-a", "ka-b"]
    assert [state.name for state in kagent.agents({"team": "x", "kind": "k"})] == ["ka-a"]
    assert kagent.agents({"team": "z"}) == []


@pytest.mark.parametrize("call", [lambda k: k.apply(obj()), lambda k: k.delete("ka-a"), lambda k: k.agents({})])
def test_an_unreachable_kagent_raises_on_every_call(call):
    kagent = FakeKagent()
    kagent.unreachable = True
    with pytest.raises(KagentError) as error:
        call(kagent)
    assert error.value.code == KagentErrorCode.UNREACHABLE
