from alembic import context
from sqlalchemy import text

from kompany.storage.tables import SCHEMA

connection = context.config.attributes.get("connection")
if connection is None:
    raise RuntimeError("migrations run through kompany.storage.migrate.upgrade, which passes the connection")

# Alembic creates its version table before the first migration runs, so the schema must exist already.
connection.execute(text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))
context.configure(connection=connection, version_table_schema=SCHEMA)
with context.begin_transaction():
    context.run_migrations()
