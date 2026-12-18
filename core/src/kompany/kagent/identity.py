"""Who a session token belongs to, asked of kagent over gRPC.

kagent resolves the token it signed for a session into the Agent and the revision the session is pinned to; the token is
the only credential, so the core holds nothing of its own towards kagent.
"""
from dataclasses import dataclass
from typing import Protocol, Self

import grpc

from kompany.kagent.agent_identity_pb2 import ResolveAgentIdentityRequest, ResolveAgentIdentityResponse
from kompany.kagent.errors import KagentError, KagentErrorCode

METHOD = "/kagent.api.v1.AgentIdentityService/ResolveAgentIdentity"
# What kagent says when it does not know the token: it never signed it, it has expired, or the session or the Agent is gone.
UNKNOWN_STATUSES = frozenset({grpc.StatusCode.UNAUTHENTICATED, grpc.StatusCode.PERMISSION_DENIED, grpc.StatusCode.NOT_FOUND})
# By default a channel may wait up to two minutes before it tries again after kagent was down; a restart of kagent
# would then fail every request for as long.
MAX_RECONNECT_BACKOFF_MS = 5000


@dataclass(frozen=True)
class ResolvedAgent:
    namespace: str
    name: str
    session_id: str
    revision: str


class AgentIdentities(Protocol):
    def resolve(self, token: str) -> ResolvedAgent:
        """The Agent and the revision behind `token`: `unknown_identity` when kagent does not know it,
        `kagent_unreachable` when it cannot say."""


class GrpcAgentIdentities:
    """`AgentIdentities` over one gRPC channel; close it, or use it as a context manager.

    The channel is in the clear because kagent serves gRPC so inside the cluster unless it is given a certificate, and
    the token reaches the core the same way: the network policy is what guards it.
    """

    def __init__(self, address: str, timeout: float) -> None:
        self._timeout = timeout
        self._channel = grpc.insecure_channel(address, options=[("grpc.max_reconnect_backoff_ms", MAX_RECONNECT_BACKOFF_MS)])
        self._resolve = self._channel.unary_unary(
            METHOD,
            request_serializer=ResolveAgentIdentityRequest.SerializeToString,
            response_deserializer=ResolveAgentIdentityResponse.FromString,
        )

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._channel.close()

    def resolve(self, token: str) -> ResolvedAgent:
        try:
            response = self._resolve(
                ResolveAgentIdentityRequest(), metadata=(("authorization", f"Bearer {token}"),), timeout=self._timeout
            )
        except grpc.RpcError as error:
            status = error.code()
            code = KagentErrorCode.UNKNOWN_IDENTITY if status in UNKNOWN_STATUSES else KagentErrorCode.UNREACHABLE
            # Not chained and described by the status name only: the error carries kagent's details.
            raise KagentError(code, f"kagent answered {status.name}") from None
        agent = response.agent
        resolved = ResolvedAgent(agent.namespace, agent.name, response.session_id, response.runtime_revision)
        if not all((resolved.namespace, resolved.name, resolved.session_id, resolved.revision)):
            raise KagentError(KagentErrorCode.UNREACHABLE, "kagent gave an incomplete identity")
        return resolved
