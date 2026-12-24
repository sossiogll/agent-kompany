import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import NamedTuple

DATABASE_URL_VARIABLE = "KOMPANY_DATABASE_URL"
DATABASE_URL_PREFIX = "postgresql+psycopg://"
API_LISTEN_VARIABLE = "KOMPANY_API_LISTEN"
ALLOWED_HOSTS_VARIABLE = "KOMPANY_ALLOWED_HOSTS"
KAGENT_NAMESPACE_VARIABLE = "KOMPANY_KAGENT_NAMESPACE"
SUBSTRATE_NAMESPACE_VARIABLE = "KOMPANY_SUBSTRATE_NAMESPACE"
KOMPANY_NAMESPACE_VARIABLE = "KOMPANY_NAMESPACE"
INTERNAL_ORIGINS_VARIABLE = "KOMPANY_INTERNAL_ORIGINS"
EXTENSION_MAX_TIMEOUT_VARIABLE = "KOMPANY_EXTENSION_MAX_TIMEOUT"
EXTENSION_MAX_RESPONSE_BYTES_VARIABLE = "KOMPANY_EXTENSION_MAX_RESPONSE_BYTES"
# What the installation must always say about the extensions; the list of internal origins is the only optional one.
EXTENSION_VARIABLES = (
    KAGENT_NAMESPACE_VARIABLE,
    SUBSTRATE_NAMESPACE_VARIABLE,
    KOMPANY_NAMESPACE_VARIABLE,
    EXTENSION_MAX_TIMEOUT_VARIABLE,
    EXTENSION_MAX_RESPONSE_BYTES_VARIABLE,
)
KAGENT_HARNESS_VARIABLE = "KOMPANY_KAGENT_HARNESS"
KAGENT_MCP_SERVER_VARIABLE = "KOMPANY_KAGENT_MCP_SERVER"
KUBERNETES_API_URL_VARIABLE = "KOMPANY_KUBERNETES_API_URL"
KUBERNETES_TOKEN_FILE_VARIABLE = "KOMPANY_KUBERNETES_TOKEN_FILE"
KUBERNETES_CA_FILE_VARIABLE = "KOMPANY_KUBERNETES_CA_FILE"
KAGENT_READY_TIMEOUT_VARIABLE = "KOMPANY_KAGENT_READY_TIMEOUT"
MCP_LISTEN_VARIABLE = "KOMPANY_MCP_LISTEN"
IDP_ISSUER_VARIABLE = "KOMPANY_IDP_ISSUER"
IDP_JWKS_URL_VARIABLE = "KOMPANY_IDP_JWKS_URL"
IDP_CA_FILE_VARIABLE = "KOMPANY_IDP_CA_FILE"
MCP_AUDIENCE_VARIABLE = "KOMPANY_MCP_AUDIENCE"
KAGENT_GRPC_ADDRESS_VARIABLE = "KOMPANY_KAGENT_GRPC_ADDRESS"
KAGENT_GRPC_TIMEOUT_VARIABLE = "KOMPANY_KAGENT_GRPC_TIMEOUT"
KAGENT_MCP_TIMEOUT_VARIABLE = "KOMPANY_KAGENT_MCP_TIMEOUT"
KAGENT_WORKER_POOL_VARIABLE = "KOMPANY_KAGENT_WORKER_POOL"
KAGENT_SNAPSHOT_LOCATION_VARIABLE = "KOMPANY_KAGENT_SNAPSHOT_LOCATION"
MIN_READY_TIMEOUT = 1
MAX_READY_TIMEOUT = 3600
HTTPS_PREFIX = "https://"
MIN_GRPC_TIMEOUT = 1
MAX_GRPC_TIMEOUT = 30
MIN_CALL_TIMEOUT = 1
MAX_CALL_TIMEOUT = 3600
# The seconds of a call that are not the tool's own: 5 at least to prepare the sandbox, 1 to start the process and read
# its answer, and 1 to answer before kagent stops waiting.
CALL_OVERHEAD_SECONDS = 7
# The guest closes a process after an hour and truncates every stream past 10 MiB: a manifest cannot ask for more than the
# guest gives, whatever the installation concedes.
MAX_EXTENSION_TIMEOUT = 3600
MAX_EXTENSION_RESPONSE_BYTES = 10485760
# The audiences of kagent's own services: a token any agent holds for them would pass here if the core accepted them.
KAGENT_AUDIENCES = ("kagent-agent-info", "kagent-runtime")

# Kubernetes names: a DNS-1123 label (a namespace) and subdomain (the other objects), as the API server checks them.
DNS_LABEL = re.compile(r"[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?")
DNS_SUBDOMAIN = re.compile(rf"{DNS_LABEL.pattern}(\.{DNS_LABEL.pattern})*")
MAX_SUBDOMAIN_LENGTH = 253

# The only way to write a service of the cluster: `<service>.<namespace>.svc.cluster.local` and a port. It lives here,
# the lowest layer, because the configuration and the catalog both judge origins with it.
INTERNAL_ORIGIN = re.compile(
    rf"(http|https)://(?P<service>{DNS_LABEL.pattern})\.(?P<namespace>{DNS_LABEL.pattern})\.svc\.cluster\.local"
    r":(?P<port>[1-9][0-9]{0,4})"
)
MAX_PORT = 65535


class InternalService(NamedTuple):
    """The service of the cluster an internal origin names."""

    namespace: str
    name: str


def internal_origin_service(origin: str) -> InternalService | None:
    """The service of an origin written exactly as a service of the cluster, or None for any other text."""
    found = INTERNAL_ORIGIN.fullmatch(origin)
    if found is None or int(found["port"]) > MAX_PORT:
        return None
    return InternalService(found["namespace"], found["service"])


class ConfigError(Exception):
    """Raised when the environment does not hold a valid configuration.

    Messages carry variable names only: a value may be a secret.
    """


@dataclass(frozen=True)
class Settings:
    # Hidden from repr because the URL embeds the database password.
    database_url: str = field(repr=False)


@dataclass(frozen=True)
class ExtensionSettings:
    """What the installation concedes to the extensions; a manifest asks and cannot exceed it."""

    # The origins of the cluster an extension may reach, written exactly as `INTERNAL_ORIGIN` says; empty allows none.
    internal_origins: frozenset[str]
    # The namespaces of kagent, Substrate and Kompany: no extension reaches a service in them, whatever the list holds.
    protected_namespaces: frozenset[str]
    max_timeout_seconds: int
    max_response_bytes: int


@dataclass(frozen=True)
class ApiSettings(Settings):
    listen_host: str
    listen_port: int
    # Values the Host header may take, lowercased and with the port when the proxy sends it.
    allowed_hosts: tuple[str, ...]
    extensions: ExtensionSettings


@dataclass(frozen=True)
class McpSettings(Settings):
    listen_host: str
    listen_port: int
    # Who signs the tokens of the sessions, where its keys are, the CA that vouches for the server that gives them, and
    # the audience a token must name to be meant for the core.
    issuer: str
    jwks_url: str
    ca_file: str
    audience: str
    kagent_address: str
    # How long one question to kagent may take, in seconds.
    kagent_timeout: int
    kagent_namespace: str
    # The `timeout` of the `RemoteMCPServer` that names the core: after it kagent no longer waits for an answer.
    call_timeout: int
    extensions: ExtensionSettings


@dataclass(frozen=True)
class KagentSettings:
    """Where the agents live and how to reach the Kubernetes that holds them; every value is required."""

    namespace: str
    harness: str
    mcp_server: str
    api_url: str
    token_file: str
    ca_file: str
    # How long applying a version waits for kagent to prepare its agents, in seconds.
    ready_timeout: int
    # Where to ask kagent, without a credential, whether its API is closed, and how long to wait for the answer.
    grpc_address: str
    grpc_timeout: int
    # The pool Substrate runs the sandboxes in, and where it keeps their snapshots.
    worker_pool: str
    snapshot_location: str
    extensions: ExtensionSettings


def _require(environ: Mapping[str, str], names: tuple[str, ...]) -> None:
    missing = [name for name in names if not environ.get(name)]
    if missing:
        raise ConfigError(f"missing environment variables: {', '.join(missing)}")


def _database_url(environ: Mapping[str, str]) -> str:
    database_url = environ[DATABASE_URL_VARIABLE]
    if not database_url.startswith(DATABASE_URL_PREFIX):
        raise ConfigError(f"{DATABASE_URL_VARIABLE} must start with {DATABASE_URL_PREFIX}")
    return database_url


def _listen(environ: Mapping[str, str], variable: str) -> tuple[str, int]:
    host, _, port = environ[variable].rpartition(":")
    host = host.removeprefix("[").removesuffix("]")
    if not host or not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
        raise ConfigError(f"{variable} must be host:port with a port between 1 and 65535")
    return host, int(port)


def _allowed_hosts(value: str) -> tuple[str, ...]:
    hosts = tuple(host.strip().lower() for host in value.split(","))
    if not all(hosts):
        raise ConfigError(f"{ALLOWED_HOSTS_VARIABLE} must be a comma-separated list of non-empty hosts")
    return hosts


def load_settings(environ: Mapping[str, str]) -> Settings:
    _require(environ, (DATABASE_URL_VARIABLE,))
    return Settings(database_url=_database_url(environ))


def load_api_settings(environ: Mapping[str, str]) -> ApiSettings:
    # Every missing variable is named in one error, the extensions' too.
    _require(environ, (DATABASE_URL_VARIABLE, API_LISTEN_VARIABLE, ALLOWED_HOSTS_VARIABLE, *EXTENSION_VARIABLES))
    host, port = _listen(environ, API_LISTEN_VARIABLE)
    return ApiSettings(
        database_url=_database_url(environ),
        listen_host=host,
        listen_port=port,
        allowed_hosts=_allowed_hosts(environ[ALLOWED_HOSTS_VARIABLE]),
        extensions=load_extension_settings(environ),
    )


def _kubernetes_name(environ: Mapping[str, str], variable: str, pattern: re.Pattern[str]) -> str:
    value = environ[variable]
    if len(value) > MAX_SUBDOMAIN_LENGTH or not pattern.fullmatch(value):
        raise ConfigError(f"{variable} must be a valid Kubernetes name")
    return value


def _whole_number(environ: Mapping[str, str], variable: str, minimum: int, maximum: int, unit: str) -> int:
    value = environ[variable]
    if not value.isascii() or not value.isdigit() or not minimum <= int(value) <= maximum:
        raise ConfigError(f"{variable} must be a whole number of {unit} between {minimum} and {maximum}")
    return int(value)


def _https_url(environ: Mapping[str, str], variable: str) -> str:
    value = environ[variable]
    if not value.startswith(HTTPS_PREFIX) or len(value) == len(HTTPS_PREFIX):
        raise ConfigError(f"{variable} must start with {HTTPS_PREFIX}")
    return value


def _audience(environ: Mapping[str, str]) -> str:
    value = environ[MCP_AUDIENCE_VARIABLE]
    if value != value.strip() or value in KAGENT_AUDIENCES:
        raise ConfigError(f"{MCP_AUDIENCE_VARIABLE} must have no surrounding whitespace and not name a service of kagent")
    return value


def _internal_origins(environ: Mapping[str, str], protected: frozenset[str]) -> frozenset[str]:
    value = environ.get(INTERNAL_ORIGINS_VARIABLE, "")
    if not value.strip():
        return frozenset()
    origins = tuple(origin.strip() for origin in value.split(","))
    services = [internal_origin_service(origin) for origin in origins]
    if None in services:
        raise ConfigError(
            f"{INTERNAL_ORIGINS_VARIABLE} must be a comma-separated list of origins written as "
            "http(s)://<service>.<namespace>.svc.cluster.local:<port>"
        )
    # A list that names one of these would let an extension reach the system it runs inside: the processes do not start.
    if protected.intersection(service.namespace for service in services):
        raise ConfigError(f"{INTERNAL_ORIGINS_VARIABLE} must not name a namespace of kagent, Substrate or Kompany")
    return frozenset(origins)


def load_extension_settings(environ: Mapping[str, str]) -> ExtensionSettings:
    _require(environ, EXTENSION_VARIABLES)
    protected = frozenset(
        _kubernetes_name(environ, variable, DNS_LABEL)
        for variable in (KAGENT_NAMESPACE_VARIABLE, SUBSTRATE_NAMESPACE_VARIABLE, KOMPANY_NAMESPACE_VARIABLE)
    )
    return ExtensionSettings(
        internal_origins=_internal_origins(environ, protected),
        protected_namespaces=protected,
        max_timeout_seconds=_whole_number(environ, EXTENSION_MAX_TIMEOUT_VARIABLE, 1, MAX_EXTENSION_TIMEOUT, "seconds"),
        max_response_bytes=_whole_number(
            environ, EXTENSION_MAX_RESPONSE_BYTES_VARIABLE, 1, MAX_EXTENSION_RESPONSE_BYTES, "bytes"
        ),
    )


def _kagent_grpc(environ: Mapping[str, str]) -> tuple[str, int]:
    """Where to reach kagent over gRPC and how long to wait, for the processes that ask it something."""
    # Kept as it is written; checked as host:port because a scheme or a path would be taken for a name that does not resolve.
    _listen(environ, KAGENT_GRPC_ADDRESS_VARIABLE)
    timeout = _whole_number(environ, KAGENT_GRPC_TIMEOUT_VARIABLE, MIN_GRPC_TIMEOUT, MAX_GRPC_TIMEOUT, "seconds")
    return environ[KAGENT_GRPC_ADDRESS_VARIABLE], timeout


def _snapshot_location(environ: Mapping[str, str]) -> str:
    value = environ[KAGENT_SNAPSHOT_LOCATION_VARIABLE]
    if any(character.isspace() for character in value):
        raise ConfigError(f"{KAGENT_SNAPSHOT_LOCATION_VARIABLE} must not hold white space")
    return value


def load_kagent_settings(environ: Mapping[str, str]) -> KagentSettings:
    # The extensions' variables are named in the same error as the others; the namespace of kagent is both's.
    _require(
        environ,
        (
            *dict.fromkeys(
                (
                    KAGENT_NAMESPACE_VARIABLE,
                    KAGENT_HARNESS_VARIABLE,
                    KAGENT_MCP_SERVER_VARIABLE,
                    KUBERNETES_API_URL_VARIABLE,
                    KUBERNETES_TOKEN_FILE_VARIABLE,
                    KUBERNETES_CA_FILE_VARIABLE,
                    KAGENT_READY_TIMEOUT_VARIABLE,
                    KAGENT_GRPC_ADDRESS_VARIABLE,
                    KAGENT_GRPC_TIMEOUT_VARIABLE,
                    KAGENT_WORKER_POOL_VARIABLE,
                    KAGENT_SNAPSHOT_LOCATION_VARIABLE,
                    *EXTENSION_VARIABLES,
                )
            ),
        ),
    )
    grpc_address, grpc_timeout = _kagent_grpc(environ)
    return KagentSettings(
        namespace=_kubernetes_name(environ, KAGENT_NAMESPACE_VARIABLE, DNS_LABEL),
        harness=_kubernetes_name(environ, KAGENT_HARNESS_VARIABLE, DNS_SUBDOMAIN),
        mcp_server=_kubernetes_name(environ, KAGENT_MCP_SERVER_VARIABLE, DNS_SUBDOMAIN),
        api_url=_https_url(environ, KUBERNETES_API_URL_VARIABLE),
        token_file=environ[KUBERNETES_TOKEN_FILE_VARIABLE],
        ca_file=environ[KUBERNETES_CA_FILE_VARIABLE],
        ready_timeout=_whole_number(environ, KAGENT_READY_TIMEOUT_VARIABLE, MIN_READY_TIMEOUT, MAX_READY_TIMEOUT, "seconds"),
        grpc_address=grpc_address,
        grpc_timeout=grpc_timeout,
        worker_pool=_kubernetes_name(environ, KAGENT_WORKER_POOL_VARIABLE, DNS_SUBDOMAIN),
        snapshot_location=_snapshot_location(environ),
        extensions=load_extension_settings(environ),
    )


def _call_timeout(environ: Mapping[str, str], extensions: ExtensionSettings) -> int:
    timeout = _whole_number(environ, KAGENT_MCP_TIMEOUT_VARIABLE, MIN_CALL_TIMEOUT, MAX_CALL_TIMEOUT, "seconds")
    if extensions.max_timeout_seconds > timeout - CALL_OVERHEAD_SECONDS:
        raise ConfigError(
            f"{EXTENSION_MAX_TIMEOUT_VARIABLE} must be at least {CALL_OVERHEAD_SECONDS} seconds less than "
            f"{KAGENT_MCP_TIMEOUT_VARIABLE}"
        )
    return timeout


def load_mcp_settings(environ: Mapping[str, str]) -> McpSettings:
    # Every missing variable is named in one error; the namespace of kagent is the extensions' too.
    _require(
        environ,
        (
            *dict.fromkeys(
                (
                    DATABASE_URL_VARIABLE,
                    MCP_LISTEN_VARIABLE,
                    IDP_ISSUER_VARIABLE,
                    IDP_JWKS_URL_VARIABLE,
                    IDP_CA_FILE_VARIABLE,
                    MCP_AUDIENCE_VARIABLE,
                    KAGENT_GRPC_ADDRESS_VARIABLE,
                    KAGENT_GRPC_TIMEOUT_VARIABLE,
                    KAGENT_NAMESPACE_VARIABLE,
                    KAGENT_MCP_TIMEOUT_VARIABLE,
                    *EXTENSION_VARIABLES,
                )
            ),
        ),
    )
    host, port = _listen(environ, MCP_LISTEN_VARIABLE)
    kagent_address, kagent_timeout = _kagent_grpc(environ)
    extensions = load_extension_settings(environ)
    return McpSettings(
        database_url=_database_url(environ),
        listen_host=host,
        listen_port=port,
        issuer=_https_url(environ, IDP_ISSUER_VARIABLE),
        jwks_url=_https_url(environ, IDP_JWKS_URL_VARIABLE),
        ca_file=environ[IDP_CA_FILE_VARIABLE],
        audience=_audience(environ),
        kagent_address=kagent_address,
        kagent_timeout=kagent_timeout,
        kagent_namespace=_kubernetes_name(environ, KAGENT_NAMESPACE_VARIABLE, DNS_LABEL),
        call_timeout=_call_timeout(environ, extensions),
        extensions=extensions,
    )
