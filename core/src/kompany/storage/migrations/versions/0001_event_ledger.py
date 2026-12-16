"""Create the schema and the append-only event table.

Revision ID: 0001
Revises:
"""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS kompany")
    op.execute(
        """
        CREATE TABLE kompany.event (
            seq BIGINT PRIMARY KEY CHECK (seq >= 1),
            at TIMESTAMPTZ NOT NULL,
            kind TEXT NOT NULL CHECK (kind <> ''),
            data TEXT NOT NULL,
            prev_hash TEXT NOT NULL CHECK (char_length(prev_hash) = 64),
            hash TEXT NOT NULL UNIQUE CHECK (char_length(hash) = 64)
        )
        """
    )
    op.execute(
        """
        CREATE FUNCTION kompany.reject_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.event is append-only: % is not allowed', TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER event_reject_row_change
            BEFORE UPDATE OR DELETE ON kompany.event
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_event_change()
        """
    )
    op.execute(
        """
        CREATE TRIGGER event_reject_truncate
            BEFORE TRUNCATE ON kompany.event
            FOR EACH STATEMENT EXECUTE FUNCTION kompany.reject_event_change()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.event")
    op.execute("DROP FUNCTION kompany.reject_event_change()")
