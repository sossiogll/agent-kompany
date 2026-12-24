"""Sandboxes of kagent and what runs in them, over gRPC: kagent's own `SandboxService` and, through kagent, the process
and file services of the guest inside the sandbox."""
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol, Self

import grpc
from google.protobuf.duration_pb2 import Duration

from kompany.kagent.channel import answered, open_channel
from kompany.kagent.credential import core_token
from kompany.kagent.errors import KagentError, KagentErrorCode
from kompany.kagent.guest_pb2 import (
    Process,
    ProcessOutput,
    StartProcessRequest,
    StreamProcessOutputRequest,
    WriteFileRequest,
    WriteFileResponse,
)
from kompany.kagent.sandbox_service_pb2 import (
    RUNTIME_STATE_READY,
    CreateSandboxRequest,
    CreateSandboxResponse,
    DeleteSandboxRequest,
    DeleteSandboxResponse,
    ResourceReference,
)

SANDBOX_SERVICE = "/kagent.api.v1.SandboxService"
PROCESS_SERVICE = "/ateenv.v1alpha.ProcessService"
FILE_SERVICE = "/ateenv.v1alpha.FileSystemService"
SANDBOX_HEADER = "kagent-sandbox-id"
# kagent makes and deletes a sandbox while the call waits, for at most two minutes.
LIFECYCLE_TIMEOUT = 120
# How much longer than its call a token stays valid, for clocks that do not agree.
TOKEN_MARGIN = 60
CHUNK_BYTES = 256 * 1024
FILE_MODE = 0o600
STDERR_TAIL_BYTES = 4096
# The statuses that say asking again would be answered the same way.
DEFINITIVE_STATUSES = frozenset(
    {
        grpc.StatusCode.INVALID_ARGUMENT,
        grpc.StatusCode.NOT_FOUND,
        grpc.StatusCode.ALREADY_EXISTS,
        grpc.StatusCode.PERMISSION_DENIED,
        grpc.StatusCode.UNAUTHENTICATED,
        grpc.StatusCode.FAILED_PRECONDITION,
        grpc.StatusCode.UNIMPLEMENTED,
        grpc.StatusCode.OUT_OF_RANGE,
    }
)
# INTERNAL is also what the guest answers when the program cannot be started.
START_DEFINITIVE_STATUSES = DEFINITIVE_STATUSES | {grpc.StatusCode.INTERNAL}


@dataclass(frozen=True)
class Sandbox:
    """A sandbox that is ready, and the revision of the template it was made from."""

    id: str
    revision: str


@dataclass(frozen=True)
class ProcessResult:
    """`stderr` holds only its end."""

    exit_code: int
    stdout: bytes
    stderr: bytes


class OutputTooLarge(Exception):
    """A process wrote more than the caller takes."""


class Sandboxes(Protocol):
    """Every method raises `KagentError`: `kagent_refused` when asking again would not help, `kagent_unreachable`
    otherwise."""

    def create(self, template: str, request_id: str, name: str, ttl_seconds: int) -> Sandbox:
        """A ready sandbox of `template`, which kagent deletes by itself after `ttl_seconds`."""

    def delete(self, sandbox_id: str) -> None:
        """Delete a sandbox; one that is not there is fine."""

    def write_file(self, sandbox_id: str, path: str, content: bytes) -> None:
        """Write a file only its owner can read; a relative `path` is in the guest's workspace."""

    def run(
        self, sandbox_id: str, command: Sequence[str], timeout_seconds: int, max_output_bytes: int
    ) -> ProcessResult:
        """Run `command` until it exits, or is killed after `timeout_seconds`; `OutputTooLarge` past `max_output_bytes`
        of standard output."""


class GrpcSandboxes:
    """`Sandboxes` over one gRPC channel; close it, or use it as a context manager. `timeout` bounds the calls that are
    not a lifecycle one."""

    def __init__(self, address: str, namespace: str, timeout: float) -> None:
        self._namespace = namespace
        self._timeout = timeout
        self._channel = open_channel(address)
        self._create = self._channel.unary_unary(
            f"{SANDBOX_SERVICE}/CreateSandbox",
            request_serializer=CreateSandboxRequest.SerializeToString,
            response_deserializer=CreateSandboxResponse.FromString,
        )
        self._delete = self._channel.unary_unary(
            f"{SANDBOX_SERVICE}/DeleteSandbox",
            request_serializer=DeleteSandboxRequest.SerializeToString,
            response_deserializer=DeleteSandboxResponse.FromString,
        )
        self._start = self._channel.unary_unary(
            f"{PROCESS_SERVICE}/StartProcess",
            request_serializer=StartProcessRequest.SerializeToString,
            response_deserializer=Process.FromString,
        )
        self._output = self._channel.unary_stream(
            f"{PROCESS_SERVICE}/StreamProcessOutput",
            request_serializer=StreamProcessOutputRequest.SerializeToString,
            response_deserializer=ProcessOutput.FromString,
        )
        self._write = self._channel.stream_unary(
            f"{FILE_SERVICE}/WriteFile",
            request_serializer=WriteFileRequest.SerializeToString,
            response_deserializer=WriteFileResponse.FromString,
        )

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._channel.close()

    def create(self, template: str, request_id: str, name: str, ttl_seconds: int) -> Sandbox:
        request = CreateSandboxRequest(
            sandbox_template=ResourceReference(namespace=self._namespace, name=template),
            request_id=request_id,
            name=name,
            ttl=Duration(seconds=ttl_seconds),
        )
        try:
            found = self._create(request, **_call(LIFECYCLE_TIMEOUT)).sandbox
        except grpc.RpcError as error:
            raise _failure(error) from None
        if found.state != RUNTIME_STATE_READY or not found.id or not found.prepared_revision:
            raise KagentError(KagentErrorCode.UNREACHABLE, "kagent did not give a ready sandbox")
        return Sandbox(found.id, found.prepared_revision)

    def delete(self, sandbox_id: str) -> None:
        try:
            self._delete(DeleteSandboxRequest(sandbox_id=sandbox_id), **_call(LIFECYCLE_TIMEOUT))
        except grpc.RpcError as error:
            if error.code() != grpc.StatusCode.NOT_FOUND:
                raise _failure(error) from None

    def write_file(self, sandbox_id: str, path: str, content: bytes) -> None:
        try:
            self._write(_chunks(path, content), **_call(self._timeout, sandbox_id))
        except grpc.RpcError as error:
            raise _failure(error) from None

    def run(
        self, sandbox_id: str, command: Sequence[str], timeout_seconds: int, max_output_bytes: int
    ) -> ProcessResult:
        request = StartProcessRequest(command=command, timeout=Duration(seconds=timeout_seconds))
        try:
            process = self._start(request, **_call(self._timeout, sandbox_id))
        except grpc.RpcError as error:
            raise _failure(error, START_DEFINITIVE_STATUSES) from None
        return self._follow(sandbox_id, process.process_id, timeout_seconds + self._timeout, max_output_bytes)

    def _follow(self, sandbox_id: str, process_id: str, duration: float, max_output_bytes: int) -> ProcessResult:
        request = StreamProcessOutputRequest(process_id=process_id, follow=True)
        stream = self._output(request, **_call(duration, sandbox_id))
        stdout, stderr = bytearray(), bytearray()
        try:
            for message in stream:
                match message.WhichOneof("output"):
                    case "stdout":
                        if len(stdout) + len(message.stdout) > max_output_bytes:
                            raise OutputTooLarge(f"the process wrote more than {max_output_bytes} bytes")
                        stdout += message.stdout
                    case "stderr":
                        stderr += message.stderr
                        del stderr[:-STDERR_TAIL_BYTES]
                    case "exit":
                        return ProcessResult(message.exit.exit_code, bytes(stdout), bytes(stderr))
        except grpc.RpcError as error:
            # The guest sends all the output it holds in one message: one over gRPC's limit ends the stream this way.
            if error.code() == grpc.StatusCode.RESOURCE_EXHAUSTED:
                raise OutputTooLarge("the process wrote more than one message holds") from None
            raise _failure(error) from None
        finally:
            stream.cancel()
        raise KagentError(KagentErrorCode.UNREACHABLE, "the output ended before the process did")


def _call(duration: float, sandbox_id: str | None = None) -> dict[str, Any]:
    """The deadline and the metadata of a call: a token made for it alone, and the sandbox a guest call is for."""
    token = core_token(datetime.now(UTC), int(duration) + TOKEN_MARGIN)
    metadata = [("authorization", f"Bearer {token}")]
    if sandbox_id is not None:
        metadata.append((SANDBOX_HEADER, sandbox_id))
    return {"timeout": duration, "metadata": metadata}


def _chunks(path: str, content: bytes) -> Iterator[WriteFileRequest]:
    """The first message says where and how, and there is one even for an empty file."""
    yield WriteFileRequest(path=path, mode=FILE_MODE, chunk=content[:CHUNK_BYTES])
    for start in range(CHUNK_BYTES, len(content), CHUNK_BYTES):
        yield WriteFileRequest(chunk=content[start : start + CHUNK_BYTES])


def _failure(error: grpc.RpcError, definitive: frozenset[grpc.StatusCode] = DEFINITIVE_STATUSES) -> KagentError:
    """Raised `from None` by whoever calls: the error carries kagent's details."""
    status = error.code()
    code = KagentErrorCode.REFUSED if status in definitive else KagentErrorCode.UNREACHABLE
    return KagentError(code, answered(status))
