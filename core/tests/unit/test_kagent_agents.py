import re

from kompany.kagent import AgentSpec, object_name, render


def spec(free=(), approval=()) -> AgentSpec:
    return AgentSpec(
        name="ka-0123456789abcdef0123",
        labels={"app.kubernetes.io/managed-by": "kompany"},
        annotations={"kompany/agent": "dev"},
        system_prompt="# Dev\n\nrole",
        model_config="m1",
        free_tools=tuple(free),
        approval_tools=tuple(approval),
    )


def tools_of(obj) -> list:
    return obj["spec"]["template"]["inline"]["tools"]


def render_of(agent: AgentSpec) -> dict:
    return render(agent, "agents", "claude", "core-mcp")


def test_the_name_has_the_shape_of_a_kagent_name():
    assert re.fullmatch(r"ka-[0-9a-f]{20}", object_name("org", "dev", "plan"))


def test_the_name_is_deterministic_and_depends_on_every_part():
    assert object_name("o", "a", "p") == object_name("o", "a", "p")
    assert len({object_name("o", "a", "p"), object_name("o", "a", "q"), object_name("o", "b", "p"), object_name("x", "a", "p")}) == 4


def test_the_object_carries_name_namespace_labels_and_annotations():
    obj = render_of(spec())
    assert (obj["apiVersion"], obj["kind"]) == ("api.kagent.dev/v1alpha3", "Agent")
    assert obj["metadata"] == {
        "name": "ka-0123456789abcdef0123",
        "namespace": "agents",
        "labels": {"app.kubernetes.io/managed-by": "kompany"},
        "annotations": {"kompany/agent": "dev"},
    }
    assert obj["spec"]["harnessRef"] == {"name": "claude"}
    inline = obj["spec"]["template"]["inline"]
    assert (inline["systemPrompt"], inline["modelConfig"]) == ("# Dev\n\nrole", {"name": "m1"})


def test_free_tools_only_make_one_binding_without_approval():
    assert tools_of(render_of(spec(free=["a", "b"]))) == [
        {"mcp": {"server": {"kind": "RemoteMCPServer", "name": "core-mcp"}, "tools": ["a", "b"]}}
    ]


def test_approval_tools_only_make_one_binding_that_requires_approval():
    assert tools_of(render_of(spec(approval=["c"]))) == [
        {"mcp": {"server": {"kind": "RemoteMCPServer", "name": "core-mcp"}, "tools": ["c"], "requireApproval": True}}
    ]


def test_both_kinds_make_two_bindings():
    free, approval = tools_of(render_of(spec(free=["a"], approval=["c"])))
    assert free["mcp"]["tools"] == ["a"] and "requireApproval" not in free["mcp"]
    assert approval["mcp"]["tools"] == ["c"] and approval["mcp"]["requireApproval"] is True


def test_an_agent_with_no_tools_has_no_binding_because_an_empty_one_exposes_the_whole_server():
    assert tools_of(render_of(spec())) == []
    for agent in (spec(free=["a"]), spec(approval=["c"]), spec(free=["a"], approval=["c"]), spec()):
        assert all(binding["mcp"]["tools"] for binding in tools_of(render_of(agent)))
