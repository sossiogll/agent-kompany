from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    MetaData,
    Table,
    Text,
    Uuid,
    text,
)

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
