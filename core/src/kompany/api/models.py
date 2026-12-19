from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints

from kompany.catalog import ExtensionManifest
from kompany.org import Statute

# Bounds that protect the hashing and the storage from oversized input; the access layer owns the real rules.
MAX_EMAIL_LENGTH = 320
MAX_LOGIN_PASSWORD_LENGTH = 1024
# The same limits as the database: the name of an organization and the reason of a version.
MAX_ORGANIZATION_NAME_LENGTH = 120
MAX_REASON_LENGTH = 1000
# Postgres cannot store a NUL in text.
NO_NUL = r"^[^\x00]*$"


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ErrorBody(BaseModel):
    """`path` locates a refusal in a statute document and `constraint` is the database's name for what it refused."""

    code: str
    message: str
    path: str | None = None
    constraint: str | None = None


class ErrorResponse(BaseModel):
    error: ErrorBody


class SetupState(BaseModel):
    owner_exists: bool


class SetupRequest(Request):
    code: str = Field(repr=False)
    name: str
    email: str
    password: str = Field(repr=False)


class AccountOut(BaseModel):
    id: UUID
    name: str
    email: str
    role: str


class LoginRequest(Request):
    email: str = Field(max_length=MAX_EMAIL_LENGTH)
    password: str = Field(max_length=MAX_LOGIN_PASSWORD_LENGTH, repr=False)
    transport: Literal["cookie", "bearer"]


class SessionOut(BaseModel):
    account: AccountOut
    expires_at: datetime
    # Present only for the bearer transport: a cookie session never shows its token to the page.
    token: str | None = Field(default=None, repr=False)


class CreateOrganizationRequest(Request):
    name: Annotated[str, StringConstraints(min_length=1, max_length=MAX_ORGANIZATION_NAME_LENGTH, pattern=NO_NUL)]


class Organization(BaseModel):
    """`statute_version` is the version in force, null while the organization has no statute."""

    id: UUID
    name: str
    created_at: datetime
    statute_version: int | None


class OrganizationPage(BaseModel):
    """`next` is the `after` of the following page, null on the last one."""

    items: list[Organization]
    next: UUID | None


class StatuteVersion(BaseModel):
    """An approved version: who approved which proposal and when, and the statute as it was approved."""

    version: int
    proposal_number: int
    document_hash: str
    reason: str
    approved_by: UUID
    approved_at: datetime
    document: Statute


class VersionSummary(BaseModel):
    version: int
    proposal_number: int
    document_hash: str
    reason: str
    approved_by: UUID
    approved_at: datetime


class VersionPage(BaseModel):
    """`next` is the `before` of the following page, null on the last one."""

    items: list[VersionSummary]
    next: int | None


class ChangesRequest(Request):
    document: Statute


class Change(BaseModel):
    """One difference between the statute in force and a document, with `widens` true when it gives more freedom.

    `path` names a field by the document's names joined with `.`, and an element of a collection by its id or key in
    brackets: `budget.monthly`, `extensions[github]`, `agents[dev].tools[delivery]`,
    `actions[github.create_pull_request].caps[day]` (the value of a cap is its maximum). An element that appears or
    disappears is one change at its own path, with the whole element as value.
    """

    path: str
    kind: Literal["added", "removed", "changed"]
    before: JsonValue
    after: JsonValue
    widens: bool


class ExtensionOrigin(BaseModel):
    """An origin the version may reach, and the name of the key of the credential it is given, null when it has none."""

    origin: str
    credential: str | None


class ExtensionToolEffect(BaseModel):
    name: str
    effect: Literal["read"]


class ExtensionChange(BaseModel):
    """An extension the document adds or moves to another version, with what whoever approves must see of it: where
    it can go, with which credential, and what its tools do (ADR 0005). Extensions removed or unchanged are not here.
    """

    name: str
    version: str
    origins: list[ExtensionOrigin]
    tools: list[ExtensionToolEffect]


class Changes(BaseModel):
    """`base_version` is the version in force the changes are against, null while there is no statute.

    `extensions` lists, by name, the extensions of the document that are new or on another version than in the statute
    in force: the domains, credentials and tools of the versions the approval would put to work.
    """

    base_version: int | None
    changes: list[Change]
    extensions: list[ExtensionChange]


Reason = Annotated[str, StringConstraints(max_length=MAX_REASON_LENGTH, pattern=NO_NUL)]


class SaveStatuteRequest(Request):
    """`base_version` is the version in force the document was written from, null when there was none."""

    document: Statute
    base_version: Annotated[int, Field(ge=1)] | None
    reason: Reason


class ReapplyStatuteRequest(Request):
    """`base_version` is the latest approved version, which must be in force: it is saved again as it is."""

    base_version: Annotated[int, Field(ge=1)]
    reason: Reason


class DeploymentTools(BaseModel):
    """The tools an agent has in a phase: `free` ones run at once, `approval` ones wait for the owner's yes."""

    free: list[str]
    approval: list[str]


class DeploymentAgent(BaseModel):
    """What kagent prepared for an agent in a phase: its `kagent_name`, the `revision` that runs, and its tools."""

    agent_id: str
    phase_id: str
    kagent_name: str
    revision: str
    tools: DeploymentTools


class Deployment(BaseModel):
    """How far an approved version is on its way to being what the agents run.

    `pending` waits for the runs process, which takes it when its time has come (`next_attempt_at` is set after an
    attempt that failed and will be made again). `applying` is being written to kagent and awaited. `in_force` is what
    the agents run, and `agents` lists what kagent prepared for each of them. `rejected` says why in `error_code` and
    `error_message`: kagent refused it, and it stays so until the owner asks to retry. `superseded` was replaced by a
    newer approval; a rejection keeps its reason. `attempts` counts the attempts made since the last retry.
    """

    version: int
    state: Literal["pending", "applying", "in_force", "rejected", "superseded"]
    error_code: str | None
    error_message: str | None
    attempts: int
    updated_at: datetime
    in_force_at: datetime | None
    next_attempt_at: datetime | None
    agents: list[DeploymentAgent]


class DeploymentOverview(BaseModel):
    """`latest` is the deployment of the highest approved version and `in_force` the one the agents run: the same when
    the latest is in force, and null while there is none (no statute, or none in force yet)."""

    latest: Deployment | None
    in_force: Deployment | None


class RegisteredExtension(BaseModel):
    """A registered version: its manifest as it was read back, the hash that names the whole of it, and when."""

    manifest: ExtensionManifest
    content_hash: str
    registered_at: datetime


class ExtensionVersionSummary(BaseModel):
    name: str
    version: str
    content_hash: str
    registered_at: datetime


class ExtensionPage(BaseModel):
    """`next` is the `after` of the following page, `<extension>/<version>`, null on the last one."""

    items: list[ExtensionVersionSummary]
    next: str | None
