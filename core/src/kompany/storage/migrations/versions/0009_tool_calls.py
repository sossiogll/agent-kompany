"""Limit the name a tool is shown under, and keep a record of every call the core decided on.

Revision ID: 0009
Revises: 0008
"""
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The name the model sees is `<extension>__<tool>`; the limit is in the code too, and the database repeats it so no
    # other writer can register a tool that some provider would refuse.
    op.execute(
        """
        ALTER TABLE kompany.catalog_tool ADD CONSTRAINT catalog_tool_exposed_name_length
            CHECK (char_length(extension) + 2 + char_length(name) <= 48)
        """
    )
    # One row for every decision, admitted or refused: the caps count the admitted ones, and a refusal stays readable.
    # The arguments are never stored, only their hash. The agent, phase and tool are not foreign keys, because the
    # statute they came from may have changed or lost them since; a name that does not even name a tool leaves the
    # extension and the tool empty. Nothing is updated, and deleting is left for the retention that will come.
    op.execute(
        """
        CREATE TABLE kompany.tool_call (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            organization_id UUID NOT NULL REFERENCES kompany.organization ON DELETE CASCADE,
            agent_id TEXT NOT NULL CHECK (agent_id ~ '^[a-z][a-z0-9-]{0,30}$'),
            phase_id TEXT NOT NULL CHECK (phase_id ~ '^[a-z][a-z0-9-]{0,30}$'),
            session_id TEXT NOT NULL CHECK (char_length(session_id) BETWEEN 1 AND 128),
            revision TEXT NOT NULL CHECK (char_length(revision) BETWEEN 1 AND 128),
            extension TEXT CHECK (extension ~ '^[a-z][a-z0-9-]{0,62}$'),
            tool TEXT CHECK (tool ~ '^[A-Za-z0-9_-]{1,64}$'),
            arguments_hash TEXT NOT NULL CHECK (arguments_hash ~ '^[0-9a-f]{64}$'),
            admitted BOOLEAN NOT NULL,
            code TEXT CHECK (code ~ '^[a-z][a-z_]{0,63}$'),
            called_at TIMESTAMPTZ NOT NULL,
            CHECK (admitted = (code IS NULL)),
            CHECK ((extension IS NULL) = (tool IS NULL))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX tool_call_caps ON kompany.tool_call (organization_id, extension, tool, called_at) WHERE admitted
        """
    )
    op.execute(
        """
        CREATE FUNCTION kompany.reject_tool_call_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.tool_call is a record: UPDATE is not allowed'
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER tool_call_reject_update
            BEFORE UPDATE ON kompany.tool_call
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_tool_call_update()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.tool_call")
    op.execute("DROP FUNCTION kompany.reject_tool_call_update()")
    op.execute("ALTER TABLE kompany.catalog_tool DROP CONSTRAINT catalog_tool_exposed_name_length")
