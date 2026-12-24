"""The egress kagent grants to the sandboxes of a template, read over gRPC: the policies the template lists and the policy
itself. The core only reads them here: `runs` writes them through the Kubernetes API."""
from typing import Any, Protocol, Self

import grpc
from google.protobuf.json_format import MessageToDict

from kompany.kagent.channel import as_core, bounded, failure, open_channel
from kompany.kagent.errors import KagentError, KagentErrorCode
from kompany.kagent.kagent_api_pb2 import (
    GetEgressPolicyRequest,
    GetEgressPolicyResponse,
    ListSandboxTemplatesRequest,
    ListSandboxTemplatesResponse,
    ResourceReference,
    StructuredObject,
)

GET_POLICY = "/kagent.api.v1.EgressPolicyService/GetEgressPolicy"
LIST_TEMPLATES = "/kagent.api.v1.SandboxTemplateService/ListSandboxTemplates"


class EgressRules(Protocol):
    """Both raise `KagentError` as `Sandboxes` does; `within` is the seconds they may take at most. An answer that
    cannot be read is unreachable, never taken for one without policies."""

    def policy(self, name: str, within: float | None = None) -> dict[str, Any] | None:
        """The `spec` of the `EgressPolicy`, or None when there is none."""

    def template_policies(self, name: str, within: float | None = None) -> tuple[str, ...] | None:
        """The names of the policies the `SandboxTemplate` refers to, or None when there is no such template."""


class GrpcEgressRules:
    """`EgressRules` over one gRPC channel; close it, or use it as a context manager. `timeout` bounds every call."""

    def __init__(self, address: str, namespace: str, timeout: float) -> None:
        self._namespace = namespace
        self._timeout = timeout
        self._channel = open_channel(address)
        self._get_policy = self._channel.unary_unary(
            GET_POLICY,
            request_serializer=GetEgressPolicyRequest.SerializeToString,
            response_deserializer=GetEgressPolicyResponse.FromString,
        )
        self._list_templates = self._channel.unary_unary(
            LIST_TEMPLATES,
            request_serializer=ListSandboxTemplatesRequest.SerializeToString,
            response_deserializer=ListSandboxTemplatesResponse.FromString,
        )

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        self._channel.close()

    def policy(self, name: str, within: float | None = None) -> dict[str, Any] | None:
        request = GetEgressPolicyRequest(ref=ResourceReference(namespace=self._namespace, name=name))
        duration = bounded(self._timeout, within)
        try:
            response = self._get_policy(request, **as_core(duration))
        except grpc.RpcError as error:
            if error.code() == grpc.StatusCode.NOT_FOUND:
                return None
            raise failure(error) from None
        return _spec(response.egress_policy.resource)

    def template_policies(self, name: str, within: float | None = None) -> tuple[str, ...] | None:
        # kagent has no call that reads one template.
        request = ListSandboxTemplatesRequest(namespace=self._namespace)
        duration = bounded(self._timeout, within)
        try:
            response = self._list_templates(request, **as_core(duration))
        except grpc.RpcError as error:
            raise failure(error) from None
        for template in response.sandbox_templates:
            if template.ref.name == name:
                return _policy_names(_spec(template.resource))
        return None


def _spec(resource: StructuredObject) -> dict[str, Any]:
    spec = MessageToDict(resource.value).get("spec")
    if not isinstance(spec, dict):
        raise KagentError(KagentErrorCode.UNREACHABLE, "kagent gave an object without a spec")
    return spec


def _policy_names(spec: dict[str, Any]) -> tuple[str, ...]:
    refs = spec.get("egressPolicyRefs", [])
    if not isinstance(refs, list) or not all(
        isinstance(ref, dict) and isinstance(ref.get("name"), str) and ref["name"] for ref in refs
    ):
        raise KagentError(KagentErrorCode.UNREACHABLE, "kagent gave a template whose policies cannot be read")
    return tuple(ref["name"] for ref in refs)
