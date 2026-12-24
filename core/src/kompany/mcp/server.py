"""The MCP server the agents call: the only server of tools they see.

It is stateless: every request carries the token kagent signed for the session, and the server keeps no MCP session. Who
calls is asked of kagent again each time, so a deleted session stops passing at once. Everything blocking (kagent, the
database, a tool) runs in a worker thread, and a tool runs only after its admission was committed, so a slow tool never
holds the lock of a cap nor a connection.
"""
import json
import logging
import time
from collections.abc import Awaitable, Callable, MutableMapping
from datetime import UTC, datetime
from importlib.metadata import version
from typing import Any

import anyio
import anyio.to_thread
import mcp_types as types
from mcp.server import Server, ServerRequestContext
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from mcp.shared.exceptions import MCPError
from sqlalchemy import Connection, Engine
from starlette.responses import JSONResponse, Response

from kompany.catalog import get_version
from kompany.config import McpSettings
from kompany.kagent import AgentIdentities, KagentError, KagentErrorCode
from kompany.mcp.admission import Caller, Identity, admit, identify, list_tools
from kompany.mcp.errors import AdmissionCode, ExecutionCode, ServerCode
from kompany.mcp.execution import Call, Executor
from kompany.mcp.tokens import KeysUnavailable, TokenError, TokenVerifier
from kompany.org import checked_extension

logger = logging.getLogger(__name__)

PATH = "/mcp"
# The same limit as the API's; the SDK refuses a larger body with 413 before it parses any of it.
MAX_REQUEST_BYTES = 524288
# The database pool gives at most 15 connections (5 and 10 more): requests beyond these wait for a thread, not for a
# connection, and a burst cannot take every connection from the other processes.
WORKER_THREADS = 10
# Tools run in threads of their own: slow ones must not keep the other requests from being served. Beyond these places a
# call is refused at once rather than queued, because its time is running.
EXECUTION_PLACES = 20
# JSON-RPC's code for an error of the server that the protocol does not name.
SERVER_ERROR = -32000
INTERNAL_ERROR = -32603

Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
Context = ServerRequestContext[Any]


def _now() -> datetime:
    return datetime.now(UTC)


class _Refusal(Exception):
    """The caller is not known: kagent cannot say, does not know the token, or the core never recorded the revision."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        # The code only: never the token, and what was asked is not logged either.
        logger.warning("identity refused: %s", code)


def _failure(code: str, message: str, **details: str | None) -> types.CallToolResult:
    """A refusal as the model reads it: a tool result in error, so it can change course, with the same data as structure."""
    body = {"code": code, "message": message} | {name: value for name, value in details.items() if value is not None}
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=json.dumps(body))], structured_content=body, is_error=True
    )


def _http_failure(status: int, code: ServerCode, message: str, headers: dict[str, str] | None = None) -> Response:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status, headers=headers)


def _bearer(scope: Message) -> str | None:
    """The token of the one Authorization header, or None: two headers could name two callers, so neither counts."""
    values = [value for name, value in scope["headers"] if name == b"authorization"]
    if len(values) != 1:
        return None
    parts = values[0].decode("latin-1").split(" ")
    return parts[1] if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1] else None


class McpApp:
    """The ASGI application: the checks of HTTP and of the token come first, and the SDK sees only what passed them."""

    def __init__(
        self,
        settings: McpSettings,
        engine: Engine,
        verifier: TokenVerifier,
        identities: AgentIdentities,
        executor: Executor,
        clock: Callable[[], datetime],
    ) -> None:
        self._namespace = settings.kagent_namespace
        self._engine = engine
        self._verifier = verifier
        self._identities = identities
        self._executor = executor
        self._clock = clock
        # A second less than kagent waits, so the answer gets there.
        self._call_seconds = settings.call_timeout - 1
        # Created with the event loop, which is when there is one to attach them to.
        self._limiter: anyio.CapacityLimiter | None = None
        self._places: anyio.Semaphore | None = None
        self._execution_threads: anyio.CapacityLimiter | None = None
        server = Server(
            "kompany",
            version=version("kompany"),
            on_list_tools=self._on_list_tools,
            on_call_tool=self._on_call_tool,
            # Without it the SDK calls tools/list before every tools/call, to check headers nobody here uses.
            get_tool_input_schema=lambda _: None,
        )
        self._manager = StreamableHTTPSessionManager(
            server,
            json_response=True,
            stateless=True,
            max_request_body_size=MAX_REQUEST_BYTES,
            # Every request needs a bearer token, which a browser does not have: there is nothing to rebind.
            security_settings=TransportSecuritySettings(enable_dns_rebinding_protection=False),
        )

    async def __call__(self, scope: Message, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self._lifespan(receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close"})
        else:
            await self._http(scope, receive, send)

    async def _lifespan(self, receive: Receive, send: Send) -> None:
        await receive()
        async with self._manager.run():
            self._limiter = anyio.CapacityLimiter(WORKER_THREADS)
            self._places = anyio.Semaphore(EXECUTION_PLACES)
            self._execution_threads = anyio.CapacityLimiter(EXECUTION_PLACES)
            await send({"type": "lifespan.startup.complete"})
            await receive()
        await send({"type": "lifespan.shutdown.complete"})

    async def _http(self, scope: Message, receive: Receive, send: Send) -> None:
        # From the arrival, before the token is checked: the time kagent waits is already running.
        scope.setdefault("state", {})["deadline"] = time.monotonic() + self._call_seconds
        refusal = await self._gate(scope)
        if refusal is not None:
            await refusal(scope, receive, send)
            return
        await self._manager.handle_request(scope, receive, send)

    async def _gate(self, scope: Message) -> Response | None:
        """Why the request goes no further, or None; the body is not read until the token has passed."""
        if scope["path"] != PATH:
            return _http_failure(404, ServerCode.NOT_FOUND, "not found")
        if scope["method"] != "POST":
            # The server never speaks first, and the SDK would keep a GET open without end.
            return _http_failure(405, ServerCode.METHOD_NOT_ALLOWED, "only POST is allowed", {"Allow": "POST"})
        token = _bearer(scope)
        if token is None:
            return self._unauthenticated("a bearer token is required")
        try:
            await self._in_thread(self._verifier.verify, token)
        except TokenError:
            return self._unauthenticated("the token is not valid")
        except KeysUnavailable as error:
            logger.warning("%s", error)
            return _http_failure(503, ServerCode.KEYS_UNAVAILABLE, "the keys to check the token cannot be read now")
        scope["state"]["token"] = token
        return None

    @staticmethod
    def _unauthenticated(message: str) -> Response:
        return _http_failure(401, ServerCode.UNAUTHENTICATED, message, {"WWW-Authenticate": "Bearer"})

    async def _in_thread(
        self, work: Callable[..., Any], *arguments: Any, threads: anyio.CapacityLimiter | None = None
    ) -> Any:
        return await anyio.to_thread.run_sync(work, *arguments, limiter=threads or self._limiter)

    async def _on_list_tools(self, ctx: Context, params: types.PaginatedRequestParams | None) -> types.ListToolsResult:
        return await self._handled(self._list_tools, ctx.request.state.token)

    async def _on_call_tool(self, ctx: Context, params: types.CallToolRequestParams) -> types.CallToolResult:
        state = ctx.request.state
        admitted = await self._handled(self._admit_call, state.token, state.deadline, params)
        return admitted if isinstance(admitted, types.CallToolResult) else await self._execute(admitted)

    async def _execute(self, call: Call) -> types.CallToolResult:
        try:
            self._places.acquire_nowait()
        except anyio.WouldBlock:
            message = "all the places to run tools are taken, try again"
            return _failure(ExecutionCode.EXTENSION_UNREACHABLE, message)
        try:
            # The wait for the thread cannot be cancelled, so the place is kept as long as the tool runs, even when
            # the client is gone.
            return await self._handled(self._run_tool, call, threads=self._execution_threads)
        finally:
            self._places.release()

    async def _handled(
        self, work: Callable[..., Any], *arguments: Any, threads: anyio.CapacityLimiter | None = None
    ) -> Any:
        try:
            return await self._in_thread(work, *arguments, threads=threads)
        except MCPError:
            raise
        except Exception:
            # An older protocol version sends the text of an unhandled exception to the client, and that of a database
            # error holds its statement and parameters; the client gets a fixed answer, the log the cause.
            logger.exception("unhandled error in a request")
            raise MCPError(INTERNAL_ERROR, "internal error", data={"code": ServerCode.INTERNAL_ERROR}) from None

    def _resolve(self, token: str) -> Identity:
        try:
            agent = self._identities.resolve(token)
        except KagentError as error:
            if error.code == KagentErrorCode.UNKNOWN_IDENTITY:
                raise _Refusal(ServerCode.UNKNOWN_IDENTITY, "kagent does not know this session") from None
            raise _Refusal(ServerCode.IDENTITY_UNREACHABLE, "kagent cannot say who is calling, try again") from None
        if agent.namespace != self._namespace:
            raise _Refusal(ServerCode.UNKNOWN_IDENTITY, "kagent does not know this session")
        return Identity(agent.name, agent.revision, agent.session_id)

    @staticmethod
    def _caller(connection: Connection, identity: Identity) -> Caller:
        caller = identify(connection, identity)
        if caller is None:
            raise _Refusal(AdmissionCode.UNKNOWN_REVISION, "the core has no record of the revision of this session")
        return caller

    def _list_tools(self, token: str) -> types.ListToolsResult:
        try:
            identity = self._resolve(token)
            with self._engine.connect() as connection:
                tools = list_tools(connection, self._caller(connection, identity))
        except _Refusal as refusal:
            # An error of the protocol, never an empty list: an empty list would say the agent has no tools.
            raise MCPError(SERVER_ERROR, refusal.message, data={"code": refusal.code}) from None
        return types.ListToolsResult(
            tools=[types.Tool(name=tool.name, description=tool.description, input_schema=tool.input_schema) for tool in tools]
        )

    def _admit_call(
        self, token: str, deadline: float, params: types.CallToolRequestParams
    ) -> Call | types.CallToolResult:
        """The call to run, or what to answer instead."""
        arguments = params.arguments or {}
        try:
            identity = self._resolve(token)
            with self._engine.begin() as connection:
                caller = self._caller(connection, identity)
                decision = admit(connection, caller, identity.session_id, params.name, arguments, self._clock())
        except _Refusal as refusal:
            return _failure(refusal.code, refusal.message)
        if not decision.admitted:
            return _failure(decision.code, decision.message, parameter=decision.parameter, period=decision.period)
        # A second transaction: the locks of the caps are free by now.
        with self._engine.connect() as connection:
            checked = checked_extension(connection, caller.organization_id, decision.extension, decision.version)
            if checked is None:
                return _failure(
                    ServerCode.TOOL_UNAVAILABLE,
                    "the version of the extension that provides this tool is not in force yet, try again later",
                )
            found = get_version(connection, decision.extension, decision.version)
        return Call(
            caller.organization_id, identity.session_id, found, checked, decision.tool, arguments, deadline
        )

    def _run_tool(self, call: Call) -> types.CallToolResult:
        outcome = self._executor.execute(call)
        if outcome.code is not None:
            return _failure(outcome.code, "\n".join(outcome.texts))
        return types.CallToolResult(content=[types.TextContent(type="text", text=text) for text in outcome.texts])


def create_mcp_app(
    settings: McpSettings,
    engine: Engine,
    verifier: TokenVerifier,
    identities: AgentIdentities,
    executor: Executor,
    clock: Callable[[], datetime] = _now,
) -> McpApp:
    return McpApp(settings, engine, verifier, identities, executor, clock)
