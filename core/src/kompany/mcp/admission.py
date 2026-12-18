"""Whether a call may go through, decided on the statute that is approved now.

A call must pass two things: the tool is in the revision of the session (what the model was shown) and the statute
approved today still grants it. A restriction therefore applies at once, to sessions already open, while a widening
reaches only the sessions born after it. Class, caps and arguments are always those of the approved statute.

Every decision writes one row of `tool_call`, admitted or refused, in the transaction the caller provides: the lock, the
count of the caps and the insert are one unit, so two calls at the same time cannot both take the last place of a cap.
The arguments themselves are never stored nor logged, only their hash.
"""
import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from jsonschema.exceptions import best_match
from referencing.exceptions import Unresolvable
from sqlalchemy import Connection, func, insert, select, text

from kompany.catalog import exposed_name, input_validator, tool_id
from kompany.ledger.chain import canonical_json
from kompany.mcp.errors import AdmissionCode
from kompany.org import canonical_value
from kompany.storage.tables import (
    action_cap,
    action_rule,
    agent_revision,
    argument_rule,
    catalog_tool,
    tool_call,
    tool_grant,
)

# A moving window ending now, not a calendar period: the statute has no time zone, and a cap that reset all together at
# midnight would let a burst through twice around it.
WINDOWS = {
    "hour": timedelta(hours=1),
    "day": timedelta(hours=24),
    "week": timedelta(days=7),
    "month": timedelta(days=30),
}
# The first part of the lock key, so the locks of the caps meet neither the runs worker's (0x4B4F4D50) nor any other
# advisory lock of the database.
CAP_LOCK_CLASS = 0x4B4F4D54
# What is hashed for arguments that cannot be written as JSON, so the record still has a hash that says nothing.
UNSERIALIZABLE = "null"
# One message for a tool that does not exist and one that is not granted: the model learns nothing about the statute.
NOT_GRANTED = "the tool does not exist or is not granted"


@dataclass(frozen=True)
class Identity:
    """What kagent resolved for a session: the Agent, the revision the session is pinned to, and the session."""

    kagent_name: str
    revision: str
    session_id: str


@dataclass(frozen=True)
class Caller:
    """Who is calling, from the revision the core recorded: `tools` are the exposed names the revision offers."""

    organization_id: UUID
    agent_id: str
    phase_id: str
    revision: str
    tools: frozenset[str]


@dataclass(frozen=True)
class ListedTool:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class Decision:
    """The outcome of one call. An admitted one says what to run: the extension, its version and the tool."""

    admitted: bool
    code: AdmissionCode | None = None
    message: str = ""
    parameter: str | None = None
    period: str | None = None
    extension: str | None = None
    version: str | None = None
    tool: str | None = None


# What the approved statute grants: a grant, the class of its action and the catalog version the action pins.
GRANTED = tool_grant.join(
    action_rule,
    (action_rule.c.organization_id == tool_grant.c.organization_id)
    & (action_rule.c.extension == tool_grant.c.extension)
    & (action_rule.c.tool == tool_grant.c.tool),
).join(
    catalog_tool,
    (catalog_tool.c.extension == action_rule.c.extension)
    & (catalog_tool.c.version == action_rule.c.version)
    & (catalog_tool.c.name == action_rule.c.tool),
)


def identify(connection: Connection, identity: Identity) -> Caller | None:
    """The caller of a revision, or None when the core never recorded it.

    Several versions may have recorded the same revision (an unchanged Agent keeps it); they agree on who and what, and
    the latest is taken.
    """
    row = connection.execute(
        select(
            agent_revision.c.organization_id,
            agent_revision.c.agent_id,
            agent_revision.c.phase_id,
            agent_revision.c.tools,
        )
        .where(agent_revision.c.kagent_name == identity.kagent_name, agent_revision.c.revision == identity.revision)
        .order_by(agent_revision.c.version.desc())
        .limit(1)
    ).first()
    if row is None:
        return None
    return Caller(
        row.organization_id,
        row.agent_id,
        row.phase_id,
        identity.revision,
        frozenset(name for names in row.tools.values() for name in names),
    )


def list_tools(connection: Connection, caller: Caller) -> list[ListedTool]:
    """The tools of the revision that the approved statute still grants to the agent in its phase, free or on approval."""
    rows = connection.execute(
        select(tool_grant.c.extension, tool_grant.c.tool, catalog_tool.c.description, catalog_tool.c.input_schema)
        .select_from(GRANTED)
        .where(
            tool_grant.c.organization_id == caller.organization_id,
            tool_grant.c.agent_id == caller.agent_id,
            tool_grant.c.phase_id == caller.phase_id,
            action_rule.c["class"].in_(("free", "approval")),
        )
    )
    listed = [
        ListedTool(exposed_name(f"{row.extension}.{row.tool}"), row.description, row.input_schema) for row in rows
    ]
    return sorted((tool for tool in listed if tool.name in caller.tools), key=lambda tool: tool.name)


def admit(
    connection: Connection, caller: Caller, session_id: str, exposed: str, arguments: Any, now: datetime
) -> Decision:
    """Decide on a call and record the decision; a refusal is returned, not raised.

    The checks run in a fixed order and the first that fails decides, so a tool that is not granted is never told
    anything about its arguments. The caller provides the transaction.
    """
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    identifier = tool_id(exposed)
    extension, _, tool = (identifier or "").partition(".")
    if identifier is None or exposed not in caller.tools:
        decision = _refused(AdmissionCode.TOOL_NOT_GRANTED, NOT_GRANTED)
    else:
        decision = _decide(connection, caller, extension, tool, arguments, now)
    connection.execute(
        insert(tool_call).values(
            organization_id=caller.organization_id,
            agent_id=caller.agent_id,
            phase_id=caller.phase_id,
            session_id=session_id,
            revision=caller.revision,
            extension=extension or None,
            tool=tool or None,
            arguments_hash=_arguments_hash(arguments),
            admitted=decision.admitted,
            code=decision.code,
            called_at=now,
        )
    )
    return decision


def _decide(connection: Connection, caller: Caller, extension: str, tool: str, arguments: Any, now: datetime) -> Decision:
    granted = connection.execute(
        select(action_rule.c["class"].label("class_"), action_rule.c.version, catalog_tool.c.input_schema)
        .select_from(GRANTED)
        .where(
            tool_grant.c.organization_id == caller.organization_id,
            tool_grant.c.agent_id == caller.agent_id,
            tool_grant.c.phase_id == caller.phase_id,
            tool_grant.c.extension == extension,
            tool_grant.c.tool == tool,
        )
    ).first()
    if granted is None or granted.class_ == "forbidden":
        return _refused(AdmissionCode.TOOL_NOT_GRANTED, NOT_GRANTED)
    if granted.class_ == "approval":
        return _refused(AdmissionCode.APPROVAL_REQUIRED, "the tool needs an approval, which cannot be given yet")
    target = (caller.organization_id, extension, tool)
    if (invalid := _invalid_arguments(granted.input_schema, arguments)) is not None:
        return _refused(AdmissionCode.INVALID_ARGUMENTS, invalid)
    if (parameter := _argument_not_allowed(connection, target, arguments)) is not None:
        return _refused(
            AdmissionCode.ARGUMENT_NOT_ALLOWED, f"the argument {parameter!r} is not one of the allowed values", parameter=parameter
        )
    if (period := _cap_reached(connection, target, now)) is not None:
        return _refused(AdmissionCode.CAP_REACHED, f"the cap of this tool for the last {period} is reached", period=period)
    return Decision(True, extension=extension, version=granted.version, tool=tool)


def _refused(code: AdmissionCode, message: str, **details: str) -> Decision:
    return Decision(False, code, message, **details)


def _invalid_arguments(schema: dict[str, Any], arguments: Any) -> str | None:
    """Where the arguments differ from the schema, never what they hold: the message goes back to the model."""
    try:
        error = best_match(input_validator(schema).iter_errors(arguments))
    except (RecursionError, Unresolvable):
        # A schema that refers to itself without end, or arguments nested too deep: what cannot be checked is refused.
        return "the arguments cannot be checked against the input schema of the tool"
    if error is None:
        return None
    where = "/".join(map(str, error.absolute_path))
    return f"the arguments do not match {error.validator!r} in the input schema of the tool{f', at {where!r}' if where else ''}"


def _argument_not_allowed(connection: Connection, target: tuple[UUID, str, str], arguments: dict[str, Any]) -> str | None:
    organization_id, extension, tool = target
    rules = connection.execute(
        select(argument_rule.c.parameter, argument_rule.c.allowed)
        .where(
            argument_rule.c.organization_id == organization_id,
            argument_rule.c.extension == extension,
            argument_rule.c.tool == tool,
        )
        .order_by(argument_rule.c.parameter)
    )
    for rule in rules:
        allowed = {_canonical(value) for value in rule.allowed}
        if rule.parameter not in arguments or _canonical(arguments[rule.parameter]) not in allowed:
            return rule.parameter
    return None


def _cap_reached(connection: Connection, target: tuple[UUID, str, str], now: datetime) -> str | None:
    organization_id, extension, tool = target
    caps = connection.execute(
        select(action_cap.c.period, action_cap.c.max).where(
            action_cap.c.organization_id == organization_id, action_cap.c.extension == extension, action_cap.c.tool == tool
        )
    ).all()
    if not caps:
        return None
    # Held until the transaction ends, which is when the call is recorded: the next one counts it.
    connection.execute(
        text("SELECT pg_advisory_xact_lock(CAST(:class AS integer), hashtext(:key))"),
        {"class": CAP_LOCK_CLASS, "key": f"{organization_id}/{extension}/{tool}"},
    )
    for cap in sorted(caps, key=lambda each: list(WINDOWS).index(each.period)):
        count = connection.execute(
            select(func.count()).where(
                tool_call.c.organization_id == organization_id,
                tool_call.c.extension == extension,
                tool_call.c.tool == tool,
                tool_call.c.admitted,
                tool_call.c.called_at > now - WINDOWS[cap.period],
            )
        ).scalar_one()
        if count >= cap.max:
            return cap.period
    return None


def _canonical(value: Any) -> str | None:
    """The text two values are compared by: `true` and `1` differ, `2` and `2.0` do not, as in the statute."""
    try:
        return canonical_json(canonical_value(value))
    except (TypeError, ValueError, RecursionError):
        return None


def _arguments_hash(arguments: Any) -> str:
    """The hash of the canonical JSON of the arguments, whatever they are; of `null` when they cannot be written."""
    try:
        text_ = canonical_json(arguments)
        encoded = text_.encode()
    except (TypeError, ValueError, RecursionError):
        encoded = UNSERIALIZABLE.encode()
    return hashlib.sha256(encoded).hexdigest()
