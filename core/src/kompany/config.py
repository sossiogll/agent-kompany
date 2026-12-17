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
KUBERNETES_API_URL_PREFIX = "https://"
MIN_READY_TIMEOUT = 1
MAX_READY_TIMEOUT = 3600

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


def _listen(value: str) -> tuple[str, int]:
    host, _, port = value.rpartition(":")
    host = host.removeprefix("[").removesuffix("]")
    if not host or not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
        raise ConfigError(f"{API_LISTEN_VARIABLE} must be host:port with a port between 1 and 65535")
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
    host, port = _listen(environ[API_LISTEN_VARIABLE])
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


def _ready_timeout(value: str) -> int:
    if not value.isascii() or not value.isdigit() or not MIN_READY_TIMEOUT <= int(value) <= MAX_READY_TIMEOUT:
        raise ConfigError(
            f"{KAGENT_READY_TIMEOUT_VARIABLE} must be a whole number of seconds between "
            f"{MIN_READY_TIMEOUT} and {MAX_READY_TIMEOUT}"
        )
    return int(value)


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
    api_url = environ[KUBERNETES_API_URL_VARIABLE]
    if not api_url.startswith(KUBERNETES_API_URL_PREFIX) or len(api_url) == len(KUBERNETES_API_URL_PREFIX):
        raise ConfigError(f"{KUBERNETES_API_URL_VARIABLE} must start with {KUBERNETES_API_URL_PREFIX}")
    return KagentSettings(
        namespace=_kubernetes_name(environ, KAGENT_NAMESPACE_VARIABLE, DNS_LABEL),
        harness=_kubernetes_name(environ, KAGENT_HARNESS_VARIABLE, DNS_SUBDOMAIN),
        mcp_server=_kubernetes_name(environ, KAGENT_MCP_SERVER_VARIABLE, DNS_SUBDOMAIN),
        api_url=api_url,
        token_file=environ[KUBERNETES_TOKEN_FILE_VARIABLE],
        ca_file=environ[KUBERNETES_CA_FILE_VARIABLE],
        ready_timeout=_ready_timeout(environ[KAGENT_READY_TIMEOUT_VARIABLE]),
    )
