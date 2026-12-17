from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    MetaData,
    Table,
    Text,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB

SCHEMA = "kompany"

metadata = MetaData(schema=SCHEMA)

# Mirrors the migrations; the trigger that makes the event table append-only lives in the first one.
event = Table(
    "event",
    metadata,
    Column("seq", BigInteger, primary_key=True, autoincrement=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Column("kind", Text, nullable=False),
    Column("data", Text, nullable=False),
    Column("prev_hash", Text, nullable=False),
    Column("hash", Text, nullable=False, unique=True),
    CheckConstraint("seq >= 1"),
    CheckConstraint("kind <> ''"),
    CheckConstraint("char_length(prev_hash) = 64"),
    CheckConstraint("char_length(hash) = 64"),
)

account = Table(
    "account",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("name", Text, nullable=False),
    Column("email", Text, nullable=False, unique=True),
    Column("password_hash", Text, nullable=False),
    Column("role", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("name <> ''"),
    CheckConstraint("email = lower(email)"),
    CheckConstraint("role IN ('owner')"),
    Index("account_one_owner", "role", unique=True, postgresql_where=text("role = 'owner'")),
)

setup_code = Table(
    "setup_code",
    metadata,
    Column("code_hash", Text, primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

api_session = Table(
    "api_session",
    metadata,
    Column("token_hash", Text, primary_key=True),
    Column("account_id", Uuid, ForeignKey(account.c.id, ondelete="CASCADE"), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("last_used_at", DateTime(timezone=True), nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Index("api_session_account_id_idx", "account_id"),
    Index("api_session_expires_at_idx", "expires_at"),
)

login_failure = Table(
    "login_failure",
    metadata,
    Column("email", Text, nullable=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Index("login_failure_email_at_idx", "email", "at"),
    Index("login_failure_at_idx", "at"),
)

# Mirrors the migration; the triggers that make a registered version immutable live there.
extension_version = Table(
    "extension_version",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("content_hash", Text, nullable=False),
    Column("registered_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("extension ~ '^[a-z][a-z0-9-]{0,62}$'"),
    CheckConstraint("version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$'"),
    CheckConstraint("char_length(content_hash) = 64"),
)

catalog_tool = Table(
    "catalog_tool",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("name", Text, primary_key=True),
    Column("description", Text, nullable=False),
    Column("input_schema", JSONB, nullable=False),
    ForeignKeyConstraint(
        ["extension", "version"], [extension_version.c.extension, extension_version.c.version], ondelete="CASCADE"
    ),
    CheckConstraint("name ~ '^[A-Za-z0-9_-]{1,64}$'"),
    CheckConstraint("char_length(description) <= 4096"),
    CheckConstraint("jsonb_typeof(input_schema) = 'object'"),
)

catalog_tool_parameter = Table(
    "catalog_tool_parameter",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("tool", Text, primary_key=True),
    Column("name", Text, primary_key=True),
    ForeignKeyConstraint(
        ["extension", "version", "tool"],
        [catalog_tool.c.extension, catalog_tool.c.version, catalog_tool.c.name],
        ondelete="CASCADE",
    ),
    CheckConstraint("char_length(name) BETWEEN 1 AND 128"),
)
