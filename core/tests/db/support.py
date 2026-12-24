"""What the database tests share: documents to save, and readers of the tables and of the ledger."""
import copy
import hashlib
import json
from datetime import UTC, datetime

from sqlalchemy import text
from support_manifest import register, tool

from kompany.kagent import object_name
from kompany.ledger.chain import canonical_json
from kompany.org import approve, deployments, propose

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


# What the tests of admission and of the server share: a statute, the revision a session is pinned to, a tool of the catalog.
NAME = "ka-0123456789abcdef0123"
SESSION = "session-1"
ISSUE, ISSUES, PULL = "github__get_issue", "github__count_open_issues", "github__create_pull_request"
EVERY = (ISSUE, ISSUES, PULL)
NOTE = {
    "type": "object",
    "properties": {"title": {"type": "string"}, "size": {"type": "integer"}},
    "required": ["title"],
    "additionalProperties": False,
}


def statute(granted=("github.get_issue",), **rules) -> dict:
    """A statute whose agent `dev` has `granted` in the phase `plan`; `rules` are the actions, with `__` for the dot."""
    actions = {tool: {"class": "free"} for tool in granted}
    actions |= {name.replace("__", "."): rule for name, rule in rules.items()}
    return minimal_with(agents=[agent("dev", tools={"plan": list(granted)})], actions=actions)


def checked(document: dict) -> list:
    """What the runs process records of each extension `document` pins."""
    return [
        deployments.RecordedExtension(extension, version, object_name(extension, version), f"checked-{extension}")
        for extension, version in document["extensions"].items()
    ]


def record(engine, org, version, free=EVERY, approval=(), revision="r1", agent_id="dev", extensions=()):
    """Put `version` in force with one recorded revision, as the runs process does."""
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
        tools = {"free": list(free), "approval": list(approval)}
        recorded = deployments.RecordedRevision(agent_id, "plan", NAME, revision, tools)
        assert deployments.put_in_force(connection, org, version, [recorded], list(extensions), NOW)


def register_notes(engine, version="1.0.0", schema=NOTE, description="Write a note"):
    with engine.begin() as connection:
        register(connection, "notes", version, [tool("write", description, schema)])


def notes(version="1.0.0", **rule) -> dict:
    return statute(("notes.write",), notes__write={"class": "free"} | rule) | {"extensions": {"notes": version}}
