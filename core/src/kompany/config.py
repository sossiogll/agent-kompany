from collections.abc import Mapping
from dataclasses import dataclass, field

DATABASE_URL_VARIABLE = "KOMPANY_DATABASE_URL"
DATABASE_URL_PREFIX = "postgresql+psycopg://"
API_LISTEN_VARIABLE = "KOMPANY_API_LISTEN"
ALLOWED_HOSTS_VARIABLE = "KOMPANY_ALLOWED_HOSTS"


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
