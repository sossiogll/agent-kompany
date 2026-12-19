"""The only code that talks to Kubernetes: the objects of kagent in one namespace and the services of the cluster, over its REST API."""
import json
import ssl
from collections.abc import Generator, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Protocol, Self

import httpx

from kompany.kagent.errors import KagentError, KagentErrorCode
from kompany.kagent.objects import PLURALS, Listing, ObjectKind, ObjectState, ServiceState

GROUP_PATH = "/apis/api.kagent.dev/v1alpha3"
CORE_PATH = "/api/v1"
FIELD_MANAGER = "kompany"
APPLY_CONTENT_TYPE = "application/apply-patch+yaml"
TOO_MANY_REQUESTS = 429
SERVER_ERROR = 500
GONE = 410
NOT_FOUND = 404
# The server ends a watch at its `timeoutSeconds`; the client waits a little longer before it calls the stream dead.
WATCH_TIMEOUT_MARGIN = 10


class Kagent(Protocol):
    def apply(self, obj: dict[str, Any]) -> ObjectState:
        """Create or update the object `obj` describes, of the kind it names, and say what the server holds now: its
        `generation` is the one to wait for. Applying the same object again changes nothing."""

    def delete(self, kind: ObjectKind, name: str) -> None:
        """Remove an object; one that is already absent is fine."""

    def listing(self, kind: ObjectKind, selector: Mapping[str, str]) -> Listing:
        """The objects of a kind whose labels hold every pair of `selector`."""

    def watch(
        self, kind: ObjectKind, selector: Mapping[str, str], resource_version: str, timeout_seconds: int
    ) -> Generator[ObjectState]:
        """The changes to those objects after `resource_version`, until `timeout_seconds` pass, which is a normal end.

        Closing the generator closes the stream. A version kagent no longer holds raises `kagent_expired`.
        """

    def service(self, namespace: str, name: str) -> ServiceState | None:
        """The `Service` of a namespace, or None when there is none."""


class HttpKagent:
    """`Kagent` over httpx with the pod's ServiceAccount.

    The token is read at every request because the projected token rotates; the server certificate is verified with
    `ca_file`. The instance owns one connection pool: close it, or use it as a context manager.
    """

    def __init__(self, api_url: str, namespace: str, token_file: str, ca_file: str, timeout: float) -> None:
        self._token_file = Path(token_file)
        self._timeout = timeout
        self._namespace = namespace
        self._client = httpx.Client(base_url=api_url, verify=ssl.create_default_context(cafile=ca_file), timeout=httpx.Timeout(timeout))

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def apply(self, obj: dict[str, Any]) -> ObjectState:
        response = self._send(
            "PATCH",
            f"{self._path(ObjectKind(obj['kind']))}/{obj['metadata']['name']}",
            params={"fieldManager": FIELD_MANAGER, "force": "true"},
            content=json.dumps(obj).encode(),
            # JSON is YAML, which is what server-side apply reads.
            content_type=APPLY_CONTENT_TYPE,
        )
        return _state(response.json())

    def delete(self, kind: ObjectKind, name: str) -> None:
        self._send("DELETE", f"{self._path(kind)}/{name}", accepted=(NOT_FOUND,))

    def listing(self, kind: ObjectKind, selector: Mapping[str, str]) -> Listing:
        body = self._send("GET", self._path(kind), params={"labelSelector": _label_selector(selector)}).json()
        return Listing(
            states=tuple(_state(item) for item in body["items"]), resource_version=body["metadata"]["resourceVersion"]
        )

    def watch(
        self, kind: ObjectKind, selector: Mapping[str, str], resource_version: str, timeout_seconds: int
    ) -> Generator[ObjectState]:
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
                "GET", self._path(kind), params=params, headers=self._headers(), timeout=timeout
            ) as response:
                if not response.is_success:
                    response.read()
                    raise _failure(response)
                for line in response.iter_lines():
                    state = _event_state(line) if line else None
                    if state is not None:
                        yield state

    def service(self, namespace: str, name: str) -> ServiceState | None:
        response = self._send("GET", f"{CORE_PATH}/namespaces/{namespace}/services/{name}", accepted=(NOT_FOUND,))
        return None if response.status_code == NOT_FOUND else _service_state(response.json())

    def _path(self, kind: ObjectKind) -> str:
        return f"{GROUP_PATH}/namespaces/{self._namespace}/{PLURALS[kind]}"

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


def _event_state(line: str) -> ObjectState | None:
    """The state a watch event carries; a deletion says nothing about an object that is still wanted."""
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


def _state(item: Mapping[str, Any]) -> ObjectState:
    status = item.get("status") or {}
    return ObjectState(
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


def _service_state(item: Mapping[str, Any]) -> ServiceState:
    """The type and the selector of a Service; a Service that says no type is not read, because the API always does."""
    spec = item.get("spec")
    if not isinstance(spec, dict) or not isinstance(spec.get("type"), str):
        raise KagentError(KagentErrorCode.UNREACHABLE, "kagent sent a service that cannot be read")
    return ServiceState(type=spec["type"], has_selector=bool(spec.get("selector")))
