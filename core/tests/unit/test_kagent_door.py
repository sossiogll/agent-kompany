import threading
from concurrent import futures

import grpc
import pytest

from kompany.kagent import KagentError, KagentErrorCode, require_closed
from kompany.kagent.door import METHOD

SERVICE, NAME = METHOD.removeprefix("/").split("/")


class Server:
    """A gRPC server that answers the method with `behaviour` and keeps the metadata and the message it received."""

    def __init__(self, behaviour) -> None:
        self.behaviour = behaviour
        self.received: list[tuple[dict[str, str], bytes]] = []
        self._server = grpc.server(futures.ThreadPoolExecutor(max_workers=2))
        handler = grpc.unary_unary_rpc_method_handler(self._handle)
        self._server.add_generic_rpc_handlers((grpc.method_handlers_generic_handler(SERVICE, {NAME: handler}),))
        port = self._server.add_insecure_port("127.0.0.1:0")
        self.address = f"127.0.0.1:{port}"
        self._server.start()

    def _handle(self, request, context):
        self.received.append((dict(context.invocation_metadata()), request))
        return self.behaviour(request, context)

    def stop(self) -> None:
        self._server.stop(0).wait(10)


def aborting(status):
    return lambda request, context: context.abort(status, "kagent-private-details")


@pytest.fixture
def serve():
    servers = []

    def start(behaviour):
        servers.append(Server(behaviour))
        return servers[-1]

    yield start
    for server in servers:
        server.stop()


def test_a_refusal_for_lack_of_credentials_is_the_proof_that_the_api_is_closed(serve):
    server = serve(aborting(grpc.StatusCode.UNAUTHENTICATED))
    require_closed(server.address, 5)


def test_the_call_carries_no_metadata_that_could_authenticate_it_and_no_message(serve):
    server = serve(aborting(grpc.StatusCode.UNAUTHENTICATED))
    require_closed(server.address, 5)
    ((metadata, message),) = server.received
    assert "authorization" not in metadata and message == b""


def test_an_answer_means_the_api_let_the_call_in(serve):
    server = serve(lambda request, context: b"")
    with pytest.raises(KagentError) as error:
        require_closed(server.address, 5)
    assert error.value.code == KagentErrorCode.OPEN == "kagent_open"


@pytest.mark.parametrize(
    "status",
    [
        grpc.StatusCode.PERMISSION_DENIED,
        grpc.StatusCode.INVALID_ARGUMENT,
        grpc.StatusCode.NOT_FOUND,
        grpc.StatusCode.UNIMPLEMENTED,
        grpc.StatusCode.INTERNAL,
        grpc.StatusCode.UNKNOWN,
    ],
)
def test_any_other_status_is_not_a_refusal_and_says_which_it_was(serve, status):
    server = serve(aborting(status))
    with pytest.raises(KagentError) as error:
        require_closed(server.address, 5)
    assert error.value.code == KagentErrorCode.OPEN
    assert status.name in str(error.value) and "private" not in str(error.value)


@pytest.mark.parametrize("status", [grpc.StatusCode.UNAVAILABLE, grpc.StatusCode.RESOURCE_EXHAUSTED])
def test_no_answer_is_not_a_proof_and_can_be_tried_again(serve, status):
    server = serve(aborting(status))
    with pytest.raises(KagentError) as error:
        require_closed(server.address, 5)
    assert error.value.code == KagentErrorCode.UNREACHABLE


def test_a_server_that_is_down_is_unreachable(serve):
    server = serve(aborting(grpc.StatusCode.UNAUTHENTICATED))
    server.stop()
    with pytest.raises(KagentError) as error:
        require_closed(server.address, 2)
    assert error.value.code == KagentErrorCode.UNREACHABLE


def test_a_server_that_does_not_answer_in_time_is_unreachable(serve):
    release = threading.Event()
    server = serve(lambda request, context: release.wait(10) and b"")
    try:
        with pytest.raises(KagentError) as error:
            require_closed(server.address, 0.3)
    finally:
        release.set()
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert "DEADLINE_EXCEEDED" in str(error.value)
