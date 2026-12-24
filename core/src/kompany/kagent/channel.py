"""What every gRPC client of kagent shares: how its channel is opened, how long a call may take, what says it is the core
that calls, and how a failed call is described."""
import math
from datetime import UTC, datetime
from typing import Any

import grpc

from kompany.kagent.credential import core_token
from kompany.kagent.errors import KagentError, KagentErrorCode

# By default a channel may wait up to two minutes before it tries again after kagent was down; a restart of kagent
# would then fail every request for as long.
MAX_RECONNECT_BACKOFF_MS = 5000
# How much longer than its call a token stays valid, for clocks that do not agree.
TOKEN_MARGIN = 60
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


def open_channel(address: str) -> grpc.Channel:
    """A channel in the clear, as kagent serves gRPC inside the cluster unless it is given a certificate."""
    return grpc.insecure_channel(address, options=[("grpc.max_reconnect_backoff_ms", MAX_RECONNECT_BACKOFF_MS)])


def bounded(default: float, within: float | None) -> float:
    """The seconds a call may take: its own bound, or less when the caller has less left. With nothing left kagent is
    not asked at all."""
    if within is None:
        return default
    if within <= 0:
        raise KagentError(KagentErrorCode.UNREACHABLE, "no time is left to ask kagent")
    return min(default, within)


def as_core(duration: float, *metadata: tuple[str, str]) -> dict[str, Any]:
    """The deadline and the metadata of a call of the core: a token made for it alone, and whatever else it needs."""
    token = core_token(datetime.now(UTC), math.ceil(duration) + TOKEN_MARGIN)
    return {"timeout": duration, "metadata": [("authorization", f"Bearer {token}"), *metadata]}


def answered(status: grpc.StatusCode) -> str:
    """The status name only: what else a gRPC error holds is kagent's details."""
    return f"kagent answered {status.name}"


def failure(error: grpc.RpcError, definitive: frozenset[grpc.StatusCode] = DEFINITIVE_STATUSES) -> KagentError:
    """Raised `from None` by whoever calls: the error carries kagent's details."""
    status = error.code()
    code = KagentErrorCode.REFUSED if status in definitive else KagentErrorCode.UNREACHABLE
    return KagentError(code, answered(status))
