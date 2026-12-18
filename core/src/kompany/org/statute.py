import hashlib
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, Table, delete, insert, select

from kompany.ledger.chain import canonical_json
from kompany.org.document import Agent, Goal, Statute, WeeklyCadence, canonical_number
from kompany.org.errors import ErrorCode, StatuteError, statute_errors
from kompany.storage.tables import (
    action_cap,
    action_rule,
    agent,
    argument_rule,
    goal,
    goal_audience,
    phase,
    policy,
    policy_extension,
    tool_grant,
)

PERIODS = ("hour", "day", "week", "month")
# A version no catalog has: an action of an extension that the statute does not pin is left to the foreign keys.
UNPINNED = ""


def write_statute(connection: Connection, organization_id: UUID, statute: Statute, version: int) -> None:
    """Replace the statute of the organization with the rows of `statute`, as version `version`.

    Nothing here commits. The foreign keys that are deferred are checked when the transaction ends, or when the caller
    asks for it.
    """
    depths = _depths(statute.agents)
    pinned = statute.extensions
    actions = [(_split(tool_id), item) for tool_id, item in statute.actions.items()]
    with statute_errors():
        connection.execute(delete(policy).where(policy.c.organization_id == organization_id))
        connection.execute(
            insert(policy).values(
                organization_id=organization_id,
                version=version,
                mission=statute.mission,
                budget_currency=statute.budget.currency,
                budget_monthly=statute.budget.monthly,
                unknown_cost=statute.budget.unknown_cost,
                approver=statute.approver,
            )
        )
        rows = {
            policy_extension: [{"extension": name, "version": pin} for name, pin in pinned.items()],
            phase: [
                {"id": item.id, "name": item.name, "position": position, "plan_confirmation": item.plan_confirmation}
                for position, item in enumerate(statute.phases)
            ],
            agent: [
                {
                    "id": item.id,
                    "name": item.name,
                    "role": item.role,
                    "model": item.model,
                    "parent_id": item.reports_to,
                    "depth": depths[item.id],
                    "parent_depth": None if item.reports_to is None else depths[item.id] - 1,
                }
                for item in statute.agents
            ],
            action_rule: [
                {
                    "extension": extension,
                    "version": pinned.get(extension, UNPINNED),
                    "tool": tool,
                    "class": item.class_,
                }
                for (extension, tool), item in actions
            ],
            action_cap: [
                {"extension": extension, "tool": tool, "period": cap.per, "max": cap.max}
                for (extension, tool), item in actions
                for cap in item.caps
            ],
            argument_rule: [
                {
                    "extension": extension,
                    "version": pinned.get(extension, UNPINNED),
                    "tool": tool,
                    "parameter": parameter,
                    "allowed": rule.one_of,
                }
                for (extension, tool), item in actions
                for parameter, rule in item.arguments.items()
            ],
            tool_grant: [
                {"agent_id": item.id, "phase_id": phase_id, "extension": extension, "tool": tool}
                for item in statute.agents
                for phase_id, tool_ids in item.tools.items()
                for extension, tool in map(_split, tool_ids)
            ],
            goal: [_goal_row(item, position) for position, item in enumerate(statute.goals)],
            goal_audience: [
                {"goal_id": item.id, "agent_id": member}
                for item in statute.goals
                if item.audience != "all"
                for member in item.audience
            ],
        }
        for table, table_rows in rows.items():
            if table_rows:
                connection.execute(insert(table), [{"organization_id": organization_id, **row} for row in table_rows])


def version_in_force(connection: Connection, organization_id: UUID) -> int | None:
    """The number of the version in force, or None when the organization has no statute."""
    return connection.execute(
        select(policy.c.version).where(policy.c.organization_id == organization_id)
    ).scalar_one_or_none()


def document_hash(document: dict[str, Any]) -> str:
    """The hash of a document in canonical form: what a proposal and the snapshot read back are compared by."""
    return hashlib.sha256(canonical_json(document).encode()).hexdigest()


def read_statute(connection: Connection, organization_id: UUID) -> dict[str, Any] | None:
    """The statute in force as a document in canonical form, or None when the organization has none.

    The canonical form is defined here: whatever order a document was written in, it reads back the same.
    """
    head = _rows(connection, policy, organization_id)
    if not head:
        return None
    grants: dict[str, dict[str, list[str]]] = {}
    for row in _rows(connection, tool_grant, organization_id):
        grants.setdefault(row["agent_id"], {}).setdefault(row["phase_id"], []).append(
            f"{row['extension']}.{row['tool']}"
        )
    caps: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for row in sorted(_rows(connection, action_cap, organization_id), key=lambda row: PERIODS.index(row["period"])):
        caps.setdefault((row["extension"], row["tool"]), []).append({"max": row["max"], "per": row["period"]})
    arguments: dict[tuple[str, str], dict[str, Any]] = {}
    for row in _rows(connection, argument_rule, organization_id):
        arguments.setdefault((row["extension"], row["tool"]), {})[row["parameter"]] = {"one_of": canonical_value(row["allowed"])}
    audiences: dict[str, list[str]] = {}
    for row in _rows(connection, goal_audience, organization_id):
        audiences.setdefault(row["goal_id"], []).append(row["agent_id"])

    settings = head[0]
    return {
        "schema": 1,
        "mission": settings["mission"],
        "extensions": {
            row["extension"]: row["version"] for row in _rows(connection, policy_extension, organization_id)
        },
        "phases": [
            {"id": row["id"], "name": row["name"], "plan_confirmation": row["plan_confirmation"]}
            for row in sorted(_rows(connection, phase, organization_id), key=lambda row: row["position"])
        ],
        "agents": [
            {
                "id": row["id"],
                "name": row["name"],
                "role": row["role"],
                "reports_to": row["parent_id"],
                "model": row["model"],
                "tools": {phase_id: sorted(tools) for phase_id, tools in grants.get(row["id"], {}).items()},
            }
            for row in sorted(_rows(connection, agent, organization_id), key=lambda row: row["id"])
        ],
        "actions": {
            f"{row['extension']}.{row['tool']}": {
                "class": row["class"],
                "caps": caps.get((row["extension"], row["tool"]), []),
                "arguments": arguments.get((row["extension"], row["tool"]), {}),
            }
            for row in _rows(connection, action_rule, organization_id)
        },
        "budget": {
            "currency": settings["budget_currency"],
            "monthly": canonical_value(settings["budget_monthly"]),
            "unknown_cost": settings["unknown_cost"],
        },
        "approver": settings["approver"],
        "goals": [
            _goal_document(row, audiences)
            for row in sorted(_rows(connection, goal, organization_id), key=lambda row: row["position"])
        ],
    }


def _rows(connection: Connection, table: Table, organization_id: UUID) -> list[Any]:
    return connection.execute(select(table).where(table.c.organization_id == organization_id)).mappings().all()


def _split(tool_id: str) -> tuple[str, str]:
    extension, _, tool = tool_id.partition(".")
    return extension, tool


def _depths(agents: list[Agent]) -> dict[str, int]:
    """The depth of each agent in the org chart, by walking up from it for at most as many steps as there are agents.

    A superior that is not in the document counts as a root, so the database's foreign key is the one that refuses it.
    """
    parents = {item.id: item.reports_to for item in agents}
    depths = {}
    for item in agents:
        depth, current = 0, item.id
        for _ in agents:
            parent = parents[current]
            if parent is None:
                break
            depth += 1
            if parent not in parents:
                break
            current = parent
        else:
            index = next(n for n, other in enumerate(agents) if other.id == current)
            raise StatuteError(ErrorCode.ORG_CHART_CYCLE, f"agent {current!r} is in a cycle of the org chart", path=f"agents[{index}]")
        depths[item.id] = depth
    return depths


def _goal_row(item: Goal, position: int) -> dict[str, Any]:
    measure_extension, measure_tool = _split(item.measure.tool) if item.measure else (None, None)
    return {
        "id": item.id,
        "position": position,
        "title": item.title,
        "description": item.description,
        "deadline": item.deadline,
        "target_kind": item.target and item.target.kind,
        "target_value": item.target and item.target.value,
        "for_all": item.audience == "all",
        "responsible_id": item.responsible,
        "measure_phase": item.measure and item.measure.phase,
        "measure_extension": measure_extension,
        "measure_tool": measure_tool,
        "cadence": item.cadence.every,
        "cadence_day": item.cadence.day if isinstance(item.cadence, WeeklyCadence) else None,
        "state": item.state,
    }


def _goal_document(row: Any, audiences: dict[str, list[str]]) -> dict[str, Any]:
    cadence = {"every": row["cadence"]} if row["cadence_day"] is None else {"every": row["cadence"], "day": row["cadence_day"]}
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "deadline": None if row["deadline"] is None else row["deadline"].isoformat(),
        "target": None if row["target_kind"] is None else {row["target_kind"]: canonical_value(row["target_value"])},
        "measure": None
        if row["measure_phase"] is None
        else {"phase": row["measure_phase"], "tool": f"{row['measure_extension']}.{row['measure_tool']}"},
        "responsible": row["responsible_id"],
        "for": "all" if row["for_all"] else sorted(audiences.get(row["id"], [])),
        "cadence": cadence,
        "state": row["state"],
    }


def canonical_value(value: Any) -> Any:
    """Numbers in one form: a whole number is an int, any other a float, wherever it sits in the value."""
    if isinstance(value, Decimal):
        return canonical_number(value)
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, list):
        return [canonical_value(item) for item in value]
    if isinstance(value, dict):
        return {key: canonical_value(item) for key, item in value.items()}
    return value
