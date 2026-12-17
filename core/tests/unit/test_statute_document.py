import json
from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from kompany.ledger.chain import canonical_json
from kompany.org import MAX_DOCUMENT_BYTES, ErrorCode, StatuteError, parse_document


def refused(document, code=ErrorCode.INVALID_DOCUMENT) -> StatuteError:
    with pytest.raises(StatuteError) as error:
        parse_document(document)
    assert error.value.code == code
    return error.value


def with_path(document: dict, path: list, value):
    """Set a nested value; the last element of `path` is the key to set, or removed when `value` is `...`."""
    target = document
    for step in path[:-1]:
        target = target[step]
    if value is ...:
        del target[path[-1]]
    else:
        target[path[-1]] = value
    return document


def test_a_minimal_document_parses(minimal):
    statute = parse_document(minimal)
    assert statute.mission == "Keep the files tidy"
    assert statute.budget.monthly == Decimal(30)
    assert statute.phases == statute.agents == statute.goals == []
    assert statute.actions == {}


def test_the_adr_example_parses(adr_example):
    statute = parse_document(adr_example)
    assert [phase.id for phase in statute.phases] == ["analysis", "delivery"]
    (dev,) = statute.agents
    assert dev.reports_to is None
    assert dev.tools["delivery"] == ["github.get_issue", "github.create_pull_request"]
    pull_request = statute.actions["github.create_pull_request"]
    assert pull_request.class_ == "approval"
    assert pull_request.caps[0].max == 5
    assert pull_request.arguments["repository"].one_of == ["sossiogll/agent-kompany"]
    (goal,) = statute.goals
    assert goal.target.kind == "max" and goal.target.value == Decimal(10)
    assert goal.audience == ["dev"] and goal.cadence.day == "mon"
    assert goal.description == "" and goal.deadline is None


def test_the_optional_keys_of_a_goal_are_read(minimal):
    minimal["goals"] = [
        {
            "id": "g", "title": "t", "description": "d", "deadline": "2026-12-31", "target": {"min": 2.5},
            "measure": None, "responsible": None, "for": "all", "cadence": {"every": "manual"}, "state": "active",
        }
    ]
    (goal,) = parse_document(minimal).goals
    assert (goal.description, goal.deadline, goal.audience) == ("d", date(2026, 12, 31), "all")
    assert (goal.target.kind, goal.target.value) == ("min", Decimal("2.5"))
    assert goal.cadence.every == "manual" and not hasattr(goal.cadence, "day")


def test_a_document_must_be_an_object():
    for document in ([], "text", 1, None):
        assert refused(document).path == ""


def test_the_document_must_hold_only_json_values(minimal):
    minimal["mission"] = object()
    assert refused(minimal).path == ""
    minimal["mission"] = "ok"
    minimal["actions"] = {"a.b": {"class": "free", "arguments": {"p": {"one_of": [float("nan")]}}}}
    assert refused(minimal).path == ""


@pytest.mark.parametrize("schema", [2, 0, "1", 1.0, True, None])
def test_another_schema_is_unsupported(minimal, schema):
    minimal["schema"] = schema
    error = refused(minimal, ErrorCode.UNSUPPORTED_SCHEMA)
    assert error.path == "schema"


def test_another_schema_is_unsupported_whatever_else_is_in_the_document():
    assert refused({"schema": 2, "other": 1}, ErrorCode.UNSUPPORTED_SCHEMA)


def test_a_missing_schema_is_a_missing_key(minimal):
    del minimal["schema"]
    assert refused(minimal).path == "schema"


@pytest.mark.parametrize(
    "path",
    [
        ["mission"], ["extensions"], ["phases"], ["agents"], ["actions"], ["budget"], ["approver"], ["goals"],
        ["budget", "currency"], ["budget", "monthly"], ["budget", "unknown_cost"],
    ],
)
def test_every_required_key_of_the_root_and_the_budget(minimal, path):
    with_path(minimal, path, ...)
    assert refused(minimal).path == ".".join(path)


NESTED = [
    ("phases[0].id", ["phases", 0, "id"]),
    ("phases[0].name", ["phases", 0, "name"]),
    ("phases[0].plan_confirmation", ["phases", 0, "plan_confirmation"]),
    ("agents[0].id", ["agents", 0, "id"]),
    ("agents[0].name", ["agents", 0, "name"]),
    ("agents[0].role", ["agents", 0, "role"]),
    ("agents[0].reports_to", ["agents", 0, "reports_to"]),
    ("agents[0].model", ["agents", 0, "model"]),
    ("agents[0].tools", ["agents", 0, "tools"]),
    ("actions.github.get_issue.class", ["actions", "github.get_issue", "class"]),
    ("actions.github.create_pull_request.caps[0].max", ["actions", "github.create_pull_request", "caps", 0, "max"]),
    ("actions.github.create_pull_request.caps[0].per", ["actions", "github.create_pull_request", "caps", 0, "per"]),
    (
        "actions.github.create_pull_request.arguments.repository.one_of",
        ["actions", "github.create_pull_request", "arguments", "repository", "one_of"],
    ),
    ("goals[0].id", ["goals", 0, "id"]),
    ("goals[0].title", ["goals", 0, "title"]),
    ("goals[0].for", ["goals", 0, "for"]),
    ("goals[0].cadence", ["goals", 0, "cadence"]),
    ("goals[0].state", ["goals", 0, "state"]),
    ("goals[0].measure.phase", ["goals", 0, "measure", "phase"]),
    ("goals[0].measure.tool", ["goals", 0, "measure", "tool"]),
    ("goals[0].cadence.every", ["goals", 0, "cadence", "every"]),
    ("goals[0].cadence.day", ["goals", 0, "cadence", "day"]),
]


@pytest.mark.parametrize("expected, path", NESTED)
def test_a_missing_required_key_names_its_path(adr_example, expected, path):
    with_path(adr_example, path, ...)
    assert refused(adr_example).path == expected


@pytest.mark.parametrize(
    "parent, expected",
    [
        ([], "extra"),
        (["phases", 0], "phases[0].extra"),
        (["agents", 0], "agents[0].extra"),
        (["actions", "github.get_issue"], "actions.github.get_issue.extra"),
        (
            ["actions", "github.create_pull_request", "caps", 0],
            "actions.github.create_pull_request.caps[0].extra",
        ),
        (
            ["actions", "github.create_pull_request", "arguments", "repository"],
            "actions.github.create_pull_request.arguments.repository.extra",
        ),
        (["budget"], "budget.extra"),
        (["goals", 0], "goals[0].extra"),
        (["goals", 0, "target"], "goals[0].target.extra"),
        (["goals", 0, "measure"], "goals[0].measure.extra"),
        (["goals", 0, "cadence"], "goals[0].cadence.extra"),
    ],
)
def test_an_unknown_key_is_refused_at_every_level(adr_example, parent, expected):
    target = adr_example
    for step in parent:
        target = target[step]
    target["extra"] = 1
    assert refused(adr_example).path == expected


def test_an_unknown_key_names_its_path(adr_example):
    adr_example["agents"][0]["colour"] = "red"
    assert refused(adr_example).path == "agents[0].colour"
    del adr_example["agents"][0]["colour"]
    adr_example["goals"][0]["cadence"]["extra"] = 1
    assert refused(adr_example).path == "goals[0].cadence.extra"


@pytest.mark.parametrize(
    "path, value, expected",
    [
        (["mission"], 1, "mission"),
        (["extensions"], [], "extensions"),
        (["extensions", "github"], 1, "extensions.github"),
        (["phases"], {}, "phases"),
        (["phases", 0], [], "phases[0]"),
        (["phases", 0, "id"], 1, "phases[0].id"),
        (["phases", 0, "plan_confirmation"], 1, "phases[0].plan_confirmation"),
        (["phases", 0, "plan_confirmation"], "true", "phases[0].plan_confirmation"),
        (["agents", 0, "reports_to"], 1, "agents[0].reports_to"),
        (["agents", 0, "tools"], [], "agents[0].tools"),
        (["agents", 0, "tools", "analysis"], "github.get_issue", "agents[0].tools.analysis"),
        (["agents", 0, "tools", "analysis", 1], 7, "agents[0].tools.analysis[1]"),
        (["actions"], [], "actions"),
        (["actions", "github.get_issue"], "free", "actions.github.get_issue"),
        (["actions", "github.get_issue", "class"], 1, "actions.github.get_issue.class"),
        (["actions", "github.create_pull_request", "caps"], {}, "actions.github.create_pull_request.caps"),
        (["actions", "github.create_pull_request", "caps", 0, "max"], "5", "actions.github.create_pull_request.caps[0].max"),
        (["actions", "github.create_pull_request", "caps", 0, "max"], 5.0, "actions.github.create_pull_request.caps[0].max"),
        (["actions", "github.create_pull_request", "caps", 0, "max"], True, "actions.github.create_pull_request.caps[0].max"),
        (["actions", "github.create_pull_request", "caps", 0, "per"], 1, "actions.github.create_pull_request.caps[0].per"),
        (
            ["actions", "github.create_pull_request", "arguments", "repository", "one_of"],
            "a",
            "actions.github.create_pull_request.arguments.repository.one_of",
        ),
        (["actions", "github.create_pull_request", "arguments"], [], "actions.github.create_pull_request.arguments"),
        (["budget", "currency"], 1, "budget.currency"),
        (["budget", "monthly"], "30", "budget.monthly"),
        (["budget", "monthly"], True, "budget.monthly"),
        (["budget", "monthly"], None, "budget.monthly"),
        (["approver"], None, "approver"),
        (["goals", 0, "title"], None, "goals[0].title"),
        (["goals", 0, "description"], 1, "goals[0].description"),
        (["goals", 0, "responsible"], 1, "goals[0].responsible"),
        (["goals", 0, "for"], "dev", "goals[0].for"),
        (["goals", 0, "for"], 1, "goals[0].for"),
        (["goals", 0, "for", 0], 1, "goals[0].for[0]"),
        (["goals", 0, "target"], 5, "goals[0].target"),
        (["goals", 0, "target"], {}, "goals[0].target"),
        (["goals", 0, "target"], {"min": 1, "max": 2}, "goals[0].target"),
        (["goals", 0, "target"], {"other": 1}, "goals[0].target.other"),
        (["goals", 0, "target"], {"max": "10"}, "goals[0].target.max"),
        (["goals", 0, "target"], {"max": True}, "goals[0].target.max"),
        (["goals", 0, "measure"], "x", "goals[0].measure"),
        (["goals", 0, "cadence"], "manual", "goals[0].cadence"),
        (["goals", 0, "cadence", "every"], "month", "goals[0].cadence.every"),
        (["goals", 0, "cadence", "every"], 1, "goals[0].cadence.every"),
        (["goals", 0, "cadence", "day"], 1, "goals[0].cadence.day"),
        (["goals", 0, "state"], 1, "goals[0].state"),
    ],
)
def test_a_value_of_the_wrong_type_names_its_path(adr_example, path, value, expected):
    with_path(adr_example, path, value)
    assert refused(adr_example).path == expected


def test_a_manual_cadence_takes_no_day(adr_example):
    adr_example["goals"][0]["cadence"] = {"every": "manual", "day": "mon"}
    assert refused(adr_example).path == "goals[0].cadence.day"
    adr_example["goals"][0]["cadence"] = {"every": "manual"}
    assert parse_document(adr_example).goals[0].cadence.every == "manual"


@pytest.mark.parametrize("tool_id", ["", "get_issue", ".get_issue", "github.", ".", "github.get.issue", "GitHub.get_issue"])
def test_a_tool_id_needs_an_extension_and_a_tool_around_a_dot(adr_example, tool_id):
    adr_example["agents"][0]["tools"]["analysis"][0] = tool_id
    assert refused(adr_example).path == "agents[0].tools.analysis[0]"


def test_every_place_that_names_a_tool_checks_the_id(adr_example):
    adr_example["actions"]["nodot"] = {"class": "free"}
    assert refused(adr_example).path == "actions.nodot"
    del adr_example["actions"]["nodot"]
    adr_example["goals"][0]["measure"]["tool"] = "nodot"
    assert refused(adr_example).path == "goals[0].measure.tool"


def test_a_tool_name_has_no_dot(minimal):
    minimal["actions"] = {"a.b.c": {"class": "free"}}
    assert refused(minimal).path == "actions.a.b.c"


@pytest.mark.parametrize("deadline", ["2026-12-31", "2028-02-29", None])
def test_a_real_date_is_a_deadline(adr_example, deadline):
    adr_example["goals"][0]["deadline"] = deadline
    assert parse_document(adr_example).goals[0].deadline == (date.fromisoformat(deadline) if deadline else None)


@pytest.mark.parametrize(
    "deadline", ["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-1", "20261231", "2026-12-31T00:00", "0000-01-01", "٢٠٢٦-١٢-٣١", 20261231, ""]
)
def test_anything_else_is_not_a_deadline(adr_example, deadline):
    adr_example["goals"][0]["deadline"] = deadline
    assert refused(adr_example).path == "goals[0].deadline"


@pytest.mark.parametrize("path", [["mission"], ["budget", "monthly"], ["goals", 0, "target", "max"]])
def test_a_bool_is_not_a_number(adr_example, path):
    with_path(adr_example, path, True)
    assert refused(adr_example)


@pytest.mark.parametrize("monthly", [30, 30.5, 0.01, 99999999.99, 9999999999.99, 1e9])
def test_a_budget_above_zero_with_at_most_two_decimals_below_ten_to_the_tenth_passes(minimal, monthly):
    minimal["budget"]["monthly"] = monthly
    assert parse_document(minimal).budget.monthly == Decimal(repr(monthly))


@pytest.mark.parametrize(
    "monthly", [0, 0.0, -5, 0.001, 30.123, 1 / 3, 0.1 + 0.2, 1e-5, 10**10, 10.0**10, 1e22, 10**30, -(10**10)]
)
def test_a_budget_that_is_not_positive_or_the_column_would_round_or_overflow_is_refused(minimal, monthly):
    minimal["budget"]["monthly"] = monthly
    assert refused(minimal).path == "budget.monthly"


def test_a_float_is_taken_by_its_printed_digits(minimal):
    minimal["budget"]["monthly"] = 0.29
    assert parse_document(minimal).budget.monthly == Decimal("0.29")


def padded(minimal, size: int) -> dict:
    """A valid document of exactly `size` bytes: the allowed values of a rule are the one place with room for it."""
    values = [""] * 256
    minimal["actions"] = {"a.b": {"class": "free", "arguments": {"p": {"one_of": values}}}}
    missing = size - len(canonical_json(minimal).encode())
    for n in range(256):
        values[n] = "x" * (missing // 256 + (n < missing % 256))
    assert len(canonical_json(minimal).encode()) == size
    return minimal


def test_a_document_at_the_byte_cap_parses(minimal):
    assert parse_document(padded(minimal, MAX_DOCUMENT_BYTES))


def test_a_document_over_the_byte_cap_is_too_large(minimal):
    refused(padded(minimal, MAX_DOCUMENT_BYTES + 1), ErrorCode.DOCUMENT_TOO_LARGE)


def test_the_cap_counts_bytes_not_characters(minimal):
    minimal["mission"] = "è" * (MAX_DOCUMENT_BYTES // 2)
    refused(minimal, ErrorCode.DOCUMENT_TOO_LARGE)


def test_the_example_is_what_json_gives_back(adr_example):
    assert parse_document(json.loads(json.dumps(adr_example))) == parse_document(adr_example)


def dotted(path: list) -> str:
    return "".join(f"[{step}]" if isinstance(step, int) else f".{step}" for step in path).lstrip(".")


@pytest.mark.parametrize(
    "path, valid, invalid",
    [
        (["mission"], "x" * 4000, "x" * 4001),
        (["budget", "currency"], "EUR", "eur"),
        (["budget", "currency"], "USD", "EURO"),
        (["budget", "unknown_cost"], "approval", "ask"),
        (["approver"], "owner", "anyone"),
        (["phases", 0, "id"], "a" + "b" * 30, "a" + "b" * 31),
        (["phases", 0, "name"], "n" * 120, "n" * 121),
        (["phases", 0, "name"], "n", ""),
        (["agents", 0, "id"], "dev", "Dev"),
        (["agents", 0, "id"], "a-1", "1a"),
        (["agents", 0, "id"], "a", "a_b"),
        (["agents", 0, "name"], "n" * 120, "n" * 121),
        (["agents", 0, "role"], "r" * 4000, "r" * 4001),
        (["agents", 0, "model"], "m", "-m"),
        (["agents", 0, "model"], "a" * 253, "a" * 254),
        (["agents", 0, "model"], "a.b-c", "a.b-"),
        (["actions", "github.get_issue", "class"], "forbidden", "maybe"),
        (["actions", "github.create_pull_request", "caps", 0, "max"], 2147483647, 2147483648),
        (["actions", "github.create_pull_request", "caps", 0, "max"], 1, 0),
        (["actions", "github.create_pull_request", "caps", 0, "per"], "month", "year"),
        (["actions", "github.create_pull_request", "arguments", "repository", "one_of"], ["a"] * 256, ["a"] * 257),
        (["actions", "github.create_pull_request", "arguments", "repository", "one_of"], [None], []),
        (["extensions", "github"], "A" + "b" * 63, "-1.0"),
        (["goals", 0, "id"], "g", "G"),
        (["goals", 0, "title"], "t" * 120, "t" * 121),
        (["goals", 0, "description"], "d" * 1000, "d" * 1001),
        (["goals", 0, "state"], "reached", "done"),
        (["goals", 0, "cadence", "day"], "sun", "sunday"),
    ],
)
def test_a_value_at_its_boundary_passes_and_beyond_it_is_refused(adr_example, path, valid, invalid):
    assert parse_document(with_path(adr_example, path, valid))
    assert refused(with_path(adr_example, path, invalid)).path == dotted(path)


def test_an_extension_name_and_its_tools_follow_their_patterns(adr_example):
    adr_example["extensions"] = {"Github": "1.2.0"}
    assert refused(adr_example).path == "extensions.Github"
    adr_example["extensions"] = {"github": "1.2.0"}
    adr_example["actions"]["github." + "t" * 65] = {"class": "free"}
    assert refused(adr_example).path.startswith("actions.github.")


def test_a_parameter_name_is_between_one_and_128_characters(adr_example):
    arguments = adr_example["actions"]["github.create_pull_request"]["arguments"]
    arguments["p" * 128] = {"one_of": [1]}
    assert parse_document(adr_example)
    del arguments["p" * 128]
    arguments["p" * 129] = {"one_of": [1]}
    assert refused(adr_example).path == "actions.github.create_pull_request.arguments." + "p" * 129


def test_an_allowed_value_is_any_json_value(adr_example):
    values = ["a", 1, 2.5, True, None, [1, [2]], {"x": {"y": None}}]
    adr_example["actions"]["github.create_pull_request"]["arguments"]["repository"]["one_of"] = values
    assert parse_document(adr_example).actions["github.create_pull_request"].arguments["repository"].one_of == values


def test_a_document_has_at_most_twelve_goals(adr_example):
    goal = adr_example["goals"][0]
    adr_example["goals"] = [{**goal, "id": f"g{n}"} for n in range(12)]
    assert len(parse_document(adr_example).goals) == 12
    adr_example["goals"].append({**goal, "id": "g12"})
    assert refused(adr_example).path == "goals"


@pytest.mark.parametrize("target", [{"min": 0}, {"max": -3.5}, {"min": 10**30}])
def test_a_target_is_one_finite_number(adr_example, target):
    adr_example["goals"][0]["target"] = target
    (kind, amount), = target.items()
    goal = parse_document(adr_example).goals[0]
    assert (goal.target.kind, goal.target.value) == (kind, Decimal(repr(amount)))


def test_a_target_set_to_null_is_not_a_target_of_a_kind(adr_example):
    adr_example["goals"][0]["target"] = {"max": None}
    assert refused(adr_example).path == "goals[0].target"


@pytest.mark.parametrize("audience", [[], ["dev", "dev"], "all"])
def test_an_audience_is_all_or_a_list_of_agent_ids(adr_example, audience):
    adr_example["goals"][0]["for"] = audience
    assert parse_document(adr_example).goals[0].audience == audience


def test_an_unknown_kind_of_cadence_is_refused_without_echoing_it(adr_example):
    adr_example["goals"][0]["cadence"]["every"] = "secret-kind"
    error = refused(adr_example)
    assert error.path == "goals[0].cadence.every" and "secret" not in str(error)
    del adr_example["goals"][0]["cadence"]["every"]
    assert refused(adr_example).path == "goals[0].cadence.every"


def test_a_refusal_does_not_echo_the_value(adr_example):
    adr_example["agents"][0]["id"] = "Secret-Value"
    adr_example["goals"][0]["deadline"] = "secret"
    assert "ecret" not in str(refused(adr_example))
    adr_example["agents"][0]["id"] = "dev"
    assert "ecret" not in str(refused(adr_example))


def test_the_models_are_frozen_and_serialize_by_alias(adr_example):
    statute = parse_document(adr_example)
    with pytest.raises(ValidationError):
        statute.agents[0].name = "other"
    assert statute.model_dump()["goals"][0]["for"] == ["dev"]
    assert statute.model_dump()["actions"]["github.get_issue"]["class"] == "free"
