import base64
import json
import threading
import time
import traceback
from concurrent import futures
from types import SimpleNamespace

import grpc
import pytest

from kompany.kagent import (
    GrpcSandboxes,
    KagentError,
    KagentErrorCode,
    OutputTooLarge,
    ProcessResult,
    Sandbox,
    sandbox_client,
)
from kompany.kagent.guest_pb2 import (
    Process,
    ProcessOutput,
    StartProcessRequest,
    StreamProcessOutputRequest,
    WriteFileRequest,
    WriteFileResponse,
)
from kompany.kagent.kagent_api_pb2 import (
    RUNTIME_STATE_FAILED,
    RUNTIME_STATE_READY,
    CreateSandboxRequest,
    CreateSandboxResponse,
    DeleteSandboxRequest,
    DeleteSandboxResponse,
    Sandbox as SandboxMessage,
)

DETAILS = "kagent-private-details"
# The method, what it takes and what it answers, and how it streams.
METHODS = {
    "kagent.api.v1.SandboxService": {
        "CreateSandbox": (grpc.unary_unary_rpc_method_handler, CreateSandboxRequest, CreateSandboxResponse),
        "DeleteSandbox": (grpc.unary_unary_rpc_method_handler, DeleteSandboxRequest, DeleteSandboxResponse),
    },
    "ateenv.v1alpha.ProcessService": {
        "StartProcess": (grpc.unary_unary_rpc_method_handler, StartProcessRequest, Process),
        "StreamProcessOutput": (grpc.unary_stream_rpc_method_handler, StreamProcessOutputRequest, ProcessOutput),
    },
    "ateenv.v1alpha.FileSystemService": {
        "WriteFile": (grpc.stream_unary_rpc_method_handler, WriteFileRequest, WriteFileResponse),
    },
}
REFUSED = {
    "INVALID_ARGUMENT", "NOT_FOUND", "ALREADY_EXISTS", "PERMISSION_DENIED", "UNAUTHENTICATED", "FAILED_PRECONDITION",
    "UNIMPLEMENTED", "OUT_OF_RANGE",
}
STATUSES = [status for status in grpc.StatusCode if status != grpc.StatusCode.OK]


def ready(**changes) -> CreateSandboxResponse:
    fields = {"id": "sandbox-1", "prepared_revision": "rev-1", "state": RUNTIME_STATE_READY} | changes
    return CreateSandboxResponse(sandbox=SandboxMessage(**fields))


def exited(code: int = 0) -> ProcessOutput:
    return ProcessOutput(exit=Process(process_id="process-1", exit_code=code))


class FakeKagent:
    """A gRPC server on localhost that answers each method as `behaviour[method]` says and keeps what it received:
    `calls` holds (method, request, metadata, seconds the client gives the call)."""

    def __init__(self) -> None:
        self.behaviour = {
            "CreateSandbox": lambda request, context: ready(),
            "DeleteSandbox": lambda request, context: DeleteSandboxResponse(),
            "StartProcess": lambda request, context: Process(process_id="process-1"),
            "StreamProcessOutput": lambda request, context: [exited()],
            "WriteFile": lambda requests, context: WriteFileResponse(),
        }
        self.calls: list[tuple] = []
        self.release = threading.Event()
        self._server = grpc.server(futures.ThreadPoolExecutor(max_workers=8))
        for service, methods in METHODS.items():
            handlers = {
                method: make(
                    self._handler(method),
                    request_deserializer=request.FromString,
                    response_serializer=response.SerializeToString,
                )
                for method, (make, request, response) in methods.items()
            }
            self._server.add_generic_rpc_handlers((grpc.method_handlers_generic_handler(service, handlers),))
        self.address = f"127.0.0.1:{self._server.add_insecure_port('127.0.0.1:0')}"
        self._server.start()

    def _handler(self, method: str):
        def handle(request, context):
            remaining = context.time_remaining()
            if method == "WriteFile":
                request = list(request)
            self.calls.append((method, request, dict(context.invocation_metadata()), remaining))
            return self.behaviour[method](request, context)

        if method != "StreamProcessOutput":
            return handle

        def stream(request, context):
            yield from handle(request, context)

        return stream

    def stop(self) -> None:
        self.release.set()
        self._server.stop(0).wait(10)


@pytest.fixture
def kagent():
    server = FakeKagent()
    yield server
    server.stop()


def client(kagent, timeout=5) -> GrpcSandboxes:
    return GrpcSandboxes(kagent.address, "agents", timeout)


def aborting(status):
    def behaviour(request, context):
        context.abort(status, DETAILS)

    return behaviour


def claims(metadata: dict[str, str]) -> dict:
    scheme, token = metadata["authorization"].split(" ")
    header, payload, signature = token.split(".")
    assert scheme == "Bearer" and signature == "" and "=" not in token
    decode = lambda part: json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    assert decode(header) == {"alg": "none", "typ": "JWT"}
    return decode(payload)


def every_call(sandboxes) -> None:
    sandboxes.create("ka-0123", "request-1", "a name", 320)
    sandboxes.write_file("sandbox-1", "file.json", b"{}")
    sandboxes.run("sandbox-1", ["/bin/true", "x"], 25, 100)
    sandboxes.delete("sandbox-1")


def test_a_sandbox_is_asked_of_the_template_in_the_namespace_and_given_with_its_revision(kagent):
    with client(kagent) as sandboxes:
        assert sandboxes.create("ka-0123", "request-1", "a name", 320) == Sandbox("sandbox-1", "rev-1")
    ((_, request, _, _),) = kagent.calls
    assert (request.sandbox_template.namespace, request.sandbox_template.name) == ("agents", "ka-0123")
    assert (request.request_id, request.name, request.ttl.seconds) == ("request-1", "a name", 320)


@pytest.mark.parametrize("changes", [{"state": RUNTIME_STATE_FAILED}, {"id": ""}, {"prepared_revision": ""}])
def test_a_sandbox_that_is_not_ready_or_incomplete_is_unreachable(kagent, changes):
    kagent.behaviour["CreateSandbox"] = lambda request, context: ready(**changes)
    with client(kagent) as sandboxes, pytest.raises(KagentError) as raised:
        sandboxes.create("ka-0123", "request-1", "a name", 320)
    assert raised.value.code == KagentErrorCode.UNREACHABLE


def test_a_sandbox_is_deleted_by_its_id_and_an_absent_one_is_fine(kagent):
    kagent.behaviour["DeleteSandbox"] = aborting(grpc.StatusCode.NOT_FOUND)
    with client(kagent) as sandboxes:
        sandboxes.delete("sandbox-1")
    assert kagent.calls[0][1].sandbox_id == "sandbox-1"


@pytest.mark.parametrize("size", [0, 10, 256 * 1024, 600 * 1024])
def test_a_file_is_written_for_its_owner_alone_in_chunks(kagent, size):
    content = bytes(range(256)) * (size // 256) + b"x" * (size % 256)
    with client(kagent) as sandboxes:
        sandboxes.write_file("sandbox-1", "file.json", content)
    ((_, requests, _, _),) = kagent.calls
    assert (requests[0].path, requests[0].mode, requests[0].seek_offset) == ("file.json", 0o600, 0)
    assert b"".join(request.chunk for request in requests) == content
    assert [len(request.chunk) for request in requests[:-1]] == [256 * 1024] * (len(requests) - 1)
    assert len(requests[-1].chunk) <= 256 * 1024


def test_a_process_is_run_with_its_timeout_and_followed_to_its_exit(kagent):
    kagent.behaviour["StreamProcessOutput"] = lambda request, context: [
        ProcessOutput(stdout=b"one "), ProcessOutput(stderr=b"bad"), ProcessOutput(stdout=b"two"), exited(3)
    ]
    with client(kagent) as sandboxes:
        assert sandboxes.run("sandbox-1", ["/bin/x", "y"], 25, 7) == ProcessResult(3, b"one two", b"bad")
    (start, stream) = kagent.calls
    assert (list(start[1].command), start[1].timeout.seconds) == (["/bin/x", "y"], 25)
    assert (stream[1].process_id, stream[1].follow) == ("process-1", True)


def test_only_the_end_of_stderr_is_kept(kagent):
    kagent.behaviour["StreamProcessOutput"] = lambda request, context: [
        ProcessOutput(stderr=b"a" * 5000), ProcessOutput(stderr=b"end"), exited()
    ]
    with client(kagent) as sandboxes:
        result = sandboxes.run("sandbox-1", ["x"], 1, 10)
    assert result.stderr == b"a" * 4093 + b"end"


@pytest.mark.parametrize("chunks", [[b"x" * 11], [b"x" * 6, b"x" * 5]])
def test_more_output_than_asked_for_stops_the_reading(kagent, chunks):
    def behaviour(request, context):
        yield from (ProcessOutput(stdout=chunk) for chunk in chunks)
        # The process goes on: the client must not wait for it.
        kagent.release.wait(10)

    kagent.behaviour["StreamProcessOutput"] = behaviour
    started = time.monotonic()
    with client(kagent) as sandboxes, pytest.raises(OutputTooLarge):
        sandboxes.run("sandbox-1", ["x"], 25, 10)
    assert time.monotonic() - started < 5


def test_a_message_over_the_limit_of_grpc_is_too_much_output(kagent):
    kagent.behaviour["StreamProcessOutput"] = lambda request, context: [ProcessOutput(stdout=b"x" * (5 << 20)), exited()]
    with client(kagent) as sandboxes, pytest.raises(OutputTooLarge):
        sandboxes.run("sandbox-1", ["x"], 1, 10 << 20)


def test_a_stream_that_ends_without_the_exit_is_unreachable(kagent):
    kagent.behaviour["StreamProcessOutput"] = lambda request, context: [ProcessOutput(stdout=b"x")]
    with client(kagent) as sandboxes, pytest.raises(KagentError) as raised:
        sandboxes.run("sandbox-1", ["x"], 1, 10)
    assert raised.value.code == KagentErrorCode.UNREACHABLE


def test_every_call_says_it_is_the_core_with_a_token_for_the_time_it_may_last_and_a_guest_call_names_the_sandbox(kagent):
    before = int(time.time())
    with client(kagent, timeout=7) as sandboxes:
        every_call(sandboxes)
    after = int(time.time())
    durations = {"CreateSandbox": 120, "DeleteSandbox": 120, "WriteFile": 7, "StartProcess": 7, "StreamProcessOutput": 32}
    assert [call[0] for call in kagent.calls] == [
        "CreateSandbox", "WriteFile", "StartProcess", "StreamProcessOutput", "DeleteSandbox"
    ]
    for method, _, metadata, remaining in kagent.calls:
        found = claims(metadata)
        assert (found["iss"], found["sub"]) == ("kompany", "core")
        assert before + durations[method] + 60 <= found["exp"] <= after + durations[method] + 60
        assert durations[method] - 5 < remaining <= durations[method] + 1
        guest = method not in ("CreateSandbox", "DeleteSandbox")
        assert metadata.get("kagent-sandbox-id") == ("sandbox-1" if guest else None)


CALLS = {
    "CreateSandbox": lambda sandboxes: sandboxes.create("ka-0123", "request-1", "a name", 320),
    "DeleteSandbox": lambda sandboxes: sandboxes.delete("sandbox-1"),
    "WriteFile": lambda sandboxes: sandboxes.write_file("sandbox-1", "file.json", b"{}"),
    "StartProcess": lambda sandboxes: sandboxes.run("sandbox-1", ["x"], 1, 10),
    "StreamProcessOutput": lambda sandboxes: sandboxes.run("sandbox-1", ["x"], 1, 10),
}


# Every method with every status, but the one that is not a failure: deleting a sandbox that is not there.
FAILURES = [
    pytest.param(method, status, id=f"{method}-{status.name}")
    for method in sorted(CALLS)
    for status in STATUSES
    if (method, status) != ("DeleteSandbox", grpc.StatusCode.NOT_FOUND)
    # Asked again rather than failed, which has its own tests.
    and (method, status) != ("CreateSandbox", grpc.StatusCode.ABORTED)
]


@pytest.mark.parametrize(("method", "status"), FAILURES)
def test_a_status_says_whether_asking_again_would_help_and_nothing_else_of_it_shows(kagent, method, status):
    kagent.behaviour[method] = aborting(status)
    too_large = (method, status) == ("StreamProcessOutput", grpc.StatusCode.RESOURCE_EXHAUSTED)
    with client(kagent) as sandboxes, pytest.raises(OutputTooLarge if too_large else KagentError) as raised:
        CALLS[method](sandboxes)
    error = raised.value
    trace = "".join(traceback.format_exception(error))
    assert [call[0] for call in kagent.calls].count(method) == 1
    assert error.__cause__ is None and error.__suppress_context__
    assert DETAILS not in trace and "Bearer" not in trace
    if too_large:
        return
    refused = REFUSED | ({"INTERNAL"} if method == "StartProcess" else set())
    assert error.code == (KagentErrorCode.REFUSED if status.name in refused else KagentErrorCode.UNREACHABLE)
    assert str(error) == f"kagent answered {status.name}"


def test_a_lifecycle_call_that_outlasts_its_time_is_unreachable(kagent, monkeypatch):
    monkeypatch.setattr(sandbox_client, "LIFECYCLE_TIMEOUT", 0.3)
    kagent.behaviour["CreateSandbox"] = lambda request, context: kagent.release.wait(10) and ready()
    with client(kagent) as sandboxes, pytest.raises(KagentError, match="DEADLINE_EXCEEDED"):
        sandboxes.create("ka-0123", "request-1", "a name", 320)


def test_a_stream_that_outlasts_the_process_and_the_timeout_is_unreachable(kagent):
    def behaviour(request, context):
        kagent.release.wait(10)
        yield exited()

    kagent.behaviour["StreamProcessOutput"] = behaviour
    started = time.monotonic()
    with client(kagent, timeout=0.3) as sandboxes, pytest.raises(KagentError, match="DEADLINE_EXCEEDED"):
        sandboxes.run("sandbox-1", ["x"], 1, 10)
    assert 1.2 < time.monotonic() - started < 5


def test_a_server_that_is_down_is_unreachable(kagent):
    kagent.stop()
    with client(kagent, timeout=2) as sandboxes, pytest.raises(KagentError) as raised:
        sandboxes.write_file("sandbox-1", "file.json", b"{}")
    assert raised.value.code == KagentErrorCode.UNREACHABLE


@pytest.fixture
def quick_retries(monkeypatch):
    monkeypatch.setattr(sandbox_client, "ABORTED_PAUSE_SECONDS", (0.01, 0.02))


def create(sandboxes, **options) -> Sandbox:
    return sandboxes.create("ka-0123", "request-1", "a name", 320, **options)


def test_callers_of_a_sandbox_that_is_being_made_ask_again_and_get_the_same_one(kagent, quick_retries):
    """As kagent: while the first request is making the sandbox, another of the same id is answered ABORTED."""
    lock, making, aborted = threading.Lock(), [], threading.Event()
    made = threading.Event()

    def behaviour(request, context):
        with lock:
            first = not making
            if first:
                making.append(request.request_id)
        if first:
            assert aborted.wait(10)
            made.set()
        elif not made.is_set():
            aborted.set()
            context.abort(grpc.StatusCode.ABORTED, DETAILS)
        return ready(id=f"sandbox-of-{request.request_id}")

    kagent.behaviour["CreateSandbox"] = behaviour
    with client(kagent) as sandboxes, futures.ThreadPoolExecutor(2) as pool:
        found = [each.result(10) for each in [pool.submit(create, sandboxes) for _ in range(2)]]
    assert found == [Sandbox("sandbox-of-request-1", "rev-1")] * 2
    requests = [request for _, request, _, _ in kagent.calls]
    assert len(requests) >= 3 and all(request == requests[0] for request in requests)


def test_each_repetition_gets_what_is_left(kagent, quick_retries):
    answers = iter([True, True, False])

    def behaviour(request, context):
        if next(answers):
            time.sleep(0.3)
            context.abort(grpc.StatusCode.ABORTED, DETAILS)
        return ready()

    kagent.behaviour["CreateSandbox"] = behaviour
    with client(kagent) as sandboxes:
        create(sandboxes, within=5)
    first, second, third = (remaining for _, _, _, remaining in kagent.calls)
    assert first > second + 0.2 and second > third + 0.2 and first <= 6


@pytest.mark.parametrize("bound", ["within", "lifecycle"])
def test_aborted_until_the_time_is_over_is_unreachable_and_stops(kagent, quick_retries, monkeypatch, bound):
    kagent.behaviour["CreateSandbox"] = aborting(grpc.StatusCode.ABORTED)
    if bound == "lifecycle":
        monkeypatch.setattr(sandbox_client, "LIFECYCLE_TIMEOUT", 0.5)
    started = time.monotonic()
    with client(kagent) as sandboxes, pytest.raises(KagentError) as raised:
        create(sandboxes, within=0.5 if bound == "within" else None)
    assert raised.value.code == KagentErrorCode.UNREACHABLE and DETAILS not in str(raised.value)
    assert 0.3 < time.monotonic() - started < 3
    assert len(kagent.calls) > 2


def test_the_pause_before_asking_again_is_between_its_bounds(kagent, monkeypatch):
    pauses, asked = [], []
    monkeypatch.setattr(sandbox_client.time, "sleep", pauses.append)
    monkeypatch.setattr(sandbox_client.random, "uniform", lambda low, high: asked.append((low, high)) or 0.3)
    answers = iter([True, False])

    def behaviour(request, context):
        if next(answers):
            context.abort(grpc.StatusCode.ABORTED, DETAILS)
        return ready()

    kagent.behaviour["CreateSandbox"] = behaviour
    with client(kagent) as sandboxes:
        create(sandboxes)
    assert asked == [(0.2, 0.5)] and pauses == [0.3]


@pytest.mark.parametrize("within", [0, -1])
def test_with_no_time_left_nothing_is_asked(kagent, within):
    with client(kagent) as sandboxes:
        for method in (
            lambda: create(sandboxes, within=within),
            lambda: sandboxes.write_file("sandbox-1", "f", b"", within=within),
            lambda: sandboxes.run("sandbox-1", ["x"], 1, 10, within=within),
        ):
            with pytest.raises(KagentError) as raised:
                method()
            assert raised.value.code == KagentErrorCode.UNREACHABLE
    assert kagent.calls == []


def test_within_shortens_every_call_and_never_lengthens_one(kagent):
    with client(kagent, timeout=7) as sandboxes:
        create(sandboxes, within=3)
        sandboxes.write_file("sandbox-1", "f", b"", within=3)
        sandboxes.write_file("sandbox-1", "f", b"", within=100)
    created, written, unbounded = (remaining for _, _, _, remaining in kagent.calls)
    assert created <= 4 and written <= 4 and 4 < unbounded <= 8


def test_within_bounds_the_start_and_the_output_together(kagent):
    def slow_start(request, context):
        time.sleep(0.6)
        return Process(process_id="process-1")

    def behaviour(request, context):
        kagent.release.wait(10)
        yield exited()

    kagent.behaviour["StartProcess"] = slow_start
    kagent.behaviour["StreamProcessOutput"] = behaviour
    started = time.monotonic()
    with client(kagent) as sandboxes, pytest.raises(KagentError, match="DEADLINE_EXCEEDED"):
        sandboxes.run("sandbox-1", ["x"], 25, 10, within=1)
    assert time.monotonic() - started < 1.4
    (_, _, _, start), (_, _, _, stream) = kagent.calls
    assert start <= 2 and stream < 0.6


def test_nothing_is_asked_once_the_time_is_over(kagent, monkeypatch):
    """A clock only the pauses move: three attempts fit in three seconds with a second between them."""
    now = [0.0]
    clock = SimpleNamespace(monotonic=lambda: now[0], sleep=lambda seconds: now.__setitem__(0, now[0] + seconds))
    monkeypatch.setattr(sandbox_client, "time", clock)
    monkeypatch.setattr(sandbox_client, "ABORTED_PAUSE_SECONDS", (1, 1))
    kagent.behaviour["CreateSandbox"] = aborting(grpc.StatusCode.ABORTED)
    with client(kagent) as sandboxes, pytest.raises(KagentError, match="ABORTED"):
        create(sandboxes, within=3)
    assert len(kagent.calls) == 3
