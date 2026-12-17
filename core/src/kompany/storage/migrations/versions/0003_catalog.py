"""Create the catalog of extension versions, their tools and the parameters of each tool.

Revision ID: 0003
Revises: 0002
"""
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE kompany.extension_version (
            extension TEXT NOT NULL CHECK (extension ~ '^[a-z][a-z0-9-]{0,62}$'),
            version TEXT NOT NULL CHECK (version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$'),
            content_hash TEXT NOT NULL CHECK (char_length(content_hash) = 64),
            registered_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (extension, version)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.catalog_tool (
            extension TEXT NOT NULL,
            version TEXT NOT NULL,
            name TEXT NOT NULL CHECK (name ~ '^[A-Za-z0-9_-]{1,64}$'),
            description TEXT NOT NULL CHECK (char_length(description) <= 4096),
            input_schema JSONB NOT NULL CHECK (jsonb_typeof(input_schema) = 'object'),
            PRIMARY KEY (extension, version, name),
            FOREIGN KEY (extension, version) REFERENCES kompany.extension_version ON DELETE CASCADE
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.catalog_tool_parameter (
            extension TEXT NOT NULL,
            version TEXT NOT NULL,
            tool TEXT NOT NULL,
            name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
            PRIMARY KEY (extension, version, tool, name),
            FOREIGN KEY (extension, version, tool) REFERENCES kompany.catalog_tool ON DELETE CASCADE
        )
        """
    )
    # A policy points at a version by its content: a registered version never changes, a new content is a new version.
    op.execute(
        """
        CREATE FUNCTION kompany.reject_catalog_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.% is immutable once registered: UPDATE is not allowed', TG_TABLE_NAME
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    for table in ("extension_version", "catalog_tool", "catalog_tool_parameter"):
        op.execute(
            f"""
            CREATE TRIGGER {table}_reject_update
                BEFORE UPDATE ON kompany.{table}
                FOR EACH ROW EXECUTE FUNCTION kompany.reject_catalog_update()
            """
        )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.catalog_tool_parameter")
    op.execute("DROP TABLE kompany.catalog_tool")
    op.execute("DROP TABLE kompany.extension_version")
    op.execute("DROP FUNCTION kompany.reject_catalog_update()")
