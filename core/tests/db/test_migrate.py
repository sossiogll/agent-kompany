import os
import subprocess

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text

from kompany.cli import main
from kompany.storage.tables import metadata

pytestmark = pytest.mark.db


def test_migrate_twice_does_not_fail(empty_engine, database_url):
    environ = {"KOMPANY_DATABASE_URL": database_url}
    assert main(["migrate"], environ) == 0
    assert main(["migrate"], environ) == 0
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM kompany.alembic_version")).scalar_one() == "0007"


def test_concurrent_migrate_processes_all_succeed(empty_engine, database_url):
    """The processes of an installation can start together; each runs its own `kompany migrate`."""
    environ = {**os.environ, "KOMPANY_DATABASE_URL": database_url}
    processes = [subprocess.Popen(["kompany", "migrate"], env=environ, stderr=subprocess.PIPE, text=True) for _ in range(4)]
    failures = [error for process in processes if process.wait(timeout=60) != 0 for error in [process.stderr.read()]]
    assert failures == []
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM kompany.alembic_version")).scalar_one() == "0007"


def test_tables_match_the_migrations(engine, monkeypatch):
    """tables.py repeats the schema the migrations build: the two must not drift apart."""
    with engine.connect() as connection:
        # The test role shares its name with the schema, so `$user` makes it the default one and reflection then
        # drops it from the targets of foreign keys; the core's schema is never the default of a real deployment.
        monkeypatch.setattr(engine.dialect, "default_schema_name", "public")
        connection.execute(text("SET search_path TO public"))
        context = MigrationContext.configure(connection, opts={"include_schemas": True})
        differences = [d for d in compare_metadata(context, metadata) if not _is_alembic_version(d)]
    assert differences == []


def _is_alembic_version(difference) -> bool:
    return difference[0] == "remove_table" and difference[1].name == "alembic_version"
