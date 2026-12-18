import hashlib
import threading
from datetime import timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from support import NOW, agent, approve_next, minimal_with, rows

from kompany.catalog import ToolDeclaration, register_version
from kompany.ledger.chain import canonical_json
from kompany.mcp import AdmissionCode, Identity, admit, identify, list_tools
from kompany.org import deployments

pytestmark = pytest.mark.db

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


def record(engine, org, version, free=EVERY, approval=(), revision="r1", agent_id="dev"):
    """Put `version` in force with one recorded revision, as the runs process does."""
    with engine.begin() as connection:
        assert deployments.start(connection, org, version, NOW)
        tools = {"free": list(free), "approval": list(approval)}
        recorded = deployments.RecordedRevision(agent_id, "plan", NAME, revision, tools)
        assert deployments.put_in_force(connection, org, version, [recorded], NOW)


def who(engine, revision="r1", name=NAME):
    with engine.connect() as connection:
        return identify(connection, Identity(name, revision, SESSION))


def session(engine, org, owner, document, **recorded):
    """The caller of a session born from `document`."""
    record(engine, org, approve_next(engine, org, owner, document), **recorded)
    return who(engine)


def call(engine, caller, exposed=ISSUE, arguments=None, now=NOW):
    with engine.begin() as connection:
        return admit(connection, caller, SESSION, exposed, {} if arguments is None else arguments, now)


def listed(engine, caller) -> list[str]:
    with engine.connect() as connection:
        return [tool.name for tool in list_tools(connection, caller)]


def calls(engine) -> list[tuple]:
    return rows(engine, "SELECT extension, tool, admitted, code FROM kompany.tool_call ORDER BY id")


def register_notes(engine, version="1.0.0", schema=NOTE, description="Write a note"):
    with engine.begin() as connection:
        register_version(connection, "notes", version, [ToolDeclaration("write", description, schema)], NOW)


def notes(version="1.0.0", **rule) -> dict:
    return statute(("notes.write",), notes__write={"class": "free"} | rule) | {"extensions": {"notes": version}}


# Who is calling


def test_a_recorded_revision_says_who_is_calling(engine, org, owner):
    caller = session(engine, org, owner, statute(), free=[ISSUE], approval=[PULL])
    assert (caller.organization_id, caller.agent_id, caller.phase_id, caller.revision) == (org, "dev", "plan", "r1")
    assert caller.tools == {ISSUE, PULL}


def test_a_revision_the_core_did_not_record_is_nobody(engine, org, owner):
    session(engine, org, owner, statute())
    assert who(engine, revision="r2") is None
    assert who(engine, name="ka-ffffffffffffffffffff") is None


def test_a_revision_recorded_for_two_versions_is_read_from_the_latest(engine, org, owner):
    session(engine, org, owner, statute(), free=[ISSUE])
    second = approve_next(engine, org, owner, statute() | {"mission": "other"})
    record(engine, org, second, free=[ISSUE, ISSUES])
    assert who(engine).tools == {ISSUE, ISSUES}


# What a session sees


def test_the_tools_listed_are_those_of_the_revision_with_what_the_catalog_says(engine, org, owner):
    register_notes(engine)
    caller = session(engine, org, owner, notes(), free=["notes__write"])
    with engine.connect() as connection:
        (tool,) = list_tools(connection, caller)
    assert (tool.name, tool.description, tool.input_schema) == ("notes__write", "Write a note", NOTE)


def test_free_and_approval_tools_are_listed_in_order(engine, org, owner):
    granted = ("github.get_issue", "github.create_pull_request")
    document = statute(granted, github__create_pull_request={"class": "approval"})
    caller = session(engine, org, owner, document, free=[ISSUE], approval=[PULL])
    assert listed(engine, caller) == [PULL, ISSUE]


def test_a_tool_that_became_forbidden_or_lost_its_grant_is_no_longer_listed(engine, org, owner):
    granted = ("github.get_issue", "github.count_open_issues", "github.create_pull_request")
    caller = session(engine, org, owner, statute(granted))
    assert listed(engine, caller) == sorted(EVERY)
    approve_next(engine, org, owner, statute(granted[:2], github__count_open_issues={"class": "forbidden"}))
    assert listed(engine, caller) == [ISSUE]


def test_a_tool_granted_after_the_session_was_born_is_neither_listed_nor_admitted(engine, org, owner):
    caller = session(engine, org, owner, statute(), free=[ISSUE])
    approve_next(engine, org, owner, statute(("github.get_issue", "github.count_open_issues")))
    assert listed(engine, caller) == [ISSUE]
    assert call(engine, caller, ISSUES).code == AdmissionCode.TOOL_NOT_GRANTED


# Whether a call goes through


def test_an_admitted_call_says_what_to_run_and_is_recorded(engine, org, owner):
    caller = session(engine, org, owner, statute())
    arguments = {"repository": "secret-repository"}
    decision = call(engine, caller, arguments=arguments)
    assert (decision.admitted, decision.code) == (True, None)
    assert (decision.extension, decision.version, decision.tool) == ("github", "1.2.0", "get_issue")
    digest = hashlib.sha256(canonical_json(arguments).encode()).hexdigest()
    assert rows(
        engine,
        "SELECT organization_id, agent_id, phase_id, session_id, revision, extension, tool, arguments_hash, admitted, "
        "code, called_at FROM kompany.tool_call",
    ) == [(org, "dev", "plan", SESSION, "r1", "github", "get_issue", digest, True, None, NOW)]
    assert "secret-repository" not in str(rows(engine, "SELECT to_jsonb(c)::text FROM kompany.tool_call c"))


@pytest.mark.parametrize("exposed", ["github__get_issue_", "other__tool", "github.get_issue", "get_issue", "", "x" * 5000])
def test_a_name_the_revision_does_not_offer_is_not_granted(engine, org, owner, exposed):
    caller = session(engine, org, owner, statute())
    assert call(engine, caller, exposed).code == AdmissionCode.TOOL_NOT_GRANTED
    ((extension, tool, admitted, code),) = calls(engine)
    assert (admitted, code) == (False, "tool_not_granted")
    assert (extension is None) == (tool is None) == ("__" not in exposed)


def test_a_tool_the_statute_does_not_grant_is_refused_even_if_the_revision_has_it(engine, org, owner):
    caller = session(engine, org, owner, statute(github__count_open_issues={"class": "free"}))
    assert call(engine, caller, ISSUES).code == AdmissionCode.TOOL_NOT_GRANTED
    assert calls(engine) == [("github", "count_open_issues", False, "tool_not_granted")]


def test_a_tool_granted_to_another_agent_or_in_another_phase_is_refused(engine, org, owner):
    document = minimal_with(
        phases=[{"id": "plan", "name": "Plan", "plan_confirmation": False}, {"id": "ship", "name": "Ship", "plan_confirmation": False}],
        agents=[agent("dev", tools={"ship": ["github.get_issue"]}), agent("ops", "dev", tools={"plan": ["github.get_issue"]})],
    )
    caller = session(engine, org, owner, document)
    assert listed(engine, caller) == []
    assert call(engine, caller).code == AdmissionCode.TOOL_NOT_GRANTED


@pytest.mark.parametrize(
    ("kind", "code"), [("forbidden", AdmissionCode.TOOL_NOT_GRANTED), ("approval", AdmissionCode.APPROVAL_REQUIRED)]
)
def test_the_class_is_the_one_approved_now(engine, org, owner, kind, code):
    caller = session(engine, org, owner, statute())
    assert call(engine, caller).admitted
    approve_next(engine, org, owner, statute(github__get_issue={"class": kind}))
    assert call(engine, caller).code == code
    assert calls(engine)[-1] == ("github", "get_issue", False, code)


@pytest.mark.parametrize(
    "arguments", [{}, {"title": 1}, {"title": "t", "size": "big"}, {"title": "t", "other": 1}, [], "title", 3, float("nan")]
)
def test_arguments_that_do_not_match_the_schema_are_refused(engine, org, owner, arguments):
    register_notes(engine)
    caller = session(engine, org, owner, notes(), free=["notes__write"])
    assert call(engine, caller, "notes__write", {"title": "t", "size": 1}).admitted
    assert call(engine, caller, "notes__write", arguments).code == AdmissionCode.INVALID_ARGUMENTS
    assert calls(engine)[-1] == ("notes", "write", False, "invalid_arguments")


def test_the_message_says_where_the_arguments_are_wrong_and_not_what_they_hold(engine, org, owner):
    register_notes(engine)
    caller = session(engine, org, owner, notes(), free=["notes__write"])
    message = call(engine, caller, "notes__write", {"title": "t", "size": "confidential"}).message
    assert "'size'" in message and "'type'" in message and "confidential" not in message


def test_the_schema_is_the_one_of_the_version_the_statute_pins(engine, org, owner):
    register_notes(engine)
    register_notes(engine, "2.0.0", {"type": "object", "properties": {"body": {}}, "required": ["body"]}, "Newer")
    caller = session(engine, org, owner, notes(), free=["notes__write"])
    assert call(engine, caller, "notes__write", {"body": "b"}).code == AdmissionCode.INVALID_ARGUMENTS
    approve_next(engine, org, owner, notes("2.0.0"))
    decision = call(engine, caller, "notes__write", {"body": "b"})
    assert (decision.admitted, decision.version) == (True, "2.0.0")


def test_a_schema_that_refers_to_itself_without_end_refuses_the_call(engine, org, owner):
    register_notes(engine, schema={"type": "object", "$ref": "#"})
    caller = session(engine, org, owner, notes(), free=["notes__write"])
    assert call(engine, caller, "notes__write", {"title": "t"}).code == AdmissionCode.INVALID_ARGUMENTS


@pytest.mark.parametrize(
    ("allowed", "value", "admitted"),
    [
        (["a", "b"], "b", True),
        (["a", "b"], "c", False),
        ([1], 1, True),
        ([1], 1.0, True),
        ([1], True, False),
        ([True], 1, False),
        ([0], False, False),
        ([None], None, True),
        ([{"x": 1, "y": [2]}], {"y": [2], "x": 1}, True),
        ([{"x": 1}], {"x": True}, False),
    ],
)
def test_an_argument_with_a_rule_must_be_one_of_the_values(engine, org, owner, allowed, value, admitted):
    rule = {"class": "free", "arguments": {"repository": {"one_of": allowed}}}
    caller = session(engine, org, owner, statute(github__get_issue=rule))
    decision = call(engine, caller, arguments={"repository": value})
    assert decision.admitted is admitted
    if not admitted:
        assert (decision.code, decision.parameter) == (AdmissionCode.ARGUMENT_NOT_ALLOWED, "repository")


def test_an_argument_with_a_rule_cannot_be_left_out(engine, org, owner):
    rule = {"class": "free", "arguments": {"repository": {"one_of": ["a"]}}}
    caller = session(engine, org, owner, statute(github__get_issue=rule))
    assert call(engine, caller, arguments={"number": 1}).code == AdmissionCode.ARGUMENT_NOT_ALLOWED
    assert calls(engine) == [("github", "get_issue", False, "argument_not_allowed")]


def test_the_first_check_that_fails_decides(engine, org, owner):
    register_notes(engine)
    rule = {"arguments": {"title": {"one_of": ["a"]}}, "caps": [{"max": 1, "per": "day"}]}
    caller = session(engine, org, owner, notes(**rule), free=["notes__write"])
    wrong = {"title": 1}

    def code(arguments):
        return call(engine, caller, "notes__write", arguments).code

    assert code({"title": "a"}) is None
    assert code({"title": "a"}) == AdmissionCode.CAP_REACHED
    assert code({"title": "b"}) == AdmissionCode.ARGUMENT_NOT_ALLOWED
    assert code(wrong) == AdmissionCode.INVALID_ARGUMENTS
    approve_next(engine, org, owner, notes(**rule | {"class": "approval"}))
    assert code(wrong) == AdmissionCode.APPROVAL_REQUIRED
    approve_next(engine, org, owner, notes(**rule | {"class": "forbidden"}))
    assert code(wrong) == AdmissionCode.TOOL_NOT_GRANTED


# Caps


def capped(*caps) -> dict:
    return statute(github__get_issue={"class": "free", "caps": [{"max": most, "per": per} for most, per in caps]})


@pytest.mark.parametrize(
    ("period", "window"),
    [("hour", timedelta(hours=1)), ("day", timedelta(days=1)), ("week", timedelta(days=7)), ("month", timedelta(days=30))],
)
def test_a_cap_counts_the_calls_of_a_window_that_moves(engine, org, owner, period, window):
    caller = session(engine, org, owner, capped((2, period)))
    assert call(engine, caller).admitted
    assert call(engine, caller, now=NOW + window / 2).admitted
    decision = call(engine, caller, now=NOW + window - timedelta(seconds=1))
    assert (decision.code, decision.period) == (AdmissionCode.CAP_REACHED, period)
    assert call(engine, caller, now=NOW + window).admitted
    assert not call(engine, caller, now=NOW + window).admitted


def test_every_cap_of_a_tool_holds(engine, org, owner):
    caller = session(engine, org, owner, capped((1, "hour"), (2, "day")))
    assert call(engine, caller).admitted
    assert call(engine, caller).period == "hour"
    assert call(engine, caller, now=NOW + timedelta(hours=2)).admitted
    assert call(engine, caller, now=NOW + timedelta(hours=4)).period == "day"


def test_refused_calls_do_not_count_toward_a_cap(engine, org, owner):
    rule = {"class": "free", "caps": [{"max": 1, "per": "day"}], "arguments": {"repository": {"one_of": ["a"]}}}
    caller = session(engine, org, owner, statute(github__get_issue=rule))
    for _ in range(3):
        assert not call(engine, caller, arguments={"repository": "b"}).admitted
    assert call(engine, caller, arguments={"repository": "a"}).admitted


def test_a_cap_is_of_one_tool(engine, org, owner):
    document = statute(
        ("github.get_issue", "github.count_open_issues"), github__get_issue={"class": "free", "caps": [{"max": 1, "per": "day"}]}
    )
    caller = session(engine, org, owner, document)
    assert call(engine, caller, ISSUES).admitted
    assert call(engine, caller).admitted
    assert not call(engine, caller).admitted
    assert call(engine, caller, ISSUES).admitted


def waiting_for_the_cap(engine) -> bool:
    return bool(rows(engine, "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'"))


def test_two_calls_at_once_cannot_both_take_the_last_place_of_a_cap(engine, org, owner):
    caller = session(engine, org, owner, capped((1, "day")))
    outcomes: list = []

    def second_call():
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL lock_timeout = '10s'"))
            outcomes.append(admit(connection, caller, SESSION, ISSUE, {}, NOW).code)

    with engine.connect() as first:
        with first.begin():
            outcomes.append(admit(first, caller, SESSION, ISSUE, {}, NOW).code)
            thread = threading.Thread(target=second_call)
            thread.start()
            # The second call waits for the first to be recorded; the bound ends the wait if it never does.
            for _ in range(200):
                if waiting_for_the_cap(engine) or not thread.is_alive():
                    break
                thread.join(0.05)
    thread.join(15)
    assert not thread.is_alive()
    assert outcomes == [None, AdmissionCode.CAP_REACHED]
    assert [row[2] for row in calls(engine)] == [True, False]


# The record


def test_a_recorded_call_cannot_be_changed(engine, org, owner):
    call(engine, session(engine, org, owner, statute()))
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="UPDATE is not allowed"):
            connection.execute(text("UPDATE kompany.tool_call SET session_id = 'other'"))


@pytest.mark.parametrize(
    "change",
    [{"admitted": True, "code": "x"}, {"admitted": False, "code": None}, {"arguments_hash": "x"}, {"extension": None}],
)
def test_the_database_refuses_a_row_that_contradicts_itself(engine, org, change):
    row = {
        "organization_id": org, "agent_id": "dev", "phase_id": "plan", "session_id": "s", "revision": "r", "extension": "github",
        "tool": "get_issue", "arguments_hash": "0" * 64, "admitted": True, "code": None, "called_at": NOW,
    }
    statement = text(f"INSERT INTO kompany.tool_call ({', '.join(row)}) VALUES ({', '.join(f':{name}' for name in row)})")
    with engine.begin() as connection:
        connection.execute(statement, row)
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="violates check constraint"):
            connection.execute(statement, row | change)


def test_a_naive_time_is_refused(engine, org, owner):
    caller = session(engine, org, owner, statute())
    with pytest.raises(ValueError):
        call(engine, caller, now=NOW.replace(tzinfo=None))
