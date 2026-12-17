"""The only code that talks to Kubernetes: the `Agent` objects of one namespace, over its REST API."""
import json
import ssl
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol, Self

import httpx

from kompany.kagent.agents import AgentState
from kompany.kagent.errors import KagentError, KagentErrorCode

GROUP_PATH = "/apis/api.kagent.dev/v1alpha3"
FIELD_MANAGER = "kompany"
APPLY_CONTENT_TYPE = "application/apply-patch+yaml"
TOO_MANY_REQUESTS = 429
SERVER_ERROR = 500


class Kagent(Protocol):
    def apply(self, obj: dict[str, Any]) -> None:
        """Create or update the Agent `obj` describes; applying the same object again changes nothing."""

    def delete(self, name: str) -> None:
        """Remove an Agent; one that is already absent is fine."""

    def agents(self, selector: Mapping[str, str]) -> list[AgentState]:
        """The Agents whose labels hold every pair of `selector`."""


class HttpKagent:
    """`Kagent` over httpx with the pod's ServiceAccount.

    The token is read at every request because the projected token rotates; the server certificate is verified with
    `ca_file`. The instance owns one connection pool: close it, or use it as a context manager.
    """

    def __init__(self, api_url: str, namespace: str, token_file: str, ca_file: str, timeout: float) -> None:
        self._token_file = Path(token_file)
        self._agents_path = f"{GROUP_PATH}/namespaces/{namespace}/agents"
        self._client = httpx.Client(base_url=api_url, verify=ssl.create_default_context(cafile=ca_file), timeout=httpx.Timeout(timeout))

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def apply(self, obj: dict[str, Any]) -> None:
        self._send(
            "PATCH",
            f"{self._agents_path}/{obj['metadata']['name']}",
            params={"fieldManager": FIELD_MANAGER, "force": "true"},
            content=json.dumps(obj).encode(),
            # JSON is YAML, which is what server-side apply reads.
            content_type=APPLY_CONTENT_TYPE,
        )

    def delete(self, name: str) -> None:
        self._send("DELETE", f"{self._agents_path}/{name}", accepted=(404,))

    def agents(self, selector: Mapping[str, str]) -> list[AgentState]:
        response = self._send(
            "GET", self._agents_path, params={"labelSelector": ",".join(f"{k}={v}" for k, v in selector.items())}
        )
        return [_state(item) for item in response.json()["items"]]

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
        headers = {"Authorization": f"Bearer {self._token_file.read_text().strip()}", "Accept": "application/json"}
        if content_type:
            headers["Content-Type"] = content_type
        try:
            response = self._client.request(method, path, params=params, content=content, headers=headers)
        except httpx.TransportError as error:
            # Not chained and described by its type only: the request that failed carries the token.
            raise KagentError(KagentErrorCode.UNREACHABLE, f"kagent cannot be reached: {type(error).__name__}") from None
        if response.is_success or response.status_code in accepted:
            return response
        raise _failure(response)


def _failure(response: httpx.Response) -> KagentError:
    status = response.status_code
    reason, detail = _status_fields(response)
    message = " ".join(part for part in (f"kagent answered {status}", reason, detail) if part)
    retryable = status >= SERVER_ERROR or status == TOO_MANY_REQUESTS
    return KagentError(KagentErrorCode.UNREACHABLE if retryable else KagentErrorCode.REFUSED, message, status)


def _status_fields(response: httpx.Response) -> tuple[str, str]:
    """The `reason` and `message` of a Kubernetes Status, whatever else the body holds."""
    try:
        body = response.json()
    except ValueError:
        return "", ""
    if not isinstance(body, dict):
        return "", ""
    return tuple(value if isinstance(value, str) else "" for value in (body.get("reason"), body.get("message")))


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
