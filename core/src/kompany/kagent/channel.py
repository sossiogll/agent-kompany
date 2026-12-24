"""What every gRPC client of kagent shares: how its channel is opened and how a failed call is described."""
import grpc

# By default a channel may wait up to two minutes before it tries again after kagent was down; a restart of kagent
# would then fail every request for as long.
MAX_RECONNECT_BACKOFF_MS = 5000


def open_channel(address: str) -> grpc.Channel:
    """A channel in the clear, as kagent serves gRPC inside the cluster unless it is given a certificate."""
    return grpc.insecure_channel(address, options=[("grpc.max_reconnect_backoff_ms", MAX_RECONNECT_BACKOFF_MS)])


def answered(status: grpc.StatusCode) -> str:
    """The status name only: what else a gRPC error holds is kagent's details."""
    return f"kagent answered {status.name}"
