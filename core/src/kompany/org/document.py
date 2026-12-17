"""The statute document, schema 1, as strict models.

These models are what a client may send and what the published contract shows. Every constraint the database also
holds is declared here with the same values, in the constants below, so that a document is refused before the
database is asked; the tests keep the two sides in agreement. The database stays the last guarantee: it alone checks
what needs the other rows (references, uniqueness, the org chart).
"""
import re
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    JsonValue,
    PlainSerializer,
    StringConstraints,
    ValidationError,
    WithJsonSchema,
    WrapValidator,
    model_validator,
)
from pydantic_core import ErrorDetails, PydanticCustomError

from kompany.ledger.chain import canonical_json
from kompany.org.errors import ErrorCode, StatuteError
from kompany.storage.text import contains_nul

SCHEMA = 1
MAX_DOCUMENT_BYTES = 262144

OBJECT_ID = r"^[a-z][a-z0-9-]{0,30}$"
MODEL_NAME = r"^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$"
EXTENSION = r"^[a-z][a-z0-9-]{0,62}$"
VERSION = r"^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$"
TOOL_ID = r"^[a-z][a-z0-9-]{0,62}\.[A-Za-z0-9_-]{1,64}$"
CURRENCY = r"^[A-Z]{3}$"
ISO_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

MAX_NAME_LENGTH = 120
MAX_ROLE_LENGTH = 4000
MAX_MISSION_LENGTH = 4000
MAX_DESCRIPTION_LENGTH = 1000
MAX_PARAMETER_LENGTH = 128
MAX_GOALS = 12
MAX_ALLOWED_VALUES = 256
MAX_CAP = 2147483647
# NUMERIC(12, 2) holds 10 digits before the point and 2 after.
MAX_MONTHLY = Decimal(10) ** 10
MONTHLY_DECIMALS = 2

ObjectId = Annotated[str, StringConstraints(pattern=OBJECT_ID)]
Name = Annotated[str, StringConstraints(min_length=1, max_length=MAX_NAME_LENGTH)]
ToolId = Annotated[str, StringConstraints(pattern=TOOL_ID)]


def _decimal(value: Any) -> Any:
    """A number as the exact decimal of the digits it was written with; a float is taken by what it prints.

    Anything else is left as it is, for the model to refuse.
    """
    if isinstance(value, bool) or not isinstance(value, int | float):
        return value
    return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)


def canonical_number(value: Decimal) -> int | float:
    """The canonical form of a number, as the statute reads it back: a whole number is an int, any other a float."""
    return int(value) if value == value.to_integral_value() else float(value)


Number = Annotated[
    Decimal,
    BeforeValidator(_decimal),
    PlainSerializer(canonical_number, return_type=int | float),
    WithJsonSchema({"type": "number"}),
]
Monthly = Annotated[
    Decimal,
    Field(gt=0, lt=MAX_MONTHLY, decimal_places=MONTHLY_DECIMALS),
    BeforeValidator(_decimal),
    PlainSerializer(canonical_number, return_type=int | float),
    WithJsonSchema({"type": "number", "exclusiveMinimum": 0, "exclusiveMaximum": int(MAX_MONTHLY)}),
]


def _iso_date(value: Any) -> Any:
    if isinstance(value, str) and ISO_DATE.fullmatch(value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise ValueError("must be a real date written YYYY-MM-DD")


Deadline = Annotated[
    date, BeforeValidator(_iso_date), WithJsonSchema({"type": "string", "format": "date"})
]


class Part(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, serialize_by_alias=True)


class Phase(Part):
    id: ObjectId
    name: Name
    plan_confirmation: bool


class Agent(Part):
    """`tools` maps a phase id to the tools the agent has in that phase."""

    id: ObjectId
    name: Name
    role: Annotated[str, StringConstraints(max_length=MAX_ROLE_LENGTH)]
    reports_to: ObjectId | None
    model: Annotated[str, StringConstraints(pattern=MODEL_NAME)]
    tools: dict[ObjectId, list[ToolId]]


class Cap(Part):
    max: Annotated[int, Field(ge=1, le=MAX_CAP)]
    per: Literal["hour", "day", "week", "month"]


class ArgumentRule(Part):
    one_of: Annotated[list[JsonValue], Field(min_length=1, max_length=MAX_ALLOWED_VALUES)]


class Action(Part):
    class_: Literal["free", "approval", "forbidden"] = Field(alias="class")
    caps: list[Cap] = []
    arguments: dict[Annotated[str, StringConstraints(min_length=1, max_length=MAX_PARAMETER_LENGTH)], ArgumentRule] = {}


class Budget(Part):
    currency: Annotated[str, StringConstraints(pattern=CURRENCY)]
    monthly: Monthly
    unknown_cost: Literal["stop", "approval"]


class Target(Part):
    """Exactly one of `min` and `max`, written as a number."""

    min: Number | None = Field(default=None, exclude_if=lambda value: value is None)
    max: Number | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def _exactly_one(self) -> "Target":
        if len(self.model_fields_set) != 1 or self.kind is None:
            raise ValueError("must be an object with exactly one of min and max, as a number")
        return self

    @property
    def kind(self) -> Literal["min", "max"] | None:
        return "min" if self.min is not None else "max" if self.max is not None else None

    @property
    def value(self) -> Decimal:
        return self.min if self.min is not None else self.max


class Measure(Part):
    phase: ObjectId
    tool: ToolId


class ManualCadence(Part):
    every: Literal["manual"]


class WeeklyCadence(Part):
    every: Literal["week"]
    day: Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def _all_or_agents(value: Any, handler: Any) -> Any:
    return value if isinstance(value, str) and value == "all" else handler(value)


# "all", or the agents the goal is for: a list as far as the validation of its items goes.
Audience = Annotated[
    list[ObjectId],
    WrapValidator(_all_or_agents, json_schema_input_type=Literal["all"] | list[ObjectId]),
    PlainSerializer(lambda value: value, return_type=Literal["all"] | list[ObjectId]),
]


class Goal(Part):
    id: ObjectId
    title: Name
    description: Annotated[str, StringConstraints(max_length=MAX_DESCRIPTION_LENGTH)] = ""
    deadline: Deadline | None = None
    target: Target | None = None
    measure: Measure | None = None
    responsible: ObjectId | None = None
    audience: Audience = Field(alias="for")
    cadence: Annotated[ManualCadence | WeeklyCadence, Field(discriminator="every")]
    state: Literal["active", "paused", "reached"]


class Statute(Part):
    schema_: Literal[1] = Field(alias="schema")
    mission: Annotated[str, StringConstraints(max_length=MAX_MISSION_LENGTH)]
    extensions: dict[Annotated[str, StringConstraints(pattern=EXTENSION)], Annotated[str, StringConstraints(pattern=VERSION)]]
    phases: list[Phase]
    agents: list[Agent]
    actions: dict[ToolId, Action]
    budget: Budget
    approver: Literal["owner"]
    goals: Annotated[list[Goal], Field(max_length=MAX_GOALS)]

    # What is checked before the fields: an object of JSON values only, without NUL, of bounded size, of a known schema.
    # Each failure has its own error type, which `statute_error` maps to a code; they come first because a document
    # that is not even readable must not be described field by field.
    @model_validator(mode="before")
    @classmethod
    def _readable(cls, raw: Any) -> Any:
        if isinstance(raw, Statute):
            return raw
        if not isinstance(raw, dict):
            raise PydanticCustomError("statute_not_object", "the document must be an object")
        try:
            size = len(canonical_json(raw).encode())
        except (TypeError, ValueError, RecursionError):
            raise PydanticCustomError("statute_not_json", "the document must contain only JSON values") from None
        if contains_nul(raw):
            raise PydanticCustomError("statute_nul", "the document must not contain NUL characters")
        if size > MAX_DOCUMENT_BYTES:
            raise PydanticCustomError("statute_too_large", f"the document must be at most {MAX_DOCUMENT_BYTES} bytes")
        if "schema" in raw and not (type(raw["schema"]) is int and raw["schema"] == SCHEMA):
            raise PydanticCustomError("statute_schema", f"only schema {SCHEMA} is supported")
        return raw


# The failures of `Statute._readable`: the code of each and where in the document it is.
READABILITY_ERRORS = {
    "statute_not_object": (ErrorCode.INVALID_DOCUMENT, ""),
    "statute_not_json": (ErrorCode.INVALID_DOCUMENT, ""),
    "statute_nul": (ErrorCode.INVALID_DOCUMENT, ""),
    "statute_too_large": (ErrorCode.DOCUMENT_TOO_LARGE, None),
    "statute_schema": (ErrorCode.UNSUPPORTED_SCHEMA, "schema"),
}


def parse_document(raw: Any) -> Statute:
    """The typed statute of a document already parsed from JSON; nothing is returned unless the document is valid."""
    try:
        return Statute.model_validate(raw)
    except ValidationError as error:
        # The input is not carried over: it may be anything, and a document can hold what must not be logged.
        raise statute_error(error.errors(include_input=False, include_url=False), raw) from None


def statute_error(errors: Sequence[ErrorDetails], document: Any) -> StatuteError:
    """The typed failure for the first of the errors of validating `document`, whose locations start at the document."""
    first = errors[0]
    if first["type"] in READABILITY_ERRORS:
        code, path = READABILITY_ERRORS[first["type"]]
        return StatuteError(code, first["msg"], path=path)
    path = _path(first["loc"], document)
    if first["type"] in ("union_tag_invalid", "union_tag_not_found"):
        return _invalid(_join(path, first["ctx"]["discriminator"].strip("'")), "is not one of the known kinds")
    return _invalid(path, first["msg"])


def _path(location: tuple[int | str, ...], document: Any) -> str:
    """The JSON path of an error: `agents[2].tools.analysis[0]`, with the keys of the document, not of the models.

    A union adds to the location the name of the branch that failed, which is not in the document; walking the
    document alongside tells it from a key, and the missing key of the last step stays.
    """
    path, node = "", document
    for step, part in enumerate(location):
        if isinstance(part, int):
            path, node = f"{path}[{part}]", node[part]
        elif isinstance(node, dict) and part in node:
            path, node = _join(path, part), node[part]
        elif step == len(location) - 1 and part != "[key]":
            path = _join(path, part)
    return path


def _join(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def _invalid(path: str, reason: str) -> StatuteError:
    return StatuteError(ErrorCode.INVALID_DOCUMENT, f"{path} {reason}" if path else reason, path=path)
