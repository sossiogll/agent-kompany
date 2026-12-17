import json
from decimal import Decimal
from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from kompany.catalog import ToolDeclaration, register_version

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)
ORG = UUID("00000000-0000-4000-8000-000000000001")
CHECK, FOREIGN_KEY, UNIQUE = "23514", "23503", "23505"
STATUTE_TABLES = (
    "policy", "policy_extension", "phase", "agent", "action_rule", "action_cap", "argument_rule", "tool_grant", "goal",
    "goal_audience",
)

READ = ToolDeclaration("read", "", {"type": "object", "properties": {"path": {}, "depth": {}}})
WRITE = ToolDeclaration("write", "", {"type": "object", "properties": {"path": {}, "data": {}}})
LIST = ToolDeclaration("list", "", {"type": "object", "properties": {"path": {}}})
DELETE = ToolDeclaration("delete", "", {"type": "object", "properties": {"path": {}}})
READ_WITHOUT_PATH = ToolDeclaration("read", "", {"type": "object", "properties": {"depth": {}}})
CATALOG = (
    ("files", "1.0.0", [READ, WRITE, LIST]),
    ("files", "1.1.0", [READ, WRITE, LIST, DELETE]),
    ("files", "1.2.0", [READ_WITHOUT_PATH, WRITE, LIST]),
    ("files", "2.0.0", [READ]),
    ("other", "1.0.0", [READ]),
)

DEFAULTS = {
    "agent": {"role": "", "model": "model-a", "depth": 0},
    "phase": {"plan_confirmation": False},
    "goal": {"description": "", "for_all": True, "cadence": "manual", "state": "active"},
    "policy_extension": {"extension": "files", "version": "1.0.0"},
    "action_rule": {"extension": "files", "version": "1.0.0", "class": "free"},
    "action_cap": {"extension": "files", "period": "day", "max": 1},
    "argument_rule": {"extension": "files", "version": "1.0.0", "allowed": ["x"]},
    "tool_grant": {"extension": "files"},
}


def row(table: str, **values):
    """An INSERT of one row; the organization and the columns every row needs are filled in."""
    values = {**DEFAULTS.get(table, {}), **values}
    if table != "organization":
        values.setdefault("organization_id", ORG)
    if table in ("agent", "phase"):
        values.setdefault("name", values["id"])
    if table == "goal":
        values.setdefault("title", values["id"])
    if "allowed" in values:
        values["allowed"] = json.dumps(values["allowed"])
    marks = [f"CAST(:{column} AS jsonb)" if column == "allowed" else f":{column}" for column in values]
    return f"INSERT INTO kompany.{table} ({', '.join(values)}) VALUES ({', '.join(marks)})", values


def run(engine, *statements) -> None:
    """The statements in one transaction; the constraints that are deferred are checked when it commits."""
    with engine.begin() as connection:
        for statement in statements:
            sql, params = (statement, {}) if isinstance(statement, str) else statement
            connection.execute(text(sql), {"org": ORG, **params})


def refused(engine, *statements, sqlstate: str) -> None:
    with pytest.raises(DBAPIError) as error:
        run(engine, *statements)
    assert error.value.orig.sqlstate == sqlstate


def scalar(engine, sql: str, **params):
    with engine.connect() as connection:
        return connection.execute(text(sql), {"org": ORG, **params}).scalar_one()


def policy_row(**values):
    values = {
        "organization_id": ORG, "version": 1, "mission": "Keep the files tidy", "budget_currency": "EUR",
        "budget_monthly": 100, "unknown_cost": "stop", "approver": "owner", **values,
    }
    return row("policy", **values)


def statute_rows():
    return [
        row("organization", id=ORG, name="Acme", created_at=NOW),
        policy_row(),
        row("policy_extension"),
        row("phase", id="build", position=0),
        row("phase", id="run", position=1),
        row("agent", id="boss"),
        row("agent", id="lead", parent_id="boss", depth=1, parent_depth=0),
        row("agent", id="worker", parent_id="lead", depth=2, parent_depth=1),
        row("agent", id="scout", parent_id="lead", depth=2, parent_depth=1),
        row("agent", id="peer"),
        row("agent", id="mid", parent_id="peer", depth=1, parent_depth=0),
        row("agent", id="edge", parent_id="mid", depth=2, parent_depth=1),
        row("action_rule", tool="read"),
        row("action_rule", tool="write", **{"class": "approval"}),
        row("action_cap", tool="read"),
        row("argument_rule", tool="read", parameter="path", allowed=["a", "b"]),
        row("tool_grant", agent_id="worker", phase_id="build", tool="read"),
        row("tool_grant", agent_id="worker", phase_id="build", tool="write"),
        row(
            "goal", id="measured", position=0, for_all=False, responsible_id="worker", measure_phase="build",
            measure_extension="files", measure_tool="read", target_kind="min", target_value=5, cadence="week",
            cadence_day="mon",
        ),
        row("goal", id="everyone", position=1),
        row("goal_audience", goal_id="measured", agent_id="worker"),
        row("goal_audience", goal_id="measured", agent_id="scout"),
    ]


@pytest.fixture
def statute(engine):
    """A valid statute for one organization, over a catalog of a few versions."""
    with engine.begin() as connection:
        for extension, version, tools in CATALOG:
            register_version(connection, extension, version, tools, NOW)
    run(engine, *statute_rows())
    return engine


def count(engine, table: str) -> int:
    return scalar(engine, f"SELECT count(*) FROM kompany.{table}")


def test_the_valid_statute_is_accepted(statute):
    assert {table: count(statute, table) for table in STATUTE_TABLES} == {
        "policy": 1, "policy_extension": 1, "phase": 2, "agent": 7, "action_rule": 2, "action_cap": 1,
        "argument_rule": 1, "tool_grant": 2, "goal": 2, "goal_audience": 2,
    }


# Rows and values the constraints of one table refuse, each next to the row they accept.

VALID_ROWS = [
    ("phase", {"id": "ship", "position": 5}),
    ("agent", {"id": "newbie"}),
    ("action_rule", {"tool": "list", "class": "forbidden"}),
    ("action_cap", {"tool": "read", "period": "week", "max": 3}),
    ("argument_rule", {"tool": "read", "parameter": "depth", "allowed": [1, "two", None]}),
    ("goal", {"id": "plain", "position": 5}),
    ("goal", {
        "id": "weekly", "position": 5, "responsible_id": "worker", "measure_phase": "build", "measure_extension": "files",
        "measure_tool": "read", "target_kind": "max", "target_value": 3, "cadence": "week", "cadence_day": "sun",
    }),
]


@pytest.mark.parametrize(("table", "values"), VALID_ROWS, ids=[f"{t}-{i}" for i, (t, _) in enumerate(VALID_ROWS)])
def test_a_valid_row_is_accepted(statute, table, values):
    before = count(statute, table)
    run(statute, row(table, **values))
    assert count(statute, table) == before + 1


def long(character: str, length: int) -> str:
    return character * length


WEEKLY = {"cadence": "week", "cadence_day": "mon", "responsible_id": "worker"}
MEASURE = {"measure_phase": "build", "measure_extension": "files", "measure_tool": "read"}
BAD_ID = ("A", "1a", "a_b", "a b", "", long("a", 32))
BAD_ROWS = [
    *[("phase", {"id": bad, "position": 5}) for bad in BAD_ID],
    *[("agent", {"id": bad}) for bad in BAD_ID],
    *[("goal", {"id": bad, "position": 5}) for bad in BAD_ID],
    ("phase", {"id": "ship", "position": -1}),
    ("phase", {"id": "ship", "position": 5, "name": ""}),
    ("phase", {"id": "ship", "position": 5, "name": long("n", 121)}),
    ("agent", {"id": "newbie", "name": ""}),
    ("agent", {"id": "newbie", "role": long("r", 4001)}),
    *[("agent", {"id": "newbie", "model": bad}) for bad in ("Model", "-m", "m-", "m b", "", long("m", 254))],
    ("agent", {"id": "newbie", "depth": -1}),
    ("agent", {"id": "newbie", "depth": 1}),
    ("agent", {"id": "newbie", "parent_id": "boss", "depth": 1}),
    ("agent", {"id": "newbie", "parent_id": "boss", "depth": 3, "parent_depth": 0}),
    ("agent", {"id": "newbie", "depth": 1, "parent_depth": 0}),
    ("action_rule", {"tool": "list", "class": "allowed"}),
    ("action_cap", {"tool": "read", "period": "week", "max": 0}),
    ("action_cap", {"tool": "read", "period": "year", "max": 3}),
    ("argument_rule", {"tool": "read", "parameter": "depth", "allowed": []}),
    ("argument_rule", {"tool": "read", "parameter": "depth", "allowed": {"a": 1}}),
    ("argument_rule", {"tool": "read", "parameter": "depth", "allowed": "a"}),
    ("argument_rule", {"tool": "read", "parameter": "depth", "allowed": list(range(257))}),
    ("goal", {"id": "plain", "position": 12}),
    ("goal", {"id": "plain", "position": 5, "title": ""}),
    ("goal", {"id": "plain", "position": 5, "description": long("d", 1001)}),
    ("goal", {"id": "plain", "position": 5, "state": "done"}),
    ("goal", {"id": "plain", "position": 5, "cadence": "daily"}),
    ("goal", {"id": "plain", "position": 5, "target_kind": "min", "target_value": 1}),
    ("goal", {"id": "plain", "position": 5, "responsible_id": "worker", **MEASURE, "target_kind": "min"}),
    ("goal", {"id": "plain", "position": 5, "responsible_id": "worker", **MEASURE, "target_kind": "avg", "target_value": 1}),
    ("goal", {"id": "plain", "position": 5, "responsible_id": "worker", **MEASURE, "target_value": 1}),
    ("goal", {"id": "plain", "position": 5, **MEASURE}),
    ("goal", {"id": "plain", "position": 5, "responsible_id": "worker", "measure_phase": "build"}),
    ("goal", {"id": "plain", "position": 5, **{**WEEKLY, "cadence_day": None}}),
    ("goal", {"id": "plain", "position": 5, **{**WEEKLY, "cadence_day": "someday"}}),
    ("goal", {"id": "plain", "position": 5, "cadence_day": "mon"}),
    ("goal", {"id": "plain", "position": 5, **{**WEEKLY, "responsible_id": None}}),
]


@pytest.mark.parametrize(("table", "values"), BAD_ROWS, ids=[f"{t}-{i}" for i, (t, _) in enumerate(BAD_ROWS)])
def test_a_row_that_breaks_a_check_is_refused(statute, table, values):
    refused(statute, row(table, **values), sqlstate=CHECK)
    assert count(statute, table) == {"phase": 2, "agent": 7, "action_rule": 2, "action_cap": 1, "argument_rule": 1, "goal": 2}[table]


def test_the_longest_names_and_ids_are_accepted(statute):
    run(
        statute,
        row("phase", id=long("a", 31), position=5, name=long("n", 120)),
        row("agent", id=long("a", 31), model=long("m", 253), role=long("r", 4000)),
        row("goal", id="plain", position=5, title=long("t", 120), description=long("d", 1000)),
        row("argument_rule", tool="read", parameter="depth", allowed=list(range(256))),
    )


POLICY_VALID = {"version": 2, "mission": "", "budget_currency": "USD", "budget_monthly": "0.01", "unknown_cost": "approval"}
POLICY_BAD = [
    ("version", 0), ("mission", long("m", 4001)), ("budget_currency", "eur"), ("budget_currency", "EURO"),
    ("budget_currency", "EU"), ("budget_currency", ""), ("budget_monthly", 0), ("budget_monthly", -1),
    ("unknown_cost", "ignore"), ("approver", "admin"),
]


def test_valid_policy_values_are_accepted(statute):
    run(statute, ("UPDATE kompany.policy SET version = :version, mission = :mission, budget_currency = :budget_currency, "
                  "budget_monthly = :budget_monthly, unknown_cost = :unknown_cost", POLICY_VALID))
    assert scalar(statute, "SELECT budget_monthly FROM kompany.policy") == Decimal("0.01")


@pytest.mark.parametrize(("column", "value"), POLICY_BAD)
def test_a_policy_value_that_breaks_a_check_is_refused(statute, column, value):
    refused(statute, (f"UPDATE kompany.policy SET {column} = :value", {"value": value}), sqlstate=CHECK)


@pytest.mark.parametrize("name", ["", long("n", 121)])
def test_an_organization_name_out_of_bounds_is_refused(statute, name):
    run(statute, row("organization", id=UUID(int=2), name="Beta", created_at=NOW))
    refused(statute, row("organization", id=UUID(int=3), name=name, created_at=NOW), sqlstate=CHECK)


def test_a_second_policy_for_an_organization_is_refused(statute):
    refused(statute, policy_row(), sqlstate=UNIQUE)


# The org chart

def depths(engine) -> dict[str, int]:
    with engine.connect() as connection:
        return dict(connection.execute(text("SELECT id, depth FROM kompany.agent")).all())


def test_an_agent_under_an_existing_one_is_accepted(statute):
    run(statute, row("agent", id="newbie", parent_id="scout", depth=3, parent_depth=2))
    assert depths(statute)["newbie"] == 3


@pytest.mark.parametrize(
    "statements",
    [
        ["UPDATE kompany.agent SET parent_id = 'lead', parent_depth = 1, depth = 2 WHERE id = 'boss'"],
        [
            "UPDATE kompany.agent SET parent_id = 'lead', parent_depth = 1, depth = 2 WHERE id = 'boss'",
            "UPDATE kompany.agent SET parent_depth = 2, depth = 3 WHERE id = 'lead'",
        ],
        ["UPDATE kompany.agent SET parent_id = 'peer', parent_depth = 0, depth = 1 WHERE id = 'peer'"],
    ],
    ids=["two-agents", "two-agents-and-depths-adjusted", "its-own-parent"],
)
def test_a_cycle_is_refused(statute, statements):
    refused(statute, *statements, sqlstate=FOREIGN_KEY)


def test_an_agent_that_is_its_own_parent_is_refused(statute):
    refused(statute, row("agent", id="self", parent_id="self", depth=1, parent_depth=0), sqlstate=FOREIGN_KEY)


def test_a_parent_depth_that_is_not_the_parents_depth_is_refused(statute):
    refused(statute, row("agent", id="newbie", parent_id="lead", depth=3, parent_depth=2), sqlstate=FOREIGN_KEY)
    refused(statute, row("agent", id="newbie", parent_id="missing", depth=1, parent_depth=0), sqlstate=FOREIGN_KEY)


def test_an_agent_that_has_subordinates_cannot_be_deleted(statute):
    refused(statute, "DELETE FROM kompany.agent WHERE id = 'lead'", sqlstate=FOREIGN_KEY)
    run(statute, "DELETE FROM kompany.agent WHERE id = 'edge'")
    assert "edge" not in depths(statute)


def test_a_subtree_is_deleted_in_one_transaction(statute):
    run(statute, "DELETE FROM kompany.agent WHERE id = 'edge'", "DELETE FROM kompany.agent WHERE id = 'mid'")
    assert "mid" not in depths(statute)


def test_agent_names_differ_by_more_than_case(statute):
    run(statute, row("agent", id="other", name="Other"))
    refused(statute, row("agent", id="again", name="WORKER"), sqlstate=UNIQUE)
    refused(statute, row("agent", id="same", name="worker"), sqlstate=UNIQUE)


def test_the_same_agent_name_in_another_organization_is_accepted(statute):
    run(statute, row("organization", id=UUID(int=2), name="Beta", created_at=NOW),
        policy_row(organization_id=UUID(int=2)), row("agent", id="worker", organization_id=UUID(int=2)))


MOVE_LEAD_UNDER_EDGE = """
    WITH RECURSIVE moved(id, parent_id, new_depth, new_parent_depth) AS (
        SELECT agent.id, parent.id, parent.depth + 1, parent.depth
        FROM kompany.agent AS agent, kompany.agent AS parent
        WHERE agent.organization_id = :org AND agent.id = 'lead' AND parent.organization_id = :org AND parent.id = 'edge'
        UNION ALL
        SELECT child.id, child.parent_id, moved.new_depth + 1, moved.new_depth
        FROM kompany.agent AS child JOIN moved ON child.organization_id = :org AND child.parent_id = moved.id
    )
    UPDATE kompany.agent
    SET parent_id = moved.parent_id, depth = moved.new_depth, parent_depth = moved.new_parent_depth
    FROM moved WHERE agent.organization_id = :org AND agent.id = moved.id
"""


def test_a_subtree_moves_with_one_recursive_update(statute):
    run(statute, MOVE_LEAD_UNDER_EDGE)
    assert depths(statute) == {
        "boss": 0, "peer": 0, "mid": 1, "edge": 2, "lead": 3, "worker": 4, "scout": 4,
    }


def test_moving_only_the_head_of_a_subtree_is_refused(statute):
    refused(
        statute,
        "UPDATE kompany.agent SET parent_id = 'edge', parent_depth = 2, depth = 3 WHERE id = 'lead'",
        sqlstate=FOREIGN_KEY,
    )


# Phases

def test_two_phases_swap_places_in_one_transaction(statute):
    run(statute, "UPDATE kompany.phase SET position = 1 - position")
    assert scalar(statute, "SELECT position FROM kompany.phase WHERE id = 'build'") == 1


def test_two_phases_in_the_same_position_are_refused(statute):
    refused(statute, row("phase", id="ship", position=1), sqlstate=UNIQUE)
    refused(statute, "UPDATE kompany.phase SET position = 0", sqlstate=UNIQUE)


# Rules, grants and the catalog

def test_a_grant_is_accepted_before_or_after_its_rule_in_the_transaction(statute):
    run(statute, row("tool_grant", agent_id="scout", phase_id="run", tool="list"), row("action_rule", tool="list"))
    run(
        statute,
        row("policy_extension", extension="other"),
        row("action_rule", extension="other", version="1.0.0", tool="read"),
        row("tool_grant", agent_id="scout", phase_id="run", extension="other", tool="read"),
    )


def test_a_grant_whose_tool_has_no_rule_is_refused(statute):
    refused(statute, row("tool_grant", agent_id="scout", phase_id="run", tool="list"), sqlstate=FOREIGN_KEY)


def test_an_action_rule_that_is_granted_cannot_be_deleted(statute):
    refused(statute, "DELETE FROM kompany.action_rule WHERE tool = 'write'", sqlstate=FOREIGN_KEY)
    run(
        statute,
        "DELETE FROM kompany.tool_grant WHERE tool = 'write'",
        "DELETE FROM kompany.action_rule WHERE tool = 'write'",
    )
    assert count(statute, "action_rule") == 1


def test_deleting_a_rule_deletes_its_caps_and_argument_rules(statute):
    run(statute, "DELETE FROM kompany.tool_grant WHERE tool = 'read'", "DELETE FROM kompany.goal WHERE id = 'measured'",
        "DELETE FROM kompany.action_rule WHERE tool = 'read'")
    assert (count(statute, "action_cap"), count(statute, "argument_rule")) == (0, 0)


def test_an_action_rule_for_a_tool_absent_from_the_pinned_version_is_refused(statute):
    run(statute, row("action_rule", tool="list"))
    refused(statute, row("action_rule", tool="delete"), sqlstate=FOREIGN_KEY)


def test_an_action_rule_for_an_extension_the_statute_does_not_pin_is_refused(statute):
    refused(statute, row("action_rule", extension="other", version="1.0.0", tool="read"), sqlstate=FOREIGN_KEY)
    run(statute, row("policy_extension", extension="other"), row("action_rule", extension="other", version="1.0.0", tool="read"))


def test_an_action_rule_with_another_version_than_the_pin_is_refused(statute):
    refused(statute, row("action_rule", tool="list", version="1.1.0"), sqlstate=FOREIGN_KEY)


def test_pinning_a_version_that_is_not_in_the_catalog_is_refused(statute):
    refused(statute, row("policy_extension", extension="other", version="9.9.9"), sqlstate=FOREIGN_KEY)
    run(statute, row("policy_extension", extension="other"))


def test_repinning_to_a_version_with_every_ruled_tool_carries_the_rules_along(statute):
    run(statute, "UPDATE kompany.policy_extension SET version = '1.1.0' WHERE extension = 'files'")
    assert scalar(statute, "SELECT count(*) FROM kompany.action_rule WHERE version = '1.1.0'") == 2
    assert scalar(statute, "SELECT count(*) FROM kompany.argument_rule WHERE version = '1.1.0'") == 1
    run(statute, row("action_rule", tool="delete", version="1.1.0"))


@pytest.mark.parametrize("version", ["2.0.0", "1.2.0"], ids=["tool-missing", "parameter-missing"])
def test_repinning_to_a_version_that_lacks_a_ruled_tool_or_parameter_is_refused(statute, version):
    refused(
        statute,
        ("UPDATE kompany.policy_extension SET version = :version WHERE extension = 'files'", {"version": version}),
        sqlstate=FOREIGN_KEY,
    )
    assert scalar(statute, "SELECT version FROM kompany.policy_extension") == "1.0.0"


def test_a_catalog_version_that_a_statute_pins_cannot_be_deleted(statute):
    refused(statute, "DELETE FROM kompany.extension_version WHERE extension = 'files' AND version = '1.0.0'", sqlstate=FOREIGN_KEY)
    run(statute, "DELETE FROM kompany.extension_version WHERE extension = 'files' AND version = '1.1.0'")


def test_an_argument_rule_on_a_parameter_the_tool_lacks_is_refused(statute):
    refused(statute, row("argument_rule", tool="read", parameter="data"), sqlstate=FOREIGN_KEY)
    run(statute, row("argument_rule", tool="read", parameter="depth"))


def test_an_argument_rule_needs_a_rule_for_its_tool(statute):
    refused(statute, row("argument_rule", tool="list", parameter="path"), sqlstate=FOREIGN_KEY)
    run(statute, row("action_rule", tool="list"), row("argument_rule", tool="list", parameter="path"))


def test_a_cap_needs_a_rule_for_its_tool(statute):
    refused(statute, row("action_cap", tool="list"), sqlstate=FOREIGN_KEY)
    run(statute, row("action_rule", tool="list"), row("action_cap", tool="list"))


def test_a_cap_period_is_unique_per_tool(statute):
    refused(statute, row("action_cap", tool="read"), sqlstate=UNIQUE)


# Goals

def test_a_goal_measured_with_a_tool_the_responsible_has_in_that_phase_is_accepted(statute):
    run(statute, row("goal", id="again", position=5, responsible_id="worker", **MEASURE))


@pytest.mark.parametrize(
    "values",
    [
        {"responsible_id": "worker", **{**MEASURE, "measure_phase": "run"}},
        {"responsible_id": "worker", **{**MEASURE, "measure_tool": "list"}},
        {"responsible_id": "scout", **MEASURE},
    ],
    ids=["other-phase", "other-tool", "other-agent"],
)
def test_a_goal_measured_with_a_tool_the_responsible_lacks_is_refused(statute, values):
    refused(statute, row("goal", id="again", position=5, **values), sqlstate=FOREIGN_KEY)


def test_the_grant_a_goal_measures_with_cannot_be_deleted(statute):
    refused(statute, "DELETE FROM kompany.tool_grant WHERE tool = 'read'", sqlstate=FOREIGN_KEY)
    run(statute, "DELETE FROM kompany.tool_grant WHERE tool = 'write'")


def test_the_responsible_cannot_be_deleted_while_a_goal_has_them(statute):
    refused(statute, "DELETE FROM kompany.agent WHERE id = 'worker'", sqlstate=FOREIGN_KEY)


def test_a_responsible_in_the_audience_is_accepted_and_one_outside_it_is_refused(statute):
    refused(statute, row("goal", id="narrow", position=5, for_all=False, responsible_id="lead"), sqlstate=FOREIGN_KEY)
    run(
        statute,
        row("goal", id="narrow", position=5, for_all=False, responsible_id="lead"),
        row("goal_audience", goal_id="narrow", agent_id="lead"),
    )


def test_a_goal_for_all_accepts_any_responsible(statute):
    run(statute, row("goal", id="wide", position=5, for_all=True, responsible_id="lead"))


def test_a_goal_without_a_responsible_needs_no_audience(statute):
    run(statute, row("goal", id="open", position=5, for_all=False))


def test_the_audience_cannot_lose_the_responsible(statute):
    refused(statute, "DELETE FROM kompany.goal_audience WHERE agent_id = 'worker'", sqlstate=FOREIGN_KEY)
    run(statute, "DELETE FROM kompany.goal_audience WHERE agent_id = 'scout'")


def test_changing_the_responsible_needs_the_new_one_in_the_audience(statute):
    refused(statute, "UPDATE kompany.goal SET responsible_id = 'lead', measure_phase = NULL, measure_extension = NULL, "
                     "measure_tool = NULL, target_kind = NULL, target_value = NULL WHERE id = 'measured'", sqlstate=FOREIGN_KEY)
    run(statute, "UPDATE kompany.goal SET responsible_id = 'scout', measure_phase = NULL, measure_extension = NULL, "
                 "measure_tool = NULL, target_kind = NULL, target_value = NULL WHERE id = 'measured'")


def test_audience_rows_for_a_goal_that_is_for_all_are_refused(statute):
    refused(statute, row("goal_audience", goal_id="everyone", agent_id="scout"), sqlstate=FOREIGN_KEY)
    refused(statute, row("goal_audience", goal_id="everyone", agent_id="scout", for_all=True), sqlstate=CHECK)
    run(statute, row("goal", id="narrow", position=5, for_all=False), row("goal_audience", goal_id="narrow", agent_id="scout"))


def test_a_goal_cannot_become_for_all_while_it_has_an_audience(statute):
    refused(statute, "UPDATE kompany.goal SET for_all = true WHERE id = 'measured'", sqlstate=FOREIGN_KEY)
    run(statute, "DELETE FROM kompany.goal_audience", "UPDATE kompany.goal SET for_all = true WHERE id = 'measured'")


def test_deleting_a_goal_deletes_its_audience(statute):
    run(statute, "DELETE FROM kompany.goal WHERE id = 'measured'")
    assert count(statute, "goal_audience") == 0


def test_the_audience_must_be_agents_of_the_organization(statute):
    refused(statute, row("goal_audience", goal_id="measured", agent_id="ghost"), sqlstate=FOREIGN_KEY)


def test_twelve_goals_are_accepted_and_a_thirteenth_is_refused(statute):
    run(statute, *[row("goal", id=f"g{position}", position=position) for position in range(2, 12)])
    assert count(statute, "goal") == 12
    refused(statute, row("goal", id="g12", position=12), sqlstate=CHECK)
    refused(statute, row("goal", id="g12", position=11), sqlstate=UNIQUE)
    assert count(statute, "goal") == 12


def test_goals_swap_places_in_one_transaction(statute):
    run(statute, "UPDATE kompany.goal SET position = 1 - position")
    assert scalar(statute, "SELECT position FROM kompany.goal WHERE id = 'measured'") == 1


# The organization owns its statute

def test_deleting_the_organization_deletes_the_whole_statute_and_leaves_the_catalog(statute):
    catalog = {t: count(statute, t) for t in ("extension_version", "catalog_tool", "catalog_tool_parameter")}
    assert all(count(statute, table) > 0 for table in STATUTE_TABLES)
    run(statute, "DELETE FROM kompany.organization WHERE id = :org")
    assert {table: count(statute, table) for table in STATUTE_TABLES} == dict.fromkeys(STATUTE_TABLES, 0)
    assert {t: count(statute, t) for t in catalog} == catalog


def test_deleting_one_organization_leaves_another(statute):
    other = UUID(int=2)
    run(statute, row("organization", id=other, name="Beta", created_at=NOW), policy_row(organization_id=other),
        row("agent", id="solo", organization_id=other))
    run(statute, "DELETE FROM kompany.organization WHERE id = :org")
    assert count(statute, "agent") == 1


def test_a_statute_table_without_a_policy_is_refused(statute):
    refused(statute, row("phase", id="ship", position=5, organization_id=UUID(int=9)), sqlstate=FOREIGN_KEY)
    refused(statute, policy_row(organization_id=UUID(int=9)), sqlstate=FOREIGN_KEY)
