from collections.abc import Mapping
from dataclasses import dataclass, field

DATABASE_URL_VARIABLE = "KOMPANY_DATABASE_URL"
DATABASE_URL_PREFIX = "postgresql+psycopg://"


class ConfigError(Exception):
    """Raised when the environment does not hold a valid configuration.

    Messages carry variable names only: a value may be a secret.
    """


@dataclass(frozen=True)
class Settings:
    # Hidden from repr because the URL embeds the database password.
    database_url: str = field(repr=False)


def load_settings(environ: Mapping[str, str]) -> Settings:
    missing = [name for name in (DATABASE_URL_VARIABLE,) if not environ.get(name)]
    if missing:
        raise ConfigError(f"missing environment variables: {', '.join(missing)}")

    database_url = environ[DATABASE_URL_VARIABLE]
    if not database_url.startswith(DATABASE_URL_PREFIX):
        raise ConfigError(f"{DATABASE_URL_VARIABLE} must start with {DATABASE_URL_PREFIX}")
    return Settings(database_url=database_url)
