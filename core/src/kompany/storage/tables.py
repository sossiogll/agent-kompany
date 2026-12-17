from sqlalchemy import BigInteger, CheckConstraint, Column, DateTime, MetaData, Table, Text

SCHEMA = "kompany"

metadata = MetaData(schema=SCHEMA)

# Mirrors the first migration; the trigger that makes it append-only lives there.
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
