"""The `SandboxTemplate` and `EgressPolicy` objects of an extension: what the core wants written.

A template says what runs in the sandbox, and its policy says where the sandbox may connect and with which
credential. They are named alike so that one is found from the other.
"""
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from kompany.kagent.objects import API_VERSION, ObjectKind


@dataclass(frozen=True)
class DestinationCredential:
    """The key of the Secret that holds the credential, the `header` that carries it and the `prefix` before it."""

    name: str
    header: str
    prefix: str


@dataclass(frozen=True)
class Destination:
    """An exact origin the sandbox may reach, with the credential the gateway adds to its requests, if any."""

    origin: str
    credential: DestinationCredential | None


@dataclass(frozen=True)
class TemplateSpec:
    """`secret_name` names the Secret the credentials of the destinations are read from, one key for each."""

    name: str
    labels: Mapping[str, str]
    annotations: Mapping[str, str]
    image: str
    env: Mapping[str, str]
    destinations: tuple[Destination, ...]
    secret_name: str


def render_policy(spec: TemplateSpec, namespace: str) -> dict[str, Any]:
    """The `EgressPolicy` of `spec`, which has the name of its template.

    The core writes none for a template without destinations: kagent refuses an empty policy, and a template that
    refers to none has no way out.
    """
    return {
        **_header(ObjectKind.EGRESS_POLICY, spec, namespace),
        "spec": {"destinations": [_destination(destination, spec.secret_name) for destination in spec.destinations]},
    }


def render_template(spec: TemplateSpec, namespace: str, worker_pool: str, snapshot_location: str) -> dict[str, Any]:
    """The `SandboxTemplate` of `spec`; it refers to its policy only when there is one."""
    body: dict[str, Any] = {
        "workload": {"image": spec.image},
        "env": [{"name": name, "value": value} for name, value in sorted(spec.env.items())],
        "substrate": {"workerPoolRef": {"name": worker_pool}, "snapshotPolicy": {"location": snapshot_location}},
    }
    if spec.destinations:
        body["egressPolicyRefs"] = [{"name": spec.name}]
    return {**_header(ObjectKind.SANDBOX_TEMPLATE, spec, namespace), "spec": body}


def _header(kind: ObjectKind, spec: TemplateSpec, namespace: str) -> dict[str, Any]:
    return {
        "apiVersion": API_VERSION,
        "kind": kind,
        "metadata": {
            "name": spec.name,
            "namespace": namespace,
            "labels": dict(spec.labels),
            "annotations": dict(spec.annotations),
        },
    }


def _destination(destination: Destination, secret_name: str) -> dict[str, Any]:
    found: dict[str, Any] = {"origin": destination.origin}
    credential = destination.credential
    if credential is not None:
        authentication: dict[str, Any] = {"header": credential.header}
        if credential.prefix:
            authentication["prefix"] = credential.prefix
        authentication["secretKeyRef"] = {"name": secret_name, "key": credential.name}
        found["authentication"] = authentication
    return found
