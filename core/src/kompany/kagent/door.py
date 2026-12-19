"""The check that kagent's API is closed: a call without a credential must be refused.

The core's security rests on kagent not letting an agent in without the identity its gateway gives, so it asks kagent
instead of reading its configuration.
"""
from contextlib import closing

import grpc

from kompany.kagent.errors import KagentError, KagentErrorCode

# Any method of the API that needs a credential would do; this one changes nothing.
METHOD = "/kagent.api.v1.SandboxService/ListSandboxes"
# Statuses that say the question was not answered, which is not an answer to it.
UNANSWERED = frozenset(
    {grpc.StatusCode.UNAVAILABLE, grpc.StatusCode.DEADLINE_EXCEEDED, grpc.StatusCode.RESOURCE_EXHAUSTED}
)


def _same(data: bytes) -> bytes:
    return data


def require_closed(address: str, timeout: float) -> None:
    """Return when kagent at `address` refuses a call that carries no metadata at all; raise `KagentError` otherwise.

    Only `UNAUTHENTICATED` proves it: kagent authenticates before it looks at the request, so any other answer, an
    error about the empty message included, means it let the call in. No answer is `kagent_unreachable`: the condition
    is not proved, and whoever started the process is told so.
    """
    # The message is empty, so the call needs no schema: the bytes go through as they are.
    with closing(grpc.insecure_channel(address)) as channel:
        call = channel.unary_unary(METHOD, request_serializer=_same, response_deserializer=_same)
        try:
            call(b"", timeout=timeout)
        except grpc.RpcError as error:
            status = error.code()
            if status == grpc.StatusCode.UNAUTHENTICATED:
                return
            if status in UNANSWERED:
                # Not chained and described by the status name only: the error carries kagent's details.
                raise KagentError(KagentErrorCode.UNREACHABLE, f"kagent answered {status.name}") from None
            raise _open(f"kagent answered {status.name}") from None
        else:
            raise _open("kagent answered")


def _open(answer: str) -> KagentError:
    return KagentError(KagentErrorCode.OPEN, f"{answer} to a call without a credential: its API is open")
