import copy

import pytest

from kompany.org import Change, changes


def document() -> dict:
    """A statute in canonical form with one of everything that can widen."""
    return {
        "schema": 1,
        "mission": "Keep the files tidy",
        "extensions": {"github": "1.2.0"},
        "phases": [
            {"id": "analysis", "name": "Analysis", "plan_confirmation": True},
            {"id": "delivery", "name": "Delivery", "plan_confirmation": False},
        ],
        "agents": [
            {
                "id": "dev",
                "name": "Dev",
                "role": "",
                "reports_to": None,
                "model": "m1",
                "tools": {"analysis": ["github.get_issue"], "delivery": ["github.get_issue", "github.create_pull_request"]},
            },
            {"id": "qa", "name": "Qa", "role": "", "reports_to": "dev", "model": "m1", "tools": {}},
        ],
        "actions": {
            "github.get_issue": {"class": "free", "caps": [], "arguments": {}},
            "github.create_pull_request": {
                "class": "approval",
                "caps": [{"max": 5, "per": "day"}],
                "arguments": {"base": {"one_of": ["main"]}},
            },
        },
        "budget": {"currency": "EUR", "monthly": 30, "unknown_cost": "stop"},
        "approver": "owner",
        "goals": [
            {
                "id": "g1", "title": "Tidy", "description": "", "deadline": None, "target": {"max": 10},
                "measure": None, "responsible": None, "for": ["dev"], "cadence": {"every": "manual"}, "state": "active",
            }
        ],
    }


def edit(mutate) -> tuple[dict, dict]:
    """The document and a copy of it after `mutate`."""
    before = document()
    after = copy.deepcopy(before)
    mutate(after)
    return before, after


def only(before: dict, after: dict) -> Change:
    (change,) = changes(before, after)
    return change


def the_agent(doc: dict, agent_id: str = "dev") -> dict:
    return next(agent for agent in doc["agents"] if agent["id"] == agent_id)


def the_action(doc: dict, tool: str = "github.create_pull_request") -> dict:
    return doc["actions"][tool]


def set_class(tool: str, value: str):
    return lambda doc: the_action(doc, tool).update({"class": value})


def set_caps(caps: list[dict]):
    return lambda doc: the_action(doc).update({"caps": caps})


def new_action(value: str):
    return lambda doc: doc["actions"].update({"files.read": {"class": value, "caps": [], "arguments": {}}})


def new_agent(tools: dict):
    return lambda doc: doc["agents"].append(
        {"id": "ops", "name": "Ops", "role": "", "reports_to": None, "model": "m1", "tools": tools}
    )


def drop(collection: str, key: str):
    return lambda doc: doc[collection].pop(key)


# (what is done, path, kind, widens): one row per rule of what widens, the direction that widens and the one that does not.
RULES = [
    pytest.param(
        lambda doc: the_agent(doc)["tools"]["analysis"].append("github.create_pull_request"),
        "agents[dev].tools[analysis]", "changed", True, id="a tool granted in a phase",
    ),
    pytest.param(
        lambda doc: the_agent(doc)["tools"]["delivery"].remove("github.get_issue"),
        "agents[dev].tools[delivery]", "changed", False, id="a tool taken away",
    ),
    pytest.param(
        lambda doc: the_agent(doc)["tools"].update({"extra": ["github.get_issue"]}),
        "agents[dev].tools[extra]", "added", True, id="a phase key added with tools",
    ),
    pytest.param(
        lambda doc: the_agent(doc)["tools"].update({"extra": []}),
        "agents[dev].tools[extra]", "added", False, id="a phase key added without tools",
    ),
    pytest.param(
        lambda doc: the_agent(doc)["tools"].pop("analysis"),
        "agents[dev].tools[analysis]", "removed", False, id="a phase key removed",
    ),
    pytest.param(new_agent({"analysis": ["github.get_issue"]}), "agents[ops]", "added", True, id="an agent added with a tool"),
    pytest.param(new_agent({"analysis": []}), "agents[ops]", "added", False, id="an agent added with no tool"),
    pytest.param(new_agent({}), "agents[ops]", "added", False, id="an agent added with no phase"),
    pytest.param(lambda doc: doc["agents"].pop(1), "agents[qa]", "removed", False, id="an agent removed"),
    pytest.param(new_action("free"), "actions[files.read]", "added", True, id="a free action added"),
    pytest.param(new_action("approval"), "actions[files.read]", "added", True, id="an action that asks approval added"),
    pytest.param(new_action("forbidden"), "actions[files.read]", "added", False, id="a forbidden action added"),
    pytest.param(drop("actions", "github.get_issue"), "actions[github.get_issue]", "removed", False, id="an action removed"),
    pytest.param(set_class("github.create_pull_request", "free"), "actions[github.create_pull_request].class", "changed", True, id="approval to free"),
    pytest.param(set_class("github.create_pull_request", "forbidden"), "actions[github.create_pull_request].class", "changed", False, id="approval to forbidden"),
    pytest.param(set_class("github.get_issue", "approval"), "actions[github.get_issue].class", "changed", False, id="free to approval"),
    pytest.param(set_class("github.get_issue", "forbidden"), "actions[github.get_issue].class", "changed", False, id="free to forbidden"),
    pytest.param(set_caps([{"max": 6, "per": "day"}]), "actions[github.create_pull_request].caps[day]", "changed", True, id="a cap raised"),
    pytest.param(set_caps([{"max": 4, "per": "day"}]), "actions[github.create_pull_request].caps[day]", "changed", False, id="a cap lowered"),
    pytest.param(set_caps([]), "actions[github.create_pull_request].caps[day]", "removed", True, id="the last cap removed"),
    pytest.param(
        set_caps([{"max": 5, "per": "day"}, {"max": 2, "per": "hour"}]),
        "actions[github.create_pull_request].caps[hour]", "added", False, id="a cap added",
    ),
    pytest.param(
        lambda doc: the_action(doc)["arguments"]["base"]["one_of"].append("develop"),
        "actions[github.create_pull_request].arguments[base].one_of", "changed", True, id="a value allowed",
    ),
    pytest.param(
        lambda doc: the_action(doc)["arguments"]["base"].update({"one_of": ["other"]}),
        "actions[github.create_pull_request].arguments[base].one_of", "changed", True, id="a value replaced by another",
    ),
    pytest.param(
        lambda doc: the_action(doc)["arguments"].pop("base"),
        "actions[github.create_pull_request].arguments[base]", "removed", True, id="an argument rule removed",
    ),
    pytest.param(
        lambda doc: the_action(doc)["arguments"].update({"title": {"one_of": ["x"]}}),
        "actions[github.create_pull_request].arguments[title]", "added", False, id="an argument rule added",
    ),
    pytest.param(
        lambda doc: doc["budget"].update({"monthly": 31}), "budget.monthly", "changed", True, id="the budget raised"
    ),
    pytest.param(
        lambda doc: doc["budget"].update({"monthly": 29.5}), "budget.monthly", "changed", False, id="the budget lowered"
    ),
    pytest.param(
        lambda doc: doc["budget"].update({"unknown_cost": "approval"}),
        "budget.unknown_cost", "changed", True, id="an unknown cost that asks instead of stopping",
    ),
    pytest.param(
        lambda doc: doc["extensions"].update({"files": "1.0.0"}), "extensions[files]", "added", True, id="an extension added"
    ),
    pytest.param(
        lambda doc: doc["extensions"].update({"github": "1.3.0"}), "extensions[github]", "changed", True, id="a version upgraded"
    ),
    pytest.param(
        lambda doc: doc["extensions"].update({"github": "1.1.0"}), "extensions[github]", "changed", True, id="a version changed back"
    ),
    pytest.param(
        lambda doc: doc["extensions"].pop("github"), "extensions[github]", "removed", False, id="an extension removed"
    ),
    pytest.param(
        lambda doc: doc["phases"][0].update({"plan_confirmation": False}),
        "phases[analysis].plan_confirmation", "changed", True, id="a plan no longer confirmed",
    ),
    pytest.param(
        lambda doc: doc["phases"][1].update({"plan_confirmation": True}),
        "phases[delivery].plan_confirmation", "changed", False, id="a plan confirmed",
    ),
]


@pytest.mark.parametrize("mutate, path, kind, widens", RULES)
def test_each_rule_of_what_widens(mutate, path, kind, widens):
    before, after = edit(mutate)
    change = only(before, after)
    assert (change.path, change.kind, change.widens) == (path, kind, widens)


def test_the_opposite_direction_of_a_widening_is_not_one():
    """A rule that widens when it goes one way narrows when it comes back."""
    for mutate in (set_class("github.create_pull_request", "free"), set_caps([{"max": 6, "per": "day"}]), new_action("free")):
        before, after = edit(mutate)
        assert only(before, after).widens and not only(after, before).widens


def test_the_opposite_of_removing_a_cap_does_not_widen():
    before, after = edit(set_caps([]))
    assert only(before, after).widens and not only(after, before).widens


def test_the_opposite_of_a_value_allowed_does_not_widen():
    before, after = edit(lambda doc: the_action(doc)["arguments"]["base"]["one_of"].append("develop"))
    assert only(before, after).widens and not only(after, before).widens


def test_the_opposite_of_a_plan_no_longer_confirmed_does_not_widen():
    before, after = edit(lambda doc: doc["phases"][0].update({"plan_confirmation": False}))
    assert only(before, after).widens and not only(after, before).widens


def test_the_opposite_of_removing_an_argument_rule_does_not_widen():
    before, after = edit(lambda doc: the_action(doc)["arguments"].pop("base"))
    assert only(before, after).widens and not only(after, before).widens


def test_the_opposite_of_a_budget_raised_does_not_widen():
    before, after = edit(lambda doc: doc["budget"].update({"monthly": 31, "unknown_cost": "approval"}))
    assert [change.widens for change in changes(before, after)] == [True, True]
    assert [change.widens for change in changes(after, before)] == [False, False]


def test_identical_documents_do_not_change():
    assert changes(document(), document()) == []


def reordered(value):
    """The keys and the collections of objects reversed; a list of values, which the canonical form sorts, is left."""
    if isinstance(value, dict):
        return {key: reordered(item) for key, item in reversed(value.items())}
    if isinstance(value, list) and all(isinstance(item, dict) for item in value):
        return [reordered(item) for item in reversed(value)]
    return value


def test_a_document_compared_with_itself_after_reordering_does_not_change():
    original = document()
    original["actions"]["github.create_pull_request"]["caps"].append({"max": 1, "per": "hour"})
    other = reordered(original)
    other["phases"], other["goals"] = original["phases"], original["goals"]
    assert changes(original, other) == [] and changes(other, original) == []


@pytest.mark.parametrize("collection, ids", [("phases", ["analysis", "delivery"]), ("goals", ["g1", "g2"])])
def test_a_new_order_of_phases_or_goals_is_a_change_of_the_collection(collection, ids):
    before = document()
    before["goals"].append({**before["goals"][0], "id": "g2"})
    after = copy.deepcopy(before)
    after[collection].reverse()
    assert only(before, after) == Change(collection, "changed", ids, ids[::-1], False)


def test_an_element_added_or_removed_does_not_change_the_order_of_the_others():
    before, after = edit(lambda doc: doc["phases"].insert(0, {"id": "review", "name": "Review", "plan_confirmation": True}))
    assert [change.path for change in changes(before, after)] == ["phases[review]"]
    assert [change.path for change in changes(after, before)] == ["phases[review]"]


def test_changes_are_sorted_by_path():
    before, after = edit(
        lambda doc: (
            doc.update({"mission": "Another"}),
            doc["budget"].update({"monthly": 40}),
            doc["extensions"].update({"files": "1.0.0"}),
            the_agent(doc).update({"role": "Builds"}),
        )
    )
    found = changes(before, after)
    assert [change.path for change in found] == ["agents[dev].role", "budget.monthly", "extensions[files]", "mission"]
    assert found == changes(before, after)


def test_an_element_that_appears_is_one_change_with_the_whole_element():
    before, after = edit(new_action("free"))
    change = only(before, after)
    assert change == Change(
        "actions[files.read]", "added", None, {"class": "free", "caps": [], "arguments": {}}, True
    )
    assert only(after, before) == Change(
        "actions[files.read]", "removed", {"class": "free", "caps": [], "arguments": {}}, None, False
    )


def test_a_cap_is_valued_by_its_maximum():
    before, after = edit(set_caps([{"max": 6, "per": "day"}]))
    assert only(before, after) == Change("actions[github.create_pull_request].caps[day]", "changed", 5, 6, True)


def test_an_element_on_both_sides_is_compared_field_by_field():
    before, after = edit(lambda doc: the_agent(doc).update({"role": "Builds", "reports_to": "qa"}))
    assert [(change.path, change.before, change.after, change.widens) for change in changes(before, after)] == [
        ("agents[dev].reports_to", None, "qa", False),
        ("agents[dev].role", "", "Builds", False),
    ]


def test_the_goals_are_compared_by_id_and_whole_where_they_are_a_value():
    def modify(doc):
        doc["goals"][0].update({"for": "all", "cadence": {"every": "week", "day": "mon"}, "target": {"max": 5}})
        doc["goals"].append(
            {
                "id": "g2", "title": "Calm", "description": "", "deadline": None, "target": None, "measure": None,
                "responsible": None, "for": "all", "cadence": {"every": "manual"}, "state": "paused",
            }
        )

    before, after = edit(modify)
    found = changes(before, after)
    assert [(change.path, change.kind, change.widens) for change in found] == [
        ("goals[g1].cadence", "changed", False),
        ("goals[g1].for", "changed", False),
        ("goals[g1].target", "changed", False),
        ("goals[g2]", "added", False),
    ]
    assert found[0].before == {"every": "manual"} and found[0].after == {"every": "week", "day": "mon"}


def test_the_phases_are_compared_by_id():
    before, after = edit(lambda doc: doc["phases"].append({"id": "review", "name": "Review", "plan_confirmation": False}))
    assert only(before, after).path == "phases[review]"
    before, after = edit(lambda doc: doc["phases"][0].update({"name": "Study"}))
    assert only(before, after) == Change("phases[analysis].name", "changed", "Analysis", "Study", False)


def test_a_value_that_is_equal_in_python_but_not_in_json_is_a_change():
    before, after = edit(lambda doc: the_action(doc)["arguments"]["base"].update({"one_of": [True]}))
    before["actions"]["github.create_pull_request"]["arguments"]["base"]["one_of"] = [1]
    change = only(before, after)
    assert (change.kind, change.widens) == ("changed", True)


def test_the_first_statute_adds_every_top_level_field():
    after = document()
    found = changes(None, after)
    assert [change.path for change in found] == sorted(after)
    assert all(change.kind == "added" and change.before is None for change in found)
    assert {change.path: change.after for change in found} == after
    assert {change.path for change in found if change.widens} == {"actions", "agents", "extensions"}


def test_a_first_statute_that_grants_nothing_widens_nothing():
    after = document()
    after.update({"extensions": {}, "agents": [], "actions": {}, "goals": []})
    assert not any(change.widens for change in changes(None, after))


def test_a_first_statute_whose_actions_are_all_forbidden_widens_nothing():
    after = document()
    after["actions"] = {"github.get_issue": {"class": "forbidden", "caps": [], "arguments": {}}}
    after["agents"], after["extensions"] = [], {}
    assert not any(change.widens for change in changes(None, after))
