import asyncio
import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import anyio
import httpx
import httpx2
import pytest
import uvicorn
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client
from sqlalchemy import text
from support import ISSUE, NAME, NOW, PULL, approve_next, checked, notes, record, register_notes, rows, statute
from support_identity import AUDIENCE, ISSUER, FakeAgentIdentities, FakeVerifier, Issuer, JwksServer
from support_manifest import SETTINGS as EXTENSION_SETTINGS

from kompany.config import McpSettings
from kompany.kagent import ResolvedAgent, object_name
from kompany.mcp import Call, Outcome, TokenVerifier, create_mcp_app, server
from kompany.mcp.admission import CAP_LOCK_CLASS
from kompany.org import RecordedExtension

pytestmark = pytest.mark.db

TOKEN = "token-of-session-1"
SESSION_ID = "session-1"
NAMESPACE = "agents"
MARKER = "marker-that-must-not-leak"
LEGACY, MODERN = "2025-11-25", "2026-07-28"
BOTH = pytest.mark.parametrize("era", [LEGACY, MODERN])
SETTINGS = McpSettings(
    database_url="postgresql+psycopg://unused",
    listen_host="127.0.0.1",
    listen_port=0,
    issuer=ISSUER,
    jwks_url="https://localhost/jwks",
    ca_file="/unused",
    audience=AUDIENCE,
    kagent_address="kagent:8083",
    kagent_timeout=5,
    kagent_namespace=NAMESPACE,
    call_timeout=60,
    extensions=EXTENSION_SETTINGS,
)


class RecordingExecutor:
    """Keeps the calls it was given and answers `outcome`, or fails as `failure` says; `during` runs inside the call."""

    def __init__(self) -> None:
        self.calls: list[Call] = []
        self.outcome = Outcome(("done",))
        self.failure: Exception | None = None
        self.during = None

    def execute(self, call: Call) -> Outcome:
        self.calls.append(call)
        if self.during is not None:
            self.during(call)
        if self.failure is not None:
            raise self.failure
        return self.outcome


@contextmanager
def serving(app):
    """The application behind a real HTTP server on a free port, with its lifespan; yields the URL of the endpoint."""
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error", access_log=False))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert time.monotonic() < deadline, "the server did not start"
        time.sleep(0.02)
    try:
        yield f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}/mcp"
    finally:
        server.should_exit = True
        thread.join(10)


class Mcp:
    """What a client of kagent's harness would send: JSON-RPC over POST, in the protocol era asked for."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.http = httpx.Client(timeout=10)

    def post(self, body=None, token: str | None = TOKEN, headers=None, url: str | None = None, **options) -> httpx.Response:
        sent = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
        if token is not None:
            sent["authorization"] = f"Bearer {token}"
        return self.http.post(url or self.url, headers=sent | (headers or {}), **({"json": body} if body is not None else {}) | options)

    def rpc(self, method: str, params: dict | None = None, era: str = LEGACY, **options) -> httpx.Response:
        params = dict(params or {})
        headers = {"mcp-protocol-version": era}
        if era == MODERN:
            meta = {"io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}}
            params["_meta"] = meta
            headers |= {"mcp-method": method} | ({"mcp-name": params["name"]} if method == "tools/call" else {})
        body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
        return self.post(body, headers=headers | options.pop("headers", {}), **options)

    def tools(self, **options) -> dict:
        return self.rpc("tools/list", **options).json()

    def call(self, tool: str, arguments: dict | None = None, **options) -> dict:
        params = {"name": tool} | ({} if arguments is None else {"arguments": arguments})
        return self.rpc("tools/call", params, **options).json()


def result_of(reply: dict) -> dict:
    return reply["result"]


def refusal_of(reply: dict) -> dict:
    """The refusal of a call: an error result whose text and structure say the same."""
    result = result_of(reply)
    assert result["isError"] is True
    (content,) = result["content"]
    assert json.loads(content["text"]) == result["structuredContent"]
    return result["structuredContent"]


@pytest.fixture
def identities():
    return FakeAgentIdentities()


@pytest.fixture
def verifier():
    return FakeVerifier(TOKEN)


@pytest.fixture
def executor():
    return RecordingExecutor()


@pytest.fixture
def app(engine, verifier, identities, executor):
    return create_mcp_app(SETTINGS, engine, verifier, identities, executor, clock=lambda: NOW)


@pytest.fixture
def mcp(app):
    with serving(app) as url:
        yield Mcp(url)


def enroll(engine, org, owner, document=None, session_token=TOKEN, identities=None, **recorded):
    """Put a statute in force with a recorded revision, and let kagent resolve the token to it."""
    document = document or statute()
    record(engine, org, approve_next(engine, org, owner, document), extensions=checked(document), **recorded)
    if identities is not None:
        identities.sessions[session_token] = ResolvedAgent(NAMESPACE, NAME, SESSION_ID, recorded.get("revision", "r1"))


@pytest.fixture
def session(engine, org, owner, identities):
    """A session of the default statute: `github__get_issue` is granted and in the revision."""
    enroll(engine, org, owner, identities=identities, free=[ISSUE])


def calls_recorded(engine) -> list[tuple]:
    return rows(engine, "SELECT extension, tool, admitted, code FROM kompany.tool_call ORDER BY id")


# The protocol


def test_the_server_answers_the_handshake_of_a_session_that_never_started(mcp, session):
    reply = result_of(
        mcp.rpc(
            "initialize",
            {"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "kagent", "version": "1"}},
        ).json()
    )
    assert reply["serverInfo"]["name"] == "kompany"
    assert reply["capabilities"]["tools"] is not None


@BOTH
def test_the_tools_listed_are_those_of_the_revision_with_their_schema(mcp, engine, org, owner, identities, era):
    register_notes(engine)
    enroll(engine, org, owner, notes(), identities=identities, free=["notes__write"])
    (tool,) = result_of(mcp.tools(era=era))["tools"]
    assert (tool["name"], tool["description"]) == ("notes__write", "Write a note")
    assert tool["inputSchema"]["required"] == ["title"]


@BOTH
def test_an_admitted_call_reaches_the_executor_with_who_and_what_after_it_was_recorded(
    mcp, engine, org, owner, identities, executor, session, era
):
    reply = mcp.call("github__get_issue", {"repository": "r"}, era=era)
    assert result_of(reply)["content"] == [{"type": "text", "text": "done"}]
    assert not result_of(reply).get("isError")
    (call,) = executor.calls
    assert (call.organization_id, call.session_id) == (org, SESSION_ID)
    assert (call.tool, call.arguments) == ("get_issue", {"repository": "r"})
    assert (call.version.extension, call.version.version) == ("github", "1.2.0")
    assert [tool.name for tool in call.version.tools] == ["count_open_issues", "create_pull_request", "get_issue"]
    assert call.checked == RecordedExtension("github", "1.2.0", object_name("github", "1.2.0"), "checked-github")
    assert calls_recorded(engine) == [("github", "get_issue", True, None)]


def test_a_call_without_arguments_runs_with_none(mcp, executor, session):
    mcp.call("github__get_issue")
    assert [call.arguments for call in executor.calls] == [{}]


def test_the_arguments_of_a_call_are_not_in_its_repr(mcp, executor, session):
    mcp.call("github__get_issue", {"repository": MARKER})
    assert MARKER not in repr(executor.calls[0])


def test_a_failed_tool_is_a_refusal_with_its_code_and_message(mcp, executor, session):
    executor.outcome = Outcome(("the repository does not exist",), code="not_found")
    assert refusal_of(mcp.call("github__get_issue")) == {"code": "not_found", "message": "the repository does not exist"}


def test_an_extension_that_is_not_checked_in_force_is_unavailable_and_the_call_recorded_as_admitted(
    mcp, engine, org, owner, identities, executor
):
    record(engine, org, approve_next(engine, org, owner, statute()), free=[ISSUE])
    identities.sessions[TOKEN] = ResolvedAgent(NAMESPACE, NAME, SESSION_ID, "r1")
    reply = mcp.call("github__get_issue")
    assert refusal_of(reply) == {
        "code": "tool_unavailable",
        "message": "the version of the extension that provides this tool is not in force yet, try again later",
    }
    assert executor.calls == []
    assert calls_recorded(engine) == [("github", "get_issue", True, None)]


def test_a_newer_version_of_the_extension_that_is_not_in_force_yet_is_unavailable(
    mcp, engine, org, owner, identities, executor
):
    register_notes(engine)
    enroll(engine, org, owner, notes(), identities=identities, free=["notes__write"])
    register_notes(engine, "2.0.0")
    approve_next(engine, org, owner, notes("2.0.0"))
    assert refusal_of(mcp.call("notes__write", {"title": "t"}))["code"] == "tool_unavailable"
    assert executor.calls == []


@BOTH
def test_several_texts_of_a_tool_are_several_contents(mcp, executor, session, era):
    executor.outcome = Outcome(("one", "two"))
    assert result_of(mcp.call("github__get_issue", era=era))["content"] == [
        {"type": "text", "text": "one"}, {"type": "text", "text": "two"}
    ]


def test_the_texts_of_a_failed_tool_are_joined_in_one_message(mcp, executor, session):
    executor.outcome = Outcome(("one", "two"), code="tool_failed")
    assert refusal_of(mcp.call("github__get_issue")) == {"code": "tool_failed", "message": "one\ntwo"}


def test_the_deadline_of_a_call_is_a_second_less_than_kagent_waits_from_its_arrival(mcp, executor, verifier, session):
    verify = verifier.verify

    def slow(token):
        time.sleep(0.5)
        return verify(token)

    verifier.verify = slow
    before = time.monotonic()
    mcp.call("github__get_issue")
    after = time.monotonic()
    (call,) = executor.calls
    # Taken when the request arrived, before the token was checked.
    assert before + 59 <= call.deadline <= after - 0.5 + 59


class Held:
    """Holds every execution until `release`, and counts those inside."""

    def __init__(self, executor) -> None:
        self.release = threading.Event()
        self.inside = threading.Semaphore(0)
        executor.during = self._hold

    def _hold(self, call):
        self.inside.release()
        assert self.release.wait(20)


def test_with_every_place_taken_a_call_is_refused_at_once_and_the_tools_still_listed(mcp, executor, session):
    assert server.EXECUTION_PLACES == 20
    held = Held(executor)
    with ThreadPoolExecutor(server.EXECUTION_PLACES) as pool:
        try:
            running = [pool.submit(mcp.call, "github__get_issue") for _ in range(server.EXECUTION_PLACES)]
            for _ in running:
                assert held.inside.acquire(timeout=20), "not every place was given"
            started = time.monotonic()
            refusal = refusal_of(mcp.call("github__get_issue"))
            assert time.monotonic() - started < 5
            assert refusal == {
                "code": "extension_unreachable", "message": "all the places to run tools are taken, try again"
            }
            assert result_of(mcp.tools())["tools"]
            assert len(executor.calls) == server.EXECUTION_PLACES
        finally:
            held.release.set()
        assert all(not result_of(each.result(20)).get("isError") for each in running)


@pytest.mark.parametrize("end", ["success", "failure", "exception"])
def test_a_place_is_given_back_however_the_tool_ends(engine, verifier, identities, executor, session, monkeypatch, end):
    monkeypatch.setattr(server, "EXECUTION_PLACES", 1)
    if end == "failure":
        executor.outcome = Outcome(("no",), code="tool_failed")
    if end == "exception":
        executor.failure = RuntimeError("boom")
    with serving(create_mcp_app(SETTINGS, engine, verifier, identities, executor, clock=lambda: NOW)) as url:
        for _ in range(3):
            Mcp(url).call("github__get_issue")
    assert len(executor.calls) == 3


def test_a_cancelled_call_keeps_its_place_until_the_tool_ends(app, executor):
    held = Held(executor)

    async def scenario():
        # What the lifespan makes, with one place.
        app._places, app._execution_threads = anyio.Semaphore(1), anyio.CapacityLimiter(1)
        scope = anyio.CancelScope()

        async def cancelled():
            with scope:
                await app._execute(None)

        async with anyio.create_task_group() as group:
            group.start_soon(cancelled)
            try:
                assert await anyio.to_thread.run_sync(held.inside.acquire, True, 10)
                scope.cancel()
                await anyio.sleep(0.2)
                assert app._places.value == 0
            finally:
                held.release.set()
        assert app._places.value == 1

    anyio.run(scenario)


def test_the_executor_runs_after_the_commit_and_holds_neither_the_row_nor_the_cap_lock(
    mcp, engine, org, owner, identities, executor
):
    register_notes(engine)
    enroll(engine, org, owner, notes(caps=[{"max": 5, "per": "hour"}]), identities=identities, free=["notes__write"])
    seen = []

    def during(call):
        with engine.begin() as other:
            free = other.execute(
                text("SELECT pg_try_advisory_xact_lock(CAST(:class AS integer), hashtext(:key))"),
                {"class": CAP_LOCK_CLASS, "key": f"{org}/notes/write"},
            ).scalar_one()
        seen.append((free, calls_recorded(engine)))

    executor.during = during
    mcp.call("notes__write", {"title": "t"})
    assert seen == [(True, [("notes", "write", True, None)])]


# Refusals the model reads


def test_a_tool_the_revision_does_not_hold_is_not_granted(mcp, engine, session, executor):
    assert refusal_of(mcp.call("github__count_open_issues"))["code"] == "tool_not_granted"
    assert executor.calls == []
    assert calls_recorded(engine) == [("github", "count_open_issues", False, "tool_not_granted")]


def test_a_tool_that_needs_an_approval_is_refused(mcp, engine, org, owner, identities, executor):
    document = statute(("github.get_issue", "github.create_pull_request"), github__create_pull_request={"class": "approval"})
    enroll(engine, org, owner, document, identities=identities, free=[ISSUE], approval=[PULL])
    assert refusal_of(mcp.call(PULL))["code"] == "approval_required"
    assert executor.calls == []


def test_arguments_that_do_not_match_the_schema_are_refused(mcp, engine, org, owner, identities):
    register_notes(engine)
    enroll(engine, org, owner, notes(), identities=identities, free=["notes__write"])
    assert refusal_of(mcp.call("notes__write", {"size": 1}))["code"] == "invalid_arguments"


def test_an_argument_outside_the_allowed_values_names_the_parameter(mcp, engine, org, owner, identities):
    register_notes(engine)
    document = notes(arguments={"title": {"one_of": ["a"]}})
    enroll(engine, org, owner, document, identities=identities, free=["notes__write"])
    refusal = refusal_of(mcp.call("notes__write", {"title": "bravo"}))
    assert (refusal["code"], refusal["parameter"]) == ("argument_not_allowed", "title")
    assert "bravo" not in refusal["message"]


def test_a_reached_cap_names_the_period_and_the_first_call_passed(mcp, engine, org, owner, identities, executor):
    register_notes(engine)
    document = notes(caps=[{"max": 1, "per": "hour"}])
    enroll(engine, org, owner, document, identities=identities, free=["notes__write"])
    assert not result_of(mcp.call("notes__write", {"title": "a"})).get("isError")
    refusal = refusal_of(mcp.call("notes__write", {"title": "b"}))
    assert (refusal["code"], refusal["period"]) == ("cap_reached", "hour")
    assert len(executor.calls) == 1


def test_calls_at_the_same_time_cannot_both_take_the_last_place_of_a_cap(mcp, engine, org, owner, identities, executor):
    register_notes(engine)
    enroll(engine, org, owner, notes(caps=[{"max": 1, "per": "hour"}]), identities=identities, free=["notes__write"])
    start = threading.Barrier(8, timeout=10)

    def attempt(_):
        start.wait()
        return mcp.call("notes__write", {"title": "t"})

    with ThreadPoolExecutor(8) as pool:
        replies = list(pool.map(attempt, range(8)))
    refused = [reply for reply in replies if result_of(reply).get("isError")]
    assert len(refused) == 7 and {refusal_of(reply)["code"] for reply in refused} == {"cap_reached"}
    assert len(executor.calls) == 1
    assert [row[2] for row in calls_recorded(engine)].count(True) == 1


# Who is calling


@BOTH
def test_a_session_kagent_does_not_know_is_refused_as_an_error_not_an_empty_list(mcp, engine, session, identities, era):
    identities.sessions.clear()
    error = mcp.tools(era=era)["error"]
    assert error["data"] == {"code": "unknown_identity"}
    assert "result" not in mcp.tools(era=era)


@BOTH
def test_kagent_that_cannot_answer_is_refused_with_a_code_that_says_to_try_again(mcp, engine, session, identities, era):
    identities.unreachable = True
    assert mcp.tools(era=era)["error"]["data"] == {"code": "identity_unreachable"}
    assert refusal_of(mcp.call("github__get_issue", era=era))["code"] == "identity_unreachable"
    assert calls_recorded(engine) == []


@BOTH
def test_an_unknown_session_is_a_refusal_and_leaves_no_record(mcp, engine, session, identities, executor, era):
    identities.sessions.clear()
    assert refusal_of(mcp.call("github__get_issue", era=era))["code"] == "unknown_identity"
    assert executor.calls == [] and calls_recorded(engine) == []


def test_an_agent_of_another_namespace_is_unknown(mcp, engine, session, identities):
    identities.sessions[TOKEN] = ResolvedAgent("elsewhere", NAME, SESSION_ID, "r1")
    assert mcp.tools()["error"]["data"] == {"code": "unknown_identity"}
    assert refusal_of(mcp.call("github__get_issue"))["code"] == "unknown_identity"
    assert calls_recorded(engine) == []


def test_a_revision_the_core_never_recorded_is_refused(mcp, engine, session, identities):
    identities.sessions[TOKEN] = ResolvedAgent(NAMESPACE, NAME, SESSION_ID, "r-unknown")
    assert mcp.tools()["error"]["data"] == {"code": "unknown_revision"}
    assert refusal_of(mcp.call("github__get_issue"))["code"] == "unknown_revision"
    assert calls_recorded(engine) == []


def test_every_request_asks_kagent_again_so_a_deleted_session_stops_passing(mcp, session, identities, executor):
    assert not result_of(mcp.call("github__get_issue")).get("isError")
    del identities.sessions[TOKEN]
    assert refusal_of(mcp.call("github__get_issue"))["code"] == "unknown_identity"
    assert identities.calls == [TOKEN, TOKEN]
    assert len(executor.calls) == 1


def test_the_identity_is_asked_of_kagent_with_the_token_that_passed_the_check(mcp, session, identities):
    mcp.tools()
    assert identities.calls == [TOKEN]


# HTTP, before the SDK


def test_a_request_without_a_valid_bearer_token_is_401_with_a_challenge(mcp, session, identities):
    for headers, token in (({}, None), ({"authorization": "Basic abc"}, None), ({"authorization": "Bearer"}, None),
                           ({"authorization": "Bearer a b"}, None),
                           ({"authorization": f"Token {TOKEN}"}, None), ({}, "invalid")):
        reply = mcp.rpc("tools/list", headers=headers, token=token)
        assert reply.status_code == 401, (headers, token)
        assert reply.headers["www-authenticate"] == "Bearer"
        assert reply.json()["error"]["code"] == "unauthenticated"
    assert identities.calls == []


def test_the_scheme_of_the_header_is_case_insensitive(mcp, session):
    reply = mcp.rpc("tools/list", token=None, headers={"authorization": f"bEaReR {TOKEN}"})
    assert reply.status_code == 200


def test_two_authorization_headers_are_refused_even_when_both_are_good(mcp, session, verifier):
    verifier.valid.add("other")
    reply = mcp.http.post(
        mcp.url,
        headers=[
            ("accept", "application/json, text/event-stream"),
            ("content-type", "application/json"),
            ("authorization", f"Bearer {TOKEN}"),
            ("authorization", "Bearer other"),
        ],
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    )
    assert reply.status_code == 401


def test_the_token_is_checked_before_the_body_is_read(mcp, session):
    big = b"x" * 600000
    assert mcp.post(token="invalid", content=big).status_code == 401
    assert mcp.post(token=None, content=big).status_code == 401
    assert mcp.post(content=big).status_code == 413


def test_a_body_that_is_not_json_does_not_get_past_the_token_either(mcp, session):
    assert mcp.post(token="invalid", content=b"{not json").status_code == 401


def test_the_keys_of_the_issuer_being_unavailable_is_503_not_401(mcp, session, verifier):
    verifier.keys_unavailable = True
    reply = mcp.rpc("tools/list")
    assert reply.status_code == 503
    assert reply.json()["error"]["code"] == "keys_unavailable"


@pytest.mark.parametrize("method", ["GET", "DELETE", "PUT", "PATCH"])
@pytest.mark.parametrize("token", [TOKEN, None])
def test_only_post_is_allowed(mcp, session, method, token):
    reply = mcp.http.request(method, mcp.url, headers={"authorization": f"Bearer {token}"} if token else {})
    assert reply.status_code == 405
    assert reply.headers["allow"] == "POST"
    assert reply.json()["error"]["code"] == "method_not_allowed"


@pytest.mark.parametrize("path", ["/", "/mcp/", "/mcp/x", "/health", "/api/v1/setup"])
def test_any_other_path_is_not_found(mcp, session, path):
    reply = mcp.post({"jsonrpc": "2.0", "id": 1, "method": "ping"}, url=mcp.url.removesuffix("/mcp") + path)
    assert reply.status_code == 404
    assert reply.json()["error"]["code"] == "not_found"


def test_a_body_over_the_limit_is_413(mcp, session):
    assert mcp.rpc("tools/call", {"name": "github__get_issue", "arguments": {"a": "x" * 600000}}).status_code == 413


@BOTH
@pytest.mark.parametrize("name", ["github\\u0000__get_issue", "github__get\\u0000issue", "\\ud800__x", "", "x" * 5000])
def test_a_name_no_tool_can_have_is_refused_and_not_a_failure(mcp, engine, session, executor, era, name):
    """Sent as raw JSON: escapes that the database or the encoder of the answer could choke on."""
    meta = {"io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}}
    params = '{"name": "%s", "arguments": {"\\ud800": "\\u0000"}, "_meta": %s}' % (name, json.dumps(meta))
    body = '{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": %s}' % params
    reply = mcp.post(content=body.encode(), headers={"mcp-protocol-version": era, "mcp-method": "tools/call"})
    assert reply.status_code < 500
    assert "internal_error" not in reply.text
    assert executor.calls == []


# What a failure does not tell


@pytest.fixture
def failing(monkeypatch):
    def fail(name):
        def raise_error(*arguments, **options):
            raise RuntimeError(f"SELECT {MARKER} FROM somewhere")

        monkeypatch.setattr(f"kompany.mcp.server.{name}", raise_error)

    return fail


@BOTH
@pytest.mark.parametrize("name, request_of", [("list_tools", lambda m, e: m.tools(era=e)), ("admit", lambda m, e: m.call("github__get_issue", era=e))])
def test_a_failure_in_the_database_code_gives_a_fixed_answer(mcp, session, failing, caplog, era, name, request_of):
    failing(name)
    with caplog.at_level(logging.ERROR):
        reply = request_of(mcp, era)
    assert MARKER not in json.dumps(reply)
    assert reply["error"] == {"code": -32603, "message": "internal error", "data": {"code": "internal_error"}}
    assert any(MARKER in record.exc_text for record in caplog.records if record.exc_text)


@BOTH
def test_a_failure_of_the_executor_gives_the_same_fixed_answer(mcp, session, executor, era):
    executor.failure = RuntimeError(f"password={MARKER}")
    reply = mcp.call("github__get_issue", era=era)
    assert MARKER not in json.dumps(reply)
    assert reply["error"]["data"] == {"code": "internal_error"}


@BOTH
def test_a_real_database_error_does_not_reach_the_client(mcp, engine, session, era):
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE kompany.tool_call"))
    text_of_reply = json.dumps(mcp.call("github__get_issue", {"repository": MARKER}, era=era))
    assert "tool_call" not in text_of_reply and "INSERT" not in text_of_reply and MARKER not in text_of_reply
    assert "internal_error" in text_of_reply


def test_a_token_that_is_refused_is_never_logged(mcp, session, identities, caplog):
    identities.sessions.clear()
    with caplog.at_level(logging.DEBUG):
        mcp.call("github__get_issue", {"repository": MARKER})
        mcp.rpc("tools/list", token="never-valid")
    assert TOKEN not in caplog.text and MARKER not in caplog.text and "never-valid" not in caplog.text
    assert "identity refused: unknown_identity" in caplog.text


# With the real check of the token and the SDK's own client


def test_the_sdk_client_lists_and_calls_through_a_real_token_check(tmp_path, engine, org, owner, identities, executor):
    issuer = Issuer()
    token = issuer.token()
    register_notes(engine)
    enroll(engine, org, owner, notes(), identities=identities, session_token=token, free=["notes__write"])
    jwks = JwksServer(tmp_path, issuer.jwks)
    verifier = TokenVerifier(ISSUER, AUDIENCE, jwks.url, str(jwks.ca_file))

    async def session_of(url, bearer):
        http = httpx2.AsyncClient(headers={"authorization": f"Bearer {bearer}"})
        async with Client(streamable_http_client(url, http_client=http)) as client:
            tools = await client.list_tools()
            called = await client.call_tool("notes__write", {"title": "hello"})
            refused = await client.call_tool("notes__write", {"size": 1})
            return tools, called, refused

    try:
        with serving(create_mcp_app(SETTINGS, engine, verifier, identities, executor, clock=lambda: NOW)) as url:
            tools, called, refused = asyncio.run(asyncio.wait_for(session_of(url, token), 30))
            assert Mcp(url).rpc("tools/list", token=issuer.token(aud="someone-else")).status_code == 401
    finally:
        jwks.stop()
    assert [tool.name for tool in tools.tools] == ["notes__write"]
    assert called.content[0].text == "done" and not called.is_error
    assert refused.is_error and refused.structured_content["code"] == "invalid_arguments"
    assert [call.arguments for call in executor.calls] == [{"title": "hello"}]
