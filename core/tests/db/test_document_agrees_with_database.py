"""The models of the statute document and the database accept and refuse the same values.

Each case is one constrained field, at its boundary. The value inside is parsed and written; the value beyond is refused
by the parser, and, written with the models' validation skipped, refused by the database too. So neither side can
change alone.
"""
import copy
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import text
from support_manifest import register, tool

from kompany.catalog import ManifestTool
from kompany.org import ErrorCode, Statute, StatuteError, create_organization, parse_document, read_statute, write_statute
from kompany.org.document import (
    Action,
    Agent,
    ArgumentRule,
    Budget,
    Cap,
    Goal,
    ManualCadence,
    Measure,
    Phase,
    Target,
    WeeklyCadence,
)
from kompany.org.errors import statute_errors

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)
INVALID, MISSING = ErrorCode.INVALID_VALUE, ErrorCode.MISSING_REFERENCE


def document(extension="github", version="1.2.0", tool="get_issue", parameter="repository", agent="dev") -> dict:
    return {
        "schema": 1,
        "mission": "m",
        "extensions": {extension: version},
        "phases": [{"id": "plan", "name": "Plan", "plan_confirmation": False}],
        "agents": [{"id": agent, "name": "Dev", "role": "", "reports_to": None, "model": "m1", "tools": {}}],
        "actions": {
            f"{extension}.{tool}": {
                "class": "free",
                "caps": [{"max": 5, "per": "day"}],
                "arguments": {parameter: {"one_of": ["a"]}},
            }
        },
        "budget": {"currency": "EUR", "monthly": 10, "unknown_cost": "stop"},
        "approver": "owner",
        "goals": [
            {
                "id": "g", "title": "G", "for": [agent], "responsible": agent, "state": "active",
                "cadence": {"every": "week", "day": "mon"},
            }
        ],
    }


def edited(base: dict, path: list, value) -> dict:
    result = copy.deepcopy(base)
    target = result
    for step in path[:-1]:
        target = target[step]
    target[path[-1]] = value
    return result


def dotted(path: list) -> str:
    return "".join(f"[{step}]" if isinstance(step, int) else f".{step}" for step in path).lstrip(".")


def goals(count: int) -> list:
    return [{**document()["goals"][0], "id": f"g{n}"} for n in range(count)]


# (path in the document, the value inside the boundary, the value beyond it, what the database answers to the latter)
FIELDS = [
    (["mission"], "x" * 4000, "x" * 4001, INVALID),
    (["budget", "currency"], "EUR", "eur", INVALID),
    (["budget", "currency"], "USD", "EURO", INVALID),
    (["budget", "monthly"], 0.01, 0, INVALID),
    (["budget", "monthly"], 0.01, -1, INVALID),
    (["budget", "monthly"], 9999999999.99, 10**10, INVALID),
    (["budget", "unknown_cost"], "approval", "ask", INVALID),
    (["approver"], "owner", "anyone", INVALID),
    (["phases", 0, "id"], "a" + "b" * 30, "a" + "b" * 31, INVALID),
    (["phases", 0, "id"], "a-1", "Plan", INVALID),
    (["phases", 0, "id"], "a", "1a", INVALID),
    (["phases", 0, "name"], "n" * 120, "n" * 121, INVALID),
    (["phases", 0, "name"], "n", "", INVALID),
    (["agents", 0, "name"], "n" * 120, "n" * 121, INVALID),
    (["agents", 0, "name"], "n", "", INVALID),
    (["agents", 0, "role"], "r" * 4000, "r" * 4001, INVALID),
    (["agents", 0, "model"], "a" * 253, "a" * 254, INVALID),
    (["agents", 0, "model"], "a.b-c", "-a", INVALID),
    (["agents", 0, "model"], "a", "a.", INVALID),
    (["actions", "github.get_issue", "class"], "forbidden", "maybe", INVALID),
    (["actions", "github.get_issue", "caps", 0, "max"], 2147483647, 2147483648, INVALID),
    (["actions", "github.get_issue", "caps", 0, "max"], 1, 0, INVALID),
    (["actions", "github.get_issue", "caps", 0, "per"], "month", "year", INVALID),
    (["actions", "github.get_issue", "arguments", "repository", "one_of"], ["a"] * 256, ["a"] * 257, INVALID),
    (["actions", "github.get_issue", "arguments", "repository", "one_of"], [None], [], INVALID),
    (["goals"], goals(12), goals(13), INVALID),
    (["goals", 0, "id"], "a" + "b" * 30, "a" + "b" * 31, INVALID),
    (["goals", 0, "id"], "a-1", "G", INVALID),
    (["goals", 0, "title"], "t" * 120, "t" * 121, INVALID),
    (["goals", 0, "title"], "t", "", INVALID),
    (["goals", 0, "description"], "d" * 1000, "d" * 1001, INVALID),
    (["goals", 0, "state"], "reached", "done", INVALID),
    (["goals", 0, "cadence", "day"], "sun", "sunday", INVALID),
    (["goals", 0, "cadence", "every"], "week", "month", INVALID),
]

# The names the document gives, which other parts of it refer to. The agent is checked by the database where it is
# written; the names of an extension, a version, a tool and a parameter are checked by the catalog, so a policy that
# uses one the catalog cannot hold is refused for the missing reference. (names for `document`, for the one beyond the
# boundary, the path of the refusal, the database's answer)
LONG_PARAMETER = "p" * 128
# An extension and a tool accepted here are as long as the catalog can hold: it also limits the two together, to the 48
# characters of the name the model sees, so the length either could have alone is never reached.
NAMES = [
    ({"agent": "a" + "b" * 30}, {"agent": "a" + "b" * 31}, "agents[0].id", INVALID),
    ({"agent": "a-1"}, {"agent": "Dev"}, "agents[0].id", INVALID),
    ({"agent": "a"}, {"agent": "a_b"}, "agents[0].id", INVALID),
    ({"extension": "a" + "b" * 44, "tool": "t"}, {"extension": "a" + "b" * 63}, "extensions." + "a" + "b" * 63, MISSING),
    ({"extension": "a-1"}, {"extension": "Github"}, "extensions.Github", MISSING),
    ({"extension": "a"}, {"extension": "1a"}, "extensions.1a", MISSING),
    ({"version": "A" + "." * 63}, {"version": "A" + "." * 64}, "extensions.github", MISSING),
    ({"version": "0+-."}, {"version": "-1.0"}, "extensions.github", MISSING),
    ({"tool": "t" * 40}, {"tool": "t" * 65}, "actions.github." + "t" * 65, MISSING),
    ({"tool": "A_b-9"}, {"tool": "a.b"}, "actions.github.a.b", MISSING),
    ({"tool": "t"}, {"tool": ""}, "actions.github.", MISSING),
    ({"parameter": LONG_PARAMETER}, {"parameter": LONG_PARAMETER + "p"}, "actions.github.get_issue.arguments." + LONG_PARAMETER + "p", MISSING),
    ({"parameter": "p"}, {"parameter": ""}, "actions.github.get_issue.arguments.", MISSING),
]


def unvalidated(raw: dict) -> Statute:
    """The statute of a document with no validation at all: what the models would hold if they did not check."""

    def goal(item: dict) -> Goal:
        cadence = item["cadence"]
        kind = WeeklyCadence if "day" in cadence else ManualCadence
        target = item.get("target")
        measure = item.get("measure")
        return Goal.model_construct(
            **{
                **item,
                "deadline": date.fromisoformat(item["deadline"]) if item.get("deadline") else None,
                "target": Target.model_construct(**target) if target else None,
                "measure": Measure.model_construct(**measure) if measure else None,
                "cadence": kind.model_construct(**cadence),
            }
        )

    def action(item: dict) -> Action:
        return Action.model_construct(
            **{
                **item,
                "caps": [Cap.model_construct(**cap) for cap in item.get("caps", [])],
                "arguments": {
                    name: ArgumentRule.model_construct(**rule) for name, rule in item.get("arguments", {}).items()
                },
            }
        )

    return Statute.model_construct(
        **{
            **raw,
            "phases": [Phase.model_construct(**item) for item in raw["phases"]],
            "agents": [Agent.model_construct(**item) for item in raw["agents"]],
            "actions": {tool_id: action(item) for tool_id, item in raw["actions"].items()},
            "budget": Budget.model_construct(**raw["budget"]),
            "goals": [goal(item) for item in raw["goals"]],
        }
    )


@pytest.fixture
def org(engine):
    with engine.begin() as connection:
        return create_organization(connection, "Acme", NOW)


def register_catalog_of(engine, raw: dict) -> None:
    """The catalog holds what a document names, so that only the rules of the document are in question."""
    tools: dict[tuple[str, str], list[ManifestTool]] = {}
    for tool_id, item in raw["actions"].items():
        extension, _, name = tool_id.partition(".")
        schema = {"type": "object", "properties": {parameter: {} for parameter in item.get("arguments", {})}}
        tools.setdefault((extension, raw["extensions"][extension]), []).append(tool(name, "", schema))
    with engine.begin() as connection:
        for (extension, version), declared in tools.items():
            register(connection, extension, version, declared)


def written(engine, org, statute: Statute) -> None:
    with statute_errors(), engine.begin() as connection:
        write_statute(connection, org, statute, 1)


def refused_by_parser(raw: dict) -> StatuteError:
    with pytest.raises(StatuteError) as error:
        parse_document(raw)
    assert error.value.code == ErrorCode.INVALID_DOCUMENT
    return error.value


def check_agreement(engine, org, inside: dict, beyond: dict, path: str, database_code: ErrorCode) -> None:
    register_catalog_of(engine, inside)
    written(engine, org, parse_document(inside))
    assert refused_by_parser(beyond).path == path
    with pytest.raises(StatuteError) as error:
        written(engine, org, unvalidated(beyond))
    assert error.value.code == database_code
    with engine.connect() as connection:
        assert read_statute(connection, org) is not None


@pytest.mark.parametrize("path, inside, beyond, database_code", FIELDS)
def test_a_field_is_accepted_and_refused_alike(engine, org, path, inside, beyond, database_code):
    base = document()
    check_agreement(engine, org, edited(base, path, inside), edited(base, path, beyond), dotted(path), database_code)


@pytest.mark.parametrize("inside, beyond, path, database_code", NAMES)
def test_a_name_is_accepted_and_refused_alike(engine, org, inside, beyond, path, database_code):
    check_agreement(engine, org, document(**inside), document(**beyond), path, database_code)


def test_the_decimals_of_the_budget_are_the_models_alone(engine, org):
    """NUMERIC(12, 2) rounds a third decimal instead of refusing it, so only the model can."""
    assert refused_by_parser(edited(document(), ["budget", "monthly"], 0.123)).path == "budget.monthly"
    register_catalog_of(engine, document())
    written(engine, org, unvalidated(edited(document(), ["budget", "monthly"], Decimal("30.129"))))
    with engine.connect() as connection:
        assert read_statute(connection, org)["budget"]["monthly"] == 30.13


def test_a_target_the_models_refuse_is_not_a_database_rule(engine, org):
    """The database holds a kind and a value that are both there or both missing; which of the two is the models'."""
    base = document()
    for target in ({"min": 1, "max": 2}, {}, {"max": None}):
        assert refused_by_parser(edited(base, ["goals", 0, "target"], target)).path == "goals[0].target"
    assert refused_by_parser(edited(base, ["goals", 0, "target"], {"min": float("nan")})).path == ""
