"""What every object of kagent that the core manages has in common: its kind, its name and what kagent says about it."""
import hashlib
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

API_VERSION = "api.kagent.dev/v1alpha3"
NAME_PREFIX = "ka-"
NAME_DIGEST_LENGTH = 20
MANAGED_BY = {"app.kubernetes.io/managed-by": "kompany"}
ORGANIZATION_LABEL = "kompany/organization"


class ObjectKind(StrEnum):
    """The kinds of `api.kagent.dev/v1alpha3` the core writes; the value is the `kind` of the object."""

    AGENT = "Agent"
    SANDBOX_TEMPLATE = "SandboxTemplate"
    EGRESS_POLICY = "EgressPolicy"


# The plural of each kind, which is how the REST path of the API names it.
PLURALS = {
    ObjectKind.AGENT: "agents",
    ObjectKind.SANDBOX_TEMPLATE: "sandboxtemplates",
    ObjectKind.EGRESS_POLICY: "egresspolicies",
}


@dataclass(frozen=True)
class ObjectState:
    """What kagent reports for an object; a field kagent has not written yet is None, and conditions are empty.

    The revisions are only written for the kinds kagent prepares a revision of: they stay None for the others.
    """

    name: str
    generation: int | None
    observed_generation: int | None
    desired_revision: str | None
    latest_successful_revision: str | None
    # (type, status, reason, message)
    conditions: tuple[tuple[str, str, str | None, str | None], ...]
    warnings: tuple[str, ...]


@dataclass(frozen=True)
class Listing:
    """The objects of a kind kagent holds for a selector, and the version of the list: a watch started from it misses nothing."""

    states: tuple[ObjectState, ...]
    resource_version: str


@dataclass(frozen=True)
class ServiceState:
    """What the core asks of a `Service` of the cluster: its `type`, and whether it picks pods with a selector."""

    type: str
    has_selector: bool


def object_name(*parts: str) -> str:
    """A name that fits Kubernetes' 63 characters for any ids: the same parts always give the same name."""
    return NAME_PREFIX + hashlib.sha256("/".join(parts).encode()).hexdigest()[:NAME_DIGEST_LENGTH]


def selector(organization_id: UUID) -> dict[str, str]:
    """The labels of every object the core manages for an organization: it never touches an object without them."""
    return {**MANAGED_BY, ORGANIZATION_LABEL: str(organization_id)}
