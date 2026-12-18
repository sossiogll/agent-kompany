import threading
import time
import traceback
from concurrent import futures
from importlib import resources

import grpc
import pytest
from grpc_tools import protoc

from kompany.kagent import GrpcAgentIdentities, KagentError, KagentErrorCode, ResolvedAgent
from kompany.kagent.agent_identity_pb2 import AgentIdentity, ResolveAgentIdentityRequest, ResolveAgentIdentityResponse

TOKEN = "s3cret-token-value"
DETAILS = "kagent-private-details"
SERVICE = "kagent.api.v1.AgentIdentityService"


def answer(**changes) -> ResolveAgentIdentityResponse:
    fields = {"namespace": "agents", "name": "ka-0123", "session_id": "session-1", "revision": "rev-1"} | changes
    return ResolveAgentIdentityResponse(
        agent=AgentIdentity(namespace=fields["namespace"], name=fields["name"], uid="uid-1"),
        session_id=fields["session_id"],
        runtime_revision=fields["revision"],
    )


class FakeKagent:
    """A gRPC server on localhost that behaves as `behaviour` says and keeps the metadata it received."""

    def __init__(self, behaviour=None, port: int = 0) -> None:
        self.behaviour = behaviour or (lambda request, context: answer())
        self.metadata: list[dict[str, str]] = []
        self.release = threading.Event()
        self._server = grpc.server(futures.ThreadPoolExecutor(max_workers=4))
        handler = grpc.unary_unary_rpc_method_handler(
            self._handle,
            request_deserializer=ResolveAgentIdentityRequest.FromString,
            response_serializer=ResolveAgentIdentityResponse.SerializeToString,
        )
        self._server.add_generic_rpc_handlers((grpc.method_handlers_generic_handler(SERVICE, {"ResolveAgentIdentity": handler}),))
        self.port = self._server.add_insecure_port(f"127.0.0.1:{port}")
        self._server.start()

    @property
    def address(self) -> str:
        return f"127.0.0.1:{self.port}"

    def _handle(self, request, context):
        self.metadata.append(dict(context.invocation_metadata()))
        return self.behaviour(request, context)

    def stop(self) -> None:
        self.release.set()
        self._server.stop(0).wait(10)


@pytest.fixture
def kagent():
    server = FakeKagent()
    yield server
    server.stop()


def identities(kagent, timeout=5):
    return GrpcAgentIdentities(kagent.address, timeout)


def aborting(status):
    def behaviour(request, context):
        context.abort(status, DETAILS)

    return behaviour


def test_the_answer_is_the_agent_the_session_and_the_revision(kagent):
    with identities(kagent) as lookup:
        assert lookup.resolve(TOKEN) == ResolvedAgent("agents", "ka-0123", "session-1", "rev-1")


def test_the_token_goes_as_a_bearer_credential_and_nothing_else_is_sent(kagent):
    with identities(kagent) as lookup:
        lookup.resolve(TOKEN)
    (metadata,) = kagent.metadata
    assert metadata["authorization"] == f"Bearer {TOKEN}"


@pytest.mark.parametrize(
    "status", [grpc.StatusCode.UNAUTHENTICATED, grpc.StatusCode.PERMISSION_DENIED, grpc.StatusCode.NOT_FOUND]
)
def test_a_token_kagent_does_not_know_is_a_definitive_answer(status):
    server = FakeKagent(aborting(status))
    try:
        with identities(server) as lookup, pytest.raises(KagentError) as raised:
            lookup.resolve(TOKEN)
    finally:
        server.stop()
    assert raised.value.code == KagentErrorCode.UNKNOWN_IDENTITY
    assert str(raised.value) == f"kagent answered {status.name}"


@pytest.mark.parametrize(
    "status",
    [
        grpc.StatusCode.UNAVAILABLE,
        grpc.StatusCode.INTERNAL,
        grpc.StatusCode.UNIMPLEMENTED,
        grpc.StatusCode.RESOURCE_EXHAUSTED,
        grpc.StatusCode.UNKNOWN,
        grpc.StatusCode.INVALID_ARGUMENT,
    ],
)
def test_any_other_status_can_be_tried_again(status):
    server = FakeKagent(aborting(status))
    try:
        with identities(server) as lookup, pytest.raises(KagentError) as raised:
            lookup.resolve(TOKEN)
    finally:
        server.stop()
    assert raised.value.code == KagentErrorCode.UNREACHABLE


def test_an_answer_that_takes_longer_than_the_timeout_is_unreachable():
    server = FakeKagent(lambda request, context: server.release.wait(10) and answer())
    try:
        with identities(server, timeout=0.3) as lookup:
            started = time.monotonic()
            with pytest.raises(KagentError) as raised:
                lookup.resolve(TOKEN)
            assert time.monotonic() - started < 3
    finally:
        server.stop()
    assert raised.value.code == KagentErrorCode.UNREACHABLE
    assert "DEADLINE_EXCEEDED" in str(raised.value)


def test_a_server_that_is_down_is_unreachable(kagent):
    kagent.stop()
    with identities(kagent, timeout=2) as lookup, pytest.raises(KagentError) as raised:
        lookup.resolve(TOKEN)
    assert raised.value.code == KagentErrorCode.UNREACHABLE


@pytest.mark.parametrize("missing", ["namespace", "name", "session_id", "revision"])
def test_an_incomplete_answer_is_not_an_identity(missing):
    server = FakeKagent(lambda request, context: answer(**{missing: ""}))
    try:
        with identities(server) as lookup, pytest.raises(KagentError) as raised:
            lookup.resolve(TOKEN)
    finally:
        server.stop()
    assert raised.value.code == KagentErrorCode.UNREACHABLE
    assert str(raised.value) == "kagent gave an incomplete identity"


def test_an_answer_without_an_agent_is_incomplete():
    server = FakeKagent(lambda request, context: ResolveAgentIdentityResponse(session_id="s", runtime_revision="r"))
    try:
        with identities(server) as lookup, pytest.raises(KagentError, match="incomplete"):
            lookup.resolve(TOKEN)
    finally:
        server.stop()


@pytest.mark.parametrize("status", [grpc.StatusCode.UNAUTHENTICATED, grpc.StatusCode.UNAVAILABLE, grpc.StatusCode.INTERNAL])
def test_no_trace_of_a_failure_holds_the_token_or_what_kagent_said(status):
    server = FakeKagent(aborting(status))
    try:
        with identities(server) as lookup, pytest.raises(KagentError) as raised:
            lookup.resolve(TOKEN)
    finally:
        server.stop()
    error = raised.value
    trace = "".join(traceback.format_exception(error))
    assert error.__cause__ is None and error.__suppress_context__
    for text in (str(error), repr(error), trace):
        assert TOKEN not in text and DETAILS not in text


def test_the_channel_recovers_when_the_server_comes_back(kagent):
    with identities(kagent, timeout=1) as lookup:
        lookup.resolve(TOKEN)
        port = kagent.port
        kagent.stop()
        with pytest.raises(KagentError):
            lookup.resolve(TOKEN)
        revived = FakeKagent(port=port)
        try:
            deadline = time.monotonic() + 15
            while True:
                try:
                    assert lookup.resolve(TOKEN).revision == "rev-1"
                    break
                except KagentError:
                    assert time.monotonic() < deadline, "the channel did not reconnect in time"
                    time.sleep(0.2)
        finally:
            revived.stop()


# The generated code is the one the proto file makes


def test_the_generated_module_is_what_the_installed_proto_generates(tmp_path):
    package = resources.files("kompany.kagent")
    (tmp_path / "agent_identity.proto").write_text(package.joinpath("agent_identity.proto").read_text())
    assert protoc.main(["protoc", f"-I{tmp_path}", f"--python_out={tmp_path}", "agent_identity.proto"]) == 0
    assert (tmp_path / "agent_identity_pb2.py").read_text() == package.joinpath("agent_identity_pb2.py").read_text()
