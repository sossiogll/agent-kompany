"""The only code that talks to Kubernetes: the `Agent` objects of one namespace, over its REST API."""
import json
import ssl
from collections.abc import Generator, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Protocol, Self

import httpx

from kompany.kagent.agents import AgentState, Listing
from kompany.kagent.errors import KagentError, KagentErrorCode

GROUP_PATH = "/apis/api.kagent.dev/v1alpha3"
FIELD_MANAGER = "kompany"
APPLY_CONTENT_TYPE = "application/apply-patch+yaml"
TOO_MANY_REQUESTS = 429
SERVER_ERROR = 500
GONE = 410
# The server ends a watch at its `timeoutSeconds`; the client waits a little longer before it calls the stream dead.
WATCH_TIMEOUT_MARGIN = 10


class Kagent(Protocol):
    def apply(self, obj: dict[str, Any]) -> AgentState:
        """Create or update the Agent `obj` describes, and say what the server holds now: its `generation` is the one
        to wait for. Applying the same object again changes nothing."""

    def delete(self, name: str) -> None:
        """Remove an Agent; one that is already absent is fine."""

    def agents(self, selector: Mapping[str, str]) -> Listing:
        """The Agents whose labels hold every pair of `selector`."""

    def watch(
        self, selector: Mapping[str, str], resource_version: str, timeout_seconds: int
    ) -> Generator[AgentState]:
        """The changes to those Agents after `resource_version`, until `timeout_seconds` pass, which is a normal end.

        Closing the generator closes the stream. A version kagent no longer holds raises `kagent_expired`.
        """


class HttpKagent:
    """`Kagent` over httpx with the pod's ServiceAccount.

    The token is read at every request because the projected token rotates; the server certificate is verified with
    `ca_file`. The instance owns one connection pool: close it, or use it as a context manager.
    """

    def __init__(self, api_url: str, namespace: str, token_file: str, ca_file: str, timeout: float) -> None:
        self._token_file = Path(token_file)
        self._timeout = timeout
        self._agents_path = f"{GROUP_PATH}/namespaces/{namespace}/agents"
        self._client = httpx.Client(base_url=api_url, verify=ssl.create_default_context(cafile=ca_file), timeout=httpx.Timeout(timeout))

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def apply(self, obj: dict[str, Any]) -> AgentState:
        response = self._send(
            "PATCH",
            f"{self._agents_path}/{obj['metadata']['name']}",
            params={"fieldManager": FIELD_MANAGER, "force": "true"},
            content=json.dumps(obj).encode(),
            # JSON is YAML, which is what server-side apply reads.
            content_type=APPLY_CONTENT_TYPE,
        )
        return _state(response.json())

    def delete(self, name: str) -> None:
        self._send("DELETE", f"{self._agents_path}/{name}", accepted=(404,))

    def agents(self, selector: Mapping[str, str]) -> Listing:
        body = self._send("GET", self._agents_path, params={"labelSelector": _label_selector(selector)}).json()
        return Listing(
            states=tuple(_state(item) for item in body["items"]), resource_version=body["metadata"]["resourceVersion"]
        )

    def watch(
        self, selector: Mapping[str, str], resource_version: str, timeout_seconds: int
    ) -> Generator[AgentState]:
        params = {
            "watch": "true",
            "labelSelector": _label_selector(selector),
            "resourceVersion": resource_version,
            "timeoutSeconds": str(timeout_seconds),
            "allowWatchBookmarks": "false",
        }
        timeout = httpx.Timeout(self._timeout, read=timeout_seconds + WATCH_TIMEOUT_MARGIN)
        with _transport_errors():
            with self._client.stream(
                "GET", self._agents_path, params=params, headers=self._headers(), timeout=timeout
            ) as response:
                if not response.is_success:
                    response.read()
                    raise _failure(response)
                for line in response.iter_lines():
                    state = _event_state(line) if line else None
                    if state is not None:
                        yield state

    def _headers(self, content_type: str | None = None) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {self._token_file.read_text().strip()}", "Accept": "application/json"}
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _send(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        content: bytes | None = None,
        content_type: str | None = None,
        accepted: tuple[int, ...] = (),
    ) -> httpx.Response:
        with _transport_errors():
            response = self._client.request(
                method, path, params=params, content=content, headers=self._headers(content_type)
            )
        if response.is_success or response.status_code in accepted:
            return response
        raise _failure(response)


@contextmanager
def _transport_errors() -> Iterator[None]:
    try:
        yield
    except httpx.TransportError as error:
        # Not chained and described by its type only: the request that failed carries the token.
        raise KagentError(KagentErrorCode.UNREACHABLE, f"kagent cannot be reached: {type(error).__name__}") from None


def _label_selector(selector: Mapping[str, str]) -> str:
    return ",".join(f"{key}={value}" for key, value in selector.items())


def _failure(response: httpx.Response) -> KagentError:
    status = response.status_code
    try:
        body = response.json()
    except ValueError:
        body = None
    reason, detail = _status_fields(body)
    message = " ".join(part for part in (f"kagent answered {status}", reason, detail) if part)
    if status == GONE:
        return KagentError(KagentErrorCode.EXPIRED, message, status)
    retryable = status >= SERVER_ERROR or status == TOO_MANY_REQUESTS
    return KagentError(KagentErrorCode.UNREACHABLE if retryable else KagentErrorCode.REFUSED, message, status)


def _status_fields(body: Any) -> tuple[str, str]:
    """The `reason` and `message` of a Kubernetes Status, whatever else the body holds."""
    if not isinstance(body, dict):
        return "", ""
    return tuple(value if isinstance(value, str) else "" for value in (body.get("reason"), body.get("message")))


def _event_state(line: str) -> AgentState | None:
    """The state a watch event carries; a deletion says nothing about an Agent that is still wanted."""
    try:
        event = json.loads(line)
        kind, obj = event["type"], event["object"]
    except (ValueError, KeyError, TypeError):
        raise KagentError(KagentErrorCode.UNREACHABLE, "kagent sent a watch event that cannot be read") from None
    if kind == "ERROR":
        raise _watch_failure(obj)
    return _state(obj) if kind in ("ADDED", "MODIFIED") else None


def _watch_failure(status: Any) -> KagentError:
    code = status.get("code") if isinstance(status, dict) else None
    reason, detail = _status_fields(status)
    message = " ".join(part for part in (f"kagent ended the watch with {code}", reason, detail) if part)
    return KagentError(KagentErrorCode.EXPIRED if code == GONE else KagentErrorCode.REFUSED, message, code)


def _state(item: Mapping[str, Any]) -> AgentState:
    status = item.get("status") or {}
    return AgentState(
        name=item["metadata"]["name"],
        generation=item["metadata"].get("generation"),
        observed_generation=status.get("observedGeneration"),
        desired_revision=status.get("desiredRevision"),
        latest_successful_revision=status.get("latestSuccessfulRevision"),
        conditions=tuple(
            (c["type"], c["status"], c.get("reason"), c.get("message")) for c in status.get("conditions") or []
        ),
        warnings=tuple(status.get("warnings") or []),
    )
