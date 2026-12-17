from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, text

MIGRATIONS_DIR = Path(__file__).parent / "migrations"

# Serializes migrations: the processes of an installation may start, and migrate, at the same time.
MIGRATION_LOCK_KEY = 0x4B4F4D50_4D494752


def upgrade(engine: Engine) -> None:
    """Apply every migration up to head, in one transaction, one migrator at a time."""
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MIGRATION_LOCK_KEY})
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
