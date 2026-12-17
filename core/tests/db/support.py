"""What the database tests share: documents to save, and readers of the tables and of the ledger."""
import copy
import hashlib
import json
from datetime import UTC, datetime

from sqlalchemy import text

from kompany.ledger.chain import canonical_json
from kompany.org import approve, propose

NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)


def rows(engine, sql: str) -> list:
    with engine.connect() as connection:
        return [tuple(row) for row in connection.execute(text(sql))]


def events(engine) -> list[tuple[str, dict]]:
    return [(kind, json.loads(data)) for kind, data in rows(engine, "SELECT kind, data FROM kompany.event ORDER BY seq")]


def policy_kinds(engine) -> list[str]:
    """The ledger entries that follow a version on its way to being in force."""
    return [kind for kind, _ in events(engine) if kind in ("org.policy_approved", "org.policy_in_force", "org.policy_rejected")]


def approve_next(engine, org, owner, document=None, now=NOW) -> int:
    """Propose `document` (a minimal one by default) and approve it; the version it becomes."""
    with engine.begin() as connection:
        proposal = propose(connection, org, document or minimal_with(), owner, "r", now)
        return approve(connection, org, proposal.number, owner, now).version


def document_hash(document: dict) -> str:
    return hashlib.sha256(canonical_json(document).encode()).hexdigest()



def canonical_adr(adr_example: dict) -> dict:
    expected = copy.deepcopy(adr_example)
    for agent in expected["agents"]:
        agent["tools"] = {phase: sorted(tools) for phase, tools in agent["tools"].items()}
    for action in expected["actions"].values():
        action.setdefault("caps", [])
        action.setdefault("arguments", {})
    expected["goals"][0].update({"description": "", "deadline": None})
    return expected


def rich() -> dict:
    return {
        "schema": 1,
        "mission": "Keep the files tidy",
        "extensions": {"github": "1.2.0", "files": "1.0.0"},
        "phases": [
            {"id": "plan", "name": "Plan", "plan_confirmation": True},
            {"id": "build", "name": "Build", "plan_confirmation": False},
            {"id": "ship", "name": "Ship", "plan_confirmation": False},
        ],
        "agents": [
            {"id": "worker", "name": "Worker", "role": "", "reports_to": "lead", "model": "m1", "tools": {}},
            {
                "id": "boss", "name": "Boss", "role": "Decides", "reports_to": None, "model": "m1",
                "tools": {"build": ["github.get_issue", "files.read"], "plan": ["files.read"]},
            },
            {"id": "scout", "name": "Scout", "role": "", "reports_to": "lead", "model": "m2", "tools": {"ship": []}},
            {
                "id": "lead", "name": "Lead", "role": "", "reports_to": "boss", "model": "m1",
                "tools": {"plan": ["files.write", "files.read", "github.create_pull_request"]},
            },
        ],
        "actions": {
            "github.get_issue": {
                "class": "free",
                "arguments": {"repository": {"one_of": ["b", "a", 2.0, 1.5, None, True, {"y": [1, 2.0], "x": 0}]}},
            },
            "github.create_pull_request": {
                "class": "approval",
                "caps": [{"max": 2, "per": "month"}, {"max": 5, "per": "hour"}, {"max": 3, "per": "day"}],
                "arguments": {"title": {"one_of": ["x"]}, "repository": {"one_of": ["r"]}},
            },
            "files.read": {"class": "free"},
            "files.write": {"class": "forbidden", "caps": [{"max": 1, "per": "week"}]},
        },
        "budget": {"currency": "EUR", "monthly": 12.5, "unknown_cost": "approval"},
        "approver": "owner",
        "goals": [
            {
                "id": "tidy", "title": "Tidy", "description": "d", "deadline": "2026-12-31", "target": {"min": 2.5},
                "measure": {"phase": "plan", "tool": "files.write"}, "responsible": "lead", "for": ["worker", "lead"],
                "cadence": {"every": "week", "day": "mon"}, "state": "active",
            },
            {"id": "calm", "title": "Calm", "for": "all", "cadence": {"every": "manual"}, "state": "paused"},
            {
                "id": "count", "title": "Count", "target": {"max": 10.0},
                "measure": {"phase": "build", "tool": "github.get_issue"}, "responsible": "boss", "for": ["boss"],
                "cadence": {"every": "manual"}, "state": "reached",
            },
        ],
    }


def reordered(value):
    """The same document written in another order: keys, agents, tools, caps and audiences reversed.

    The values a rule allows keep their order, which the statute keeps too.
    """
    if isinstance(value, dict):
        return {key: item if key == "one_of" else reordered(item) for key, item in reversed(value.items())}
    if isinstance(value, list):
        return [reordered(item) for item in reversed(value)]
    return value


def reorder_document(document: dict) -> dict:
    """Phases and goals keep their order, which is a meaning of the document."""
    other = reordered({key: value for key, value in document.items() if key not in ("phases", "goals")})
    other["phases"] = document["phases"]
    other["goals"] = document["goals"]
    return other


def minimal_with(**changes) -> dict:
    document = {
        "schema": 1, "mission": "m", "extensions": {"github": "1.2.0"},
        "phases": [{"id": "plan", "name": "Plan", "plan_confirmation": False}],
        "agents": [{"id": "dev", "name": "Dev", "role": "", "reports_to": None, "model": "m1", "tools": {}}],
        "actions": {"github.get_issue": {"class": "free"}},
        "budget": {"currency": "EUR", "monthly": 10, "unknown_cost": "stop"},
        "approver": "owner", "goals": [],
    }
    return document | changes


def agent(agent_id: str, reports_to=None, **changes) -> dict:
    return {"id": agent_id, "name": agent_id.title(), "role": "", "reports_to": reports_to, "model": "m1", "tools": {}} | changes


def goal(**changes) -> dict:
    return {"id": "g", "title": "G", "for": "all", "cadence": {"every": "manual"}, "state": "active"} | changes
