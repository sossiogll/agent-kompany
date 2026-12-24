"""Sandboxes of kagent and what runs in them, over gRPC: kagent's own `SandboxService` and, through kagent, the process
and file services of the guest inside the sandbox."""
import random
import time
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any, Protocol, Self

import grpc
from google.protobuf.duration_pb2 import Duration

from kompany.kagent.channel import DEFINITIVE_STATUSES, answered, as_core, bounded, failure, open_channel
from kompany.kagent.errors import KagentError, KagentErrorCode
from kompany.kagent.guest_pb2 import (
    Process,
    ProcessOutput,
    StartProcessRequest,
    StreamProcessOutputRequest,
    WriteFileRequest,
    WriteFileResponse,
)
from kompany.kagent.kagent_api_pb2 import (
    RUNTIME_STATE_READY,
    CreateSandboxRequest,
    CreateSandboxResponse,
    DeleteSandboxRequest,
    DeleteSandboxResponse,
    ResourceReference,
    Sandbox as SandboxMessage,
)

SANDBOX_SERVICE = "/kagent.api.v1.SandboxService"
PROCESS_SERVICE = "/ateenv.v1alpha.ProcessService"
FILE_SERVICE = "/ateenv.v1alpha.FileSystemService"
SANDBOX_HEADER = "kagent-sandbox-id"
# kagent makes and deletes a sandbox while the call waits, for at most two minutes.
LIFECYCLE_TIMEOUT = 120
# The bounds of the random pause before a sandbox someone else is making is asked for again.
ABORTED_PAUSE_SECONDS = (0.2, 0.5)
CHUNK_BYTES = 256 * 1024
FILE_MODE = 0o600
STDERR_TAIL_BYTES = 4096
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
    otherwise. `within` is the seconds a whole method may take at most; with none left it is unreachable unasked."""

    def create(
        self, template: str, request_id: str, name: str, ttl_seconds: int, *, within: float | None = None
    ) -> Sandbox:
        """A ready sandbox of `template`, which kagent deletes by itself after `ttl_seconds`. The same input under the
        same `request_id` gives the same sandbox."""

    def delete(self, sandbox_id: str) -> None:
        """Delete a sandbox; one that is not there is fine."""

    def write_file(self, sandbox_id: str, path: str, content: bytes, *, within: float | None = None) -> None:
        """Write a file only its owner can read; a relative `path` is in the guest's workspace."""

    def run(
        self,
        sandbox_id: str,
        command: Sequence[str],
        timeout_seconds: int,
        max_output_bytes: int,
        *,
        within: float | None = None,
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

    def create(
        self, template: str, request_id: str, name: str, ttl_seconds: int, *, within: float | None = None
    ) -> Sandbox:
        request = CreateSandboxRequest(
            sandbox_template=ResourceReference(namespace=self._namespace, name=template),
            request_id=request_id,
            name=name,
            ttl=Duration(seconds=ttl_seconds),
        )
        found = self._create_once_made(request, bounded(LIFECYCLE_TIMEOUT, within))
        if found.state != RUNTIME_STATE_READY or not found.id or not found.prepared_revision:
            raise KagentError(KagentErrorCode.UNREACHABLE, "kagent did not give a ready sandbox")
        return Sandbox(found.id, found.prepared_revision)

    def _create_once_made(self, request: CreateSandboxRequest, duration: float) -> SandboxMessage:
        """kagent answers ABORTED while another call is making the sandbox of this `request_id`, so the same request is
        asked again until its time is over. It is the only call the core repeats: it is the only one that can be."""
        deadline = time.monotonic() + duration
        left = duration
        while left > 0:
            try:
                return self._create(request, **as_core(left)).sandbox
            except grpc.RpcError as error:
                if error.code() != grpc.StatusCode.ABORTED:
                    raise failure(error) from None
            time.sleep(max(0, min(random.uniform(*ABORTED_PAUSE_SECONDS), deadline - time.monotonic())))
            left = deadline - time.monotonic()
        raise KagentError(KagentErrorCode.UNREACHABLE, answered(grpc.StatusCode.ABORTED))

    def delete(self, sandbox_id: str) -> None:
        try:
            self._delete(DeleteSandboxRequest(sandbox_id=sandbox_id), **as_core(LIFECYCLE_TIMEOUT))
        except grpc.RpcError as error:
            if error.code() != grpc.StatusCode.NOT_FOUND:
                raise failure(error) from None

    def write_file(self, sandbox_id: str, path: str, content: bytes, *, within: float | None = None) -> None:
        duration = bounded(self._timeout, within)
        try:
            self._write(_chunks(path, content), **_in_sandbox(duration, sandbox_id))
        except grpc.RpcError as error:
            raise failure(error) from None

    def run(
        self,
        sandbox_id: str,
        command: Sequence[str],
        timeout_seconds: int,
        max_output_bytes: int,
        *,
        within: float | None = None,
    ) -> ProcessResult:
        deadline = None if within is None else time.monotonic() + within
        request = StartProcessRequest(command=command, timeout=Duration(seconds=timeout_seconds))
        duration = bounded(self._timeout, within)
        try:
            process = self._start(request, **_in_sandbox(duration, sandbox_id))
        except grpc.RpcError as error:
            raise failure(error, START_DEFINITIVE_STATUSES) from None
        left = None if deadline is None else deadline - time.monotonic()
        duration = bounded(timeout_seconds + self._timeout, left)
        return self._follow(sandbox_id, process.process_id, duration, max_output_bytes)

    def _follow(self, sandbox_id: str, process_id: str, duration: float, max_output_bytes: int) -> ProcessResult:
        request = StreamProcessOutputRequest(process_id=process_id, follow=True)
        stream = self._output(request, **_in_sandbox(duration, sandbox_id))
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
            raise failure(error) from None
        finally:
            stream.cancel()
        raise KagentError(KagentErrorCode.UNREACHABLE, "the output ended before the process did")


def _in_sandbox(duration: float, sandbox_id: str) -> dict[str, Any]:
    """The options of a call to the guest, which names the sandbox it is for."""
    return as_core(duration, (SANDBOX_HEADER, sandbox_id))


def _chunks(path: str, content: bytes) -> Iterator[WriteFileRequest]:
    """The first message says where and how, and there is one even for an empty file."""
    yield WriteFileRequest(path=path, mode=FILE_MODE, chunk=content[:CHUNK_BYTES])
    for start in range(CHUNK_BYTES, len(content), CHUNK_BYTES):
        yield WriteFileRequest(chunk=content[start : start + CHUNK_BYTES])
