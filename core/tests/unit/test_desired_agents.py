from uuid import UUID

from kompany.kagent import agent_name
from kompany.runs import desired_agents, exposed_name, selector

ORG = UUID("11111111-2222-3333-4444-555555555555")


def by_phase(specs) -> dict:
    return {spec.annotations["kompany/phase"]: spec for spec in specs}


def test_the_adr_example_gives_one_agent_per_phase(adr_example):
    specs = desired_agents(ORG, adr_example)
    assert len(specs) == 2
    phases = by_phase(specs)
    analysis, delivery = phases["analysis"], phases["delivery"]
    assert analysis.name == agent_name(str(ORG), "dev", "analysis")
    assert analysis.free_tools == ("github.count_open_issues", "github.get_issue")
    assert analysis.approval_tools == ()
    assert delivery.free_tools == ("github.get_issue",)
    assert delivery.approval_tools == ("github.create_pull_request",)
    assert analysis.system_prompt == "# Sviluppatore\n\nTesto libero: chi è e come lavora."
    assert analysis.model_config == "default-model-config"
    assert analysis.labels == {"app.kubernetes.io/managed-by": "kompany", "kompany/organization": str(ORG)}
    assert analysis.annotations == {"kompany/agent": "dev", "kompany/phase": "analysis"}


def test_the_selector_is_the_labels_of_every_spec(adr_example):
    assert all(spec.labels == selector(ORG) for spec in desired_agents(ORG, adr_example))
    assert selector(ORG) == {"app.kubernetes.io/managed-by": "kompany", "kompany/organization": str(ORG)}


def test_a_forbidden_tool_is_left_out(adr_example):
    document = adr_example
    document["actions"]["github.get_issue"]["class"] = "forbidden"
    phases = by_phase(desired_agents(ORG, document))
    assert phases["analysis"].free_tools == ("github.count_open_issues",)
    assert phases["delivery"].free_tools == ()
    assert "github.get_issue" not in phases["delivery"].approval_tools


def test_the_tools_are_split_by_the_class_of_their_action(adr_example):
    document = adr_example
    document["actions"]["github.get_issue"]["class"] = "approval"
    phases = by_phase(desired_agents(ORG, document))
    assert phases["analysis"].free_tools == ("github.count_open_issues",)
    assert phases["analysis"].approval_tools == ("github.get_issue",)


def test_an_agent_with_no_tools_in_a_phase_still_has_its_agent(adr_example):
    document = adr_example
    document["agents"][0]["tools"].pop("delivery")
    delivery = by_phase(desired_agents(ORG, document))["delivery"]
    assert (delivery.free_tools, delivery.approval_tools) == ((), ())


def test_every_agent_has_an_agent_in_every_phase(minimal):
    minimal["phases"] = [{"id": p, "name": p, "plan_confirmation": False} for p in ("a", "b", "c")]
    minimal["agents"] = [
        {"id": i, "name": i, "role": "", "reports_to": None, "model": "m", "tools": {}} for i in ("x", "y")
    ]
    specs = desired_agents(ORG, minimal)
    assert {(s.annotations["kompany/agent"], s.annotations["kompany/phase"]) for s in specs} == {
        (agent, phase) for agent in "xy" for phase in "abc"
    }
    assert len({s.name for s in specs}) == 6


def test_an_empty_statute_wants_nothing(minimal):
    assert desired_agents(ORG, minimal) == []


def test_the_result_is_deterministic_and_ordered_by_name(minimal):
    minimal["phases"] = [{"id": p, "name": p, "plan_confirmation": False} for p in ("c", "a", "b")]
    minimal["agents"] = [
        {"id": i, "name": i, "role": "", "reports_to": None, "model": "m", "tools": {}} for i in ("z", "y", "x")
    ]
    specs = desired_agents(ORG, minimal)
    assert specs == desired_agents(ORG, minimal)
    assert [s.name for s in specs] == sorted(s.name for s in specs)


def test_the_organization_is_part_of_the_name(adr_example):
    other = UUID("99999999-2222-3333-4444-555555555555")
    assert not {s.name for s in desired_agents(ORG, adr_example)} & {
        s.name for s in desired_agents(other, adr_example)
    }


def test_the_exposed_name_is_the_statute_id_for_now():
    assert exposed_name("github.get_issue") == "github.get_issue"
