"""The manifest an extension publishes with its image, schema 1, as strict models.

These models are what the owner sends and what the published contract shows, so every field has a declared ceiling:
a manifest is read in full by whoever installs it. What needs more than the form of a field (the origins, the names
the sandbox reserves, the limits of the installation) is judged by `validation.validate_manifest`.
"""
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, field_validator

SCHEMA = 1

EXTENSION_NAME = re.compile(r"[a-z][a-z0-9-]{0,62}")
VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+-]{0,63}")
# No dot: the policy names a tool `<extension>.<tool>`.
TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")
MAX_TOOLS = 256
MAX_DESCRIPTION = 4096

# The key of a Secret, as Kubernetes accepts it.
CREDENTIAL_NAME = r"^[-._a-zA-Z0-9]{1,253}$"
# An HTTP token (RFC 9110): what a header name may be.
HEADER_NAME = r"^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$"
# Printable ASCII only: the prefix is written in front of the secret in a header value.
HEADER_PREFIX = r"^[\x20-\x7e]{0,64}$"
# Only a digest names an image: a tag can be moved to other content after the manifest is approved (as kagent requires).
IMAGE = r"^[^\s@]+@sha256:[a-f0-9]{64}$"
ENV_NAME = r"^[A-Z_][A-Z0-9_]{0,127}$"
# Postgres cannot store a NUL in text.
NO_NUL = r"^[^\x00]*$"

MAX_ORIGIN_LENGTH = 2048
MAX_IMAGE_LENGTH = 1024
MAX_COMMAND = 64
MAX_ARGUMENT_LENGTH = 4096
MAX_ENV = 64
MAX_ENV_VALUE_LENGTH = 4096
MAX_EGRESS = 16


class Part(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, serialize_by_alias=True)


class Credential(Part):
    """Where the installer's secret goes: the `name` of its key, the `header` that carries it, a `prefix` before it.

    The value is never in the manifest: whoever installs writes it in a Secret, and the gateway adds it to the request.
    """

    name: Annotated[str, StringConstraints(pattern=CREDENTIAL_NAME)]
    header: Annotated[str, StringConstraints(pattern=HEADER_NAME)]
    prefix: Annotated[str, StringConstraints(pattern=HEADER_PREFIX)] = ""


class Egress(Part):
    """An exact origin the extension may reach; the form is judged by `origins.check_origin`."""

    origin: Annotated[str, StringConstraints(max_length=MAX_ORIGIN_LENGTH)]
    credential: Credential | None = None


class Limits(Part):
    """What the extension declares it needs; the installation sets the ceiling, and a manifest cannot raise it."""

    timeout_seconds: Annotated[int, Field(ge=1)]
    max_response_bytes: Annotated[int, Field(ge=1)]


class ManifestTool(Part):
    """`effect` and `audience` take one value for now: another is an addition to the contract, made with its decision."""

    name: Annotated[str, StringConstraints(pattern=f"^{TOOL_NAME.pattern}$")]
    effect: Literal["read"]
    audience: Literal["agent"]
    description: Annotated[str, StringConstraints(max_length=MAX_DESCRIPTION)]
    input_schema: dict[str, JsonValue]


class ExtensionManifest(Part):
    """What an extension is and needs, in one document: the registered version never changes, and its hash covers all.

    `env` holds plain values, a placeholder in the format the server expects included, never a secret.
    """

    schema_: Literal[1] = Field(alias="schema")
    name: Annotated[str, StringConstraints(pattern=f"^{EXTENSION_NAME.pattern}$")]
    version: Annotated[str, StringConstraints(pattern=f"^{VERSION.pattern}$")]
    image: Annotated[str, StringConstraints(pattern=IMAGE, max_length=MAX_IMAGE_LENGTH)]
    transport: Literal["stdio"]
    command: Annotated[
        list[Annotated[str, StringConstraints(min_length=1, max_length=MAX_ARGUMENT_LENGTH, pattern=NO_NUL)]],
        Field(min_length=1, max_length=MAX_COMMAND),
    ]
    env: Annotated[
        dict[
            Annotated[str, StringConstraints(pattern=ENV_NAME)],
            Annotated[str, StringConstraints(max_length=MAX_ENV_VALUE_LENGTH, pattern=NO_NUL)],
        ],
        Field(max_length=MAX_ENV),
    ] = {}
    egress: Annotated[list[Egress], Field(max_length=MAX_EGRESS)] = []
    limits: Limits
    tools: Annotated[list[ManifestTool], Field(min_length=1, max_length=MAX_TOOLS)]

    @field_validator("schema_", mode="before")
    @classmethod
    def _an_integer(cls, value: object) -> object:
        # `true` equals 1 for a literal; the schema is a number the document states, not a flag.
        if type(value) is not int:
            raise ValueError("the schema must be the integer 1")
        return value
