import re
from collections.abc import Mapping
from dataclasses import dataclass, field

DATABASE_URL_VARIABLE = "KOMPANY_DATABASE_URL"
DATABASE_URL_PREFIX = "postgresql+psycopg://"
API_LISTEN_VARIABLE = "KOMPANY_API_LISTEN"
ALLOWED_HOSTS_VARIABLE = "KOMPANY_ALLOWED_HOSTS"
KAGENT_NAMESPACE_VARIABLE = "KOMPANY_KAGENT_NAMESPACE"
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
MIN_READY_TIMEOUT = 1
MAX_READY_TIMEOUT = 3600
HTTPS_PREFIX = "https://"
MIN_GRPC_TIMEOUT = 1
MAX_GRPC_TIMEOUT = 30
# The audiences of kagent's own services: a token any agent holds for them would pass here if the core accepted them.
KAGENT_AUDIENCES = ("kagent-agent-info", "kagent-runtime")

# Kubernetes names: a DNS-1123 label (a namespace) and subdomain (the other objects), as the API server checks them.
DNS_LABEL = re.compile(r"[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?")
DNS_SUBDOMAIN = re.compile(rf"{DNS_LABEL.pattern}(\.{DNS_LABEL.pattern})*")
MAX_SUBDOMAIN_LENGTH = 253


class ConfigError(Exception):
    """Raised when the environment does not hold a valid configuration.

    Messages carry variable names only: a value may be a secret.
    """


@dataclass(frozen=True)
class Settings:
    # Hidden from repr because the URL embeds the database password.
    database_url: str = field(repr=False)


@dataclass(frozen=True)
class ApiSettings(Settings):
    listen_host: str
    listen_port: int
    # Values the Host header may take, lowercased and with the port when the proxy sends it.
    allowed_hosts: tuple[str, ...]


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
    _require(environ, (DATABASE_URL_VARIABLE, API_LISTEN_VARIABLE, ALLOWED_HOSTS_VARIABLE))
    host, port = _listen(environ, API_LISTEN_VARIABLE)
    return ApiSettings(
        database_url=_database_url(environ),
        listen_host=host,
        listen_port=port,
        allowed_hosts=_allowed_hosts(environ[ALLOWED_HOSTS_VARIABLE]),
    )


def _kubernetes_name(environ: Mapping[str, str], variable: str, pattern: re.Pattern[str]) -> str:
    value = environ[variable]
    if len(value) > MAX_SUBDOMAIN_LENGTH or not pattern.fullmatch(value):
        raise ConfigError(f"{variable} must be a valid Kubernetes name")
    return value


def _seconds(environ: Mapping[str, str], variable: str, minimum: int, maximum: int) -> int:
    value = environ[variable]
    if not value.isascii() or not value.isdigit() or not minimum <= int(value) <= maximum:
        raise ConfigError(f"{variable} must be a whole number of seconds between {minimum} and {maximum}")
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


def load_kagent_settings(environ: Mapping[str, str]) -> KagentSettings:
    _require(
        environ,
        (
            KAGENT_NAMESPACE_VARIABLE,
            KAGENT_HARNESS_VARIABLE,
            KAGENT_MCP_SERVER_VARIABLE,
            KUBERNETES_API_URL_VARIABLE,
            KUBERNETES_TOKEN_FILE_VARIABLE,
            KUBERNETES_CA_FILE_VARIABLE,
            KAGENT_READY_TIMEOUT_VARIABLE,
        ),
    )
    return KagentSettings(
        namespace=_kubernetes_name(environ, KAGENT_NAMESPACE_VARIABLE, DNS_LABEL),
        harness=_kubernetes_name(environ, KAGENT_HARNESS_VARIABLE, DNS_SUBDOMAIN),
        mcp_server=_kubernetes_name(environ, KAGENT_MCP_SERVER_VARIABLE, DNS_SUBDOMAIN),
        api_url=_https_url(environ, KUBERNETES_API_URL_VARIABLE),
        token_file=environ[KUBERNETES_TOKEN_FILE_VARIABLE],
        ca_file=environ[KUBERNETES_CA_FILE_VARIABLE],
        ready_timeout=_seconds(environ, KAGENT_READY_TIMEOUT_VARIABLE, MIN_READY_TIMEOUT, MAX_READY_TIMEOUT),
    )


def load_mcp_settings(environ: Mapping[str, str]) -> McpSettings:
    _require(
        environ,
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
        ),
    )
    host, port = _listen(environ, MCP_LISTEN_VARIABLE)
    # Kept as it is written; checked as host:port because a scheme or a path would be taken for a name that does not resolve.
    _listen(environ, KAGENT_GRPC_ADDRESS_VARIABLE)
    return McpSettings(
        database_url=_database_url(environ),
        listen_host=host,
        listen_port=port,
        issuer=_https_url(environ, IDP_ISSUER_VARIABLE),
        jwks_url=_https_url(environ, IDP_JWKS_URL_VARIABLE),
        ca_file=environ[IDP_CA_FILE_VARIABLE],
        audience=_audience(environ),
        kagent_address=environ[KAGENT_GRPC_ADDRESS_VARIABLE],
        kagent_timeout=_seconds(environ, KAGENT_GRPC_TIMEOUT_VARIABLE, MIN_GRPC_TIMEOUT, MAX_GRPC_TIMEOUT),
        kagent_namespace=_kubernetes_name(environ, KAGENT_NAMESPACE_VARIABLE, DNS_LABEL),
    )
