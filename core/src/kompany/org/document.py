"""The statute document, schema 1: its shape, as typed values.

Only the shape is checked here. Every rule on a value (lengths, patterns, enums, references, uniqueness, the org
chart) is the database's, through the constraints of the statute tables: a rule written twice would end up different.
The exceptions are the ones the database would not refuse but change in silence.
"""
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from kompany.ledger.chain import canonical_json
from kompany.storage.text import contains_nul
from kompany.org.errors import ErrorCode, StatuteError

SCHEMA = 1
MAX_DOCUMENT_BYTES = 262144
# NUMERIC(12, 2) holds 10 digits before the point and 2 after.
MAX_MONTHLY = Decimal(10) ** 10
MONTHLY_DECIMALS = 2
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


@dataclass(frozen=True)
class ToolId:
    extension: str
    tool: str

    def __str__(self) -> str:
        return f"{self.extension}.{self.tool}"


@dataclass(frozen=True)
class Phase:
    id: str
    name: str
    plan_confirmation: bool


@dataclass(frozen=True)
class Agent:
    """`tools` maps a phase id to the tools the agent has in that phase."""

    id: str
    name: str
    role: str
    reports_to: str | None
    model: str
    tools: Mapping[str, tuple[ToolId, ...]]


@dataclass(frozen=True)
class Cap:
    max: int
    per: str


@dataclass(frozen=True)
class ArgumentRule:
    parameter: str
    one_of: tuple[Any, ...]


@dataclass(frozen=True)
class Action:
    tool: ToolId
    class_: str
    caps: tuple[Cap, ...]
    arguments: tuple[ArgumentRule, ...]


@dataclass(frozen=True)
class Budget:
    currency: str
    monthly: Decimal
    unknown_cost: str


@dataclass(frozen=True)
class Target:
    kind: str
    value: Decimal


@dataclass(frozen=True)
class Measure:
    phase: str
    tool: ToolId


@dataclass(frozen=True)
class Cadence:
    every: str
    day: str | None


@dataclass(frozen=True)
class Goal:
    """`audience` is None for a goal that is for all the agents."""

    id: str
    title: str
    description: str
    deadline: date | None
    target: Target | None
    measure: Measure | None
    responsible: str | None
    audience: tuple[str, ...] | None
    cadence: Cadence
    state: str


@dataclass(frozen=True)
class Statute:
    mission: str
    extensions: Mapping[str, str]
    phases: tuple[Phase, ...]
    agents: tuple[Agent, ...]
    actions: tuple[Action, ...]
    budget: Budget
    approver: str
    goals: tuple[Goal, ...]


def parse_document(document: Any) -> Statute:
    """The typed statute of a document already parsed from JSON; nothing is returned unless the shape is right."""
    if not isinstance(document, dict):
        raise _invalid("", "the document must be an object")
    _check_json_and_size(document)
    if "schema" in document and not (type(document["schema"]) is int and document["schema"] == SCHEMA):
        raise StatuteError(ErrorCode.UNSUPPORTED_SCHEMA, f"only schema {SCHEMA} is supported", path="schema")
    root = _object(
        document, "", ("schema", "mission", "extensions", "phases", "agents", "actions", "budget", "approver", "goals")
    )
    return Statute(
        mission=_string(root["mission"], "mission"),
        extensions=_extensions(root["extensions"]),
        phases=tuple(_phase(item, f"phases[{n}]") for n, item in enumerate(_list(root["phases"], "phases"))),
        agents=tuple(_agent(item, f"agents[{n}]") for n, item in enumerate(_list(root["agents"], "agents"))),
        actions=tuple(
            _action(tool_id, item, "actions") for tool_id, item in _mapping(root["actions"], "actions").items()
        ),
        budget=_budget(root["budget"]),
        approver=_string(root["approver"], "approver"),
        goals=tuple(_goal(item, f"goals[{n}]") for n, item in enumerate(_list(root["goals"], "goals"))),
    )


def _check_json_and_size(document: dict) -> None:
    try:
        size = len(canonical_json(document).encode())
    except (TypeError, ValueError, RecursionError):
        raise _invalid("", "the document must contain only JSON values") from None
    if contains_nul(document):
        raise _invalid("", "the document must not contain NUL characters")
    if size > MAX_DOCUMENT_BYTES:
        raise StatuteError(ErrorCode.DOCUMENT_TOO_LARGE, f"the document must be at most {MAX_DOCUMENT_BYTES} bytes")


def _extensions(value: Any) -> dict[str, str]:
    return {name: _string(version, f"extensions.{name}") for name, version in _mapping(value, "extensions").items()}


def _phase(value: Any, path: str) -> Phase:
    item = _object(value, path, ("id", "name", "plan_confirmation"))
    return Phase(
        _string(item["id"], f"{path}.id"),
        _string(item["name"], f"{path}.name"),
        _boolean(item["plan_confirmation"], f"{path}.plan_confirmation"),
    )


def _agent(value: Any, path: str) -> Agent:
    item = _object(value, path, ("id", "name", "role", "reports_to", "model", "tools"))
    reports_to = item["reports_to"]
    tools = {
        phase: tuple(
            _tool_id(tool, f"{path}.tools.{phase}[{n}]")
            for n, tool in enumerate(_list(tool_ids, f"{path}.tools.{phase}"))
        )
        for phase, tool_ids in _mapping(item["tools"], f"{path}.tools").items()
    }
    return Agent(
        _string(item["id"], f"{path}.id"),
        _string(item["name"], f"{path}.name"),
        _string(item["role"], f"{path}.role"),
        None if reports_to is None else _string(reports_to, f"{path}.reports_to"),
        _string(item["model"], f"{path}.model"),
        tools,
    )


def _action(tool_id: str, value: Any, parent: str) -> Action:
    path = f"{parent}.{tool_id}"
    item = _object(value, path, ("class",), ("caps", "arguments"))
    caps = tuple(
        _cap(cap, f"{path}.caps[{n}]") for n, cap in enumerate(_list(item.get("caps", []), f"{path}.caps"))
    )
    arguments = tuple(
        _argument(parameter, rule, f"{path}.arguments.{parameter}")
        for parameter, rule in _mapping(item.get("arguments", {}), f"{path}.arguments").items()
    )
    return Action(_tool_id(tool_id, path), _string(item["class"], f"{path}.class"), caps, arguments)


def _cap(value: Any, path: str) -> Cap:
    item = _object(value, path, ("max", "per"))
    return Cap(_integer(item["max"], f"{path}.max"), _string(item["per"], f"{path}.per"))


def _argument(parameter: str, value: Any, path: str) -> ArgumentRule:
    item = _object(value, path, ("one_of",))
    return ArgumentRule(parameter, tuple(_list(item["one_of"], f"{path}.one_of")))


def _budget(value: Any) -> Budget:
    item = _object(value, "budget", ("currency", "monthly", "unknown_cost"))
    return Budget(
        _string(item["currency"], "budget.currency"),
        _monthly(item["monthly"], "budget.monthly"),
        _string(item["unknown_cost"], "budget.unknown_cost"),
    )


def _monthly(value: Any, path: str) -> Decimal:
    """NUMERIC(12, 2) would round a third decimal or overflow without saying so, so this is checked here."""
    amount = _decimal(_number(value, path))
    if amount.as_tuple().exponent < -MONTHLY_DECIMALS or abs(amount) >= MAX_MONTHLY:
        raise _invalid(path, f"must have at most {MONTHLY_DECIMALS} decimals and be below {MAX_MONTHLY}")
    return amount


def _goal(value: Any, path: str) -> Goal:
    item = _object(
        value,
        path,
        ("id", "title", "for", "cadence", "state"),
        ("description", "deadline", "target", "measure", "responsible"),
    )
    responsible = item.get("responsible")
    return Goal(
        id=_string(item["id"], f"{path}.id"),
        title=_string(item["title"], f"{path}.title"),
        description=_string(item.get("description", ""), f"{path}.description"),
        deadline=_deadline(item.get("deadline"), f"{path}.deadline"),
        target=_target(item.get("target"), f"{path}.target"),
        measure=_measure(item.get("measure"), f"{path}.measure"),
        responsible=None if responsible is None else _string(responsible, f"{path}.responsible"),
        audience=_audience(item["for"], f"{path}.for"),
        cadence=_cadence(item["cadence"], f"{path}.cadence"),
        state=_string(item["state"], f"{path}.state"),
    )


def _deadline(value: Any, path: str) -> date | None:
    if value is None:
        return None
    text = _string(value, path)
    try:
        if DATE.fullmatch(text):
            return date.fromisoformat(text)
    except ValueError:
        pass
    raise _invalid(path, "must be a real date written YYYY-MM-DD")


def _target(value: Any, path: str) -> Target | None:
    if value is None:
        return None
    if not isinstance(value, dict) or len(value) != 1 or not value.keys() <= {"min", "max"}:
        raise _invalid(path, "must be null or an object with exactly one of min and max")
    kind, amount = next(iter(value.items()))
    return Target(kind, _decimal(_number(amount, f"{path}.{kind}")))


def _measure(value: Any, path: str) -> Measure | None:
    if value is None:
        return None
    item = _object(value, path, ("phase", "tool"))
    return Measure(_string(item["phase"], f"{path}.phase"), _tool_id(item["tool"], f"{path}.tool"))


def _audience(value: Any, path: str) -> tuple[str, ...] | None:
    if value == "all":
        return None
    if not isinstance(value, list):
        raise _invalid(path, 'must be "all" or a list of agent ids')
    return tuple(_string(agent, f"{path}[{n}]") for n, agent in enumerate(value))


def _cadence(value: Any, path: str) -> Cadence:
    every = value.get("every") if isinstance(value, dict) else None
    if every == "manual":
        _object(value, path, ("every",))
        return Cadence("manual", None)
    if every == "week":
        item = _object(value, path, ("every", "day"))
        return Cadence("week", _string(item["day"], f"{path}.day"))
    raise _invalid(
        f"{path}.every" if isinstance(value, dict) else path, 'must be "manual" or "week", the second with a day'
    )


def _tool_id(value: Any, path: str) -> ToolId:
    text = _string(value, path)
    extension, dot, tool = text.partition(".")
    if not dot or not extension or not tool:
        raise _invalid(path, "must be <extension>.<tool>")
    return ToolId(extension, tool)


def _object(value: Any, path: str, required: Sequence[str], optional: Sequence[str] = ()) -> dict:
    """The object itself, once its keys are exactly the required ones and some of the optional ones."""
    item = _mapping(value, path)
    for key in item:
        if key not in required and key not in optional:
            raise _invalid(_join(path, key), "is not a known key")
    for key in required:
        if key not in item:
            raise _invalid(_join(path, key), "is required")
    return item


def _mapping(value: Any, path: str) -> dict:
    if not isinstance(value, dict):
        raise _invalid(path, "must be an object")
    return value


def _list(value: Any, path: str) -> list:
    if not isinstance(value, list):
        raise _invalid(path, "must be a list")
    return value


def _string(value: Any, path: str) -> str:
    if not isinstance(value, str):
        raise _invalid(path, "must be a string")
    return value


def _boolean(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        raise _invalid(path, "must be true or false")
    return value


def _integer(value: Any, path: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise _invalid(path, "must be an integer")
    return value


def _number(value: Any, path: str) -> int | float:
    """A finite float: the document was already checked to hold only JSON values, which have no NaN or infinity."""
    if not isinstance(value, int | float) or isinstance(value, bool):
        raise _invalid(path, "must be a number")
    return value


def _decimal(value: int | float) -> Decimal:
    """Exact: a float is taken by the digits it prints, not by its binary expansion."""
    return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)


def _join(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def _invalid(path: str, reason: str) -> StatuteError:
    return StatuteError(ErrorCode.INVALID_DOCUMENT, f"{path} {reason}" if path else reason, path=path)
