"""Give a version of an extension the manifest it was registered with, and its tools an effect and an audience.

Revision ID: 0010
Revises: 0009
"""
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # A version registered before the manifest has no image, command or limits, and no value is made up for them: the
    # columns are required, so the migration stops where there are rows and the versions are registered again.
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM kompany.extension_version) THEN
                RAISE EXCEPTION 'extension_version is not empty: versions registered before the manifest lack its image, command and limits; remove them, register them again as manifests, then migrate';
            END IF;
        END
        $$
        """
    )
    # The tools stay in their own rows and are not copied into `runtime`: the manifest is rebuilt from both tables.
    op.execute(
        """
        ALTER TABLE kompany.extension_version
            ADD COLUMN manifest_schema SMALLINT NOT NULL CHECK (manifest_schema = 1),
            ADD COLUMN runtime JSONB NOT NULL CHECK (jsonb_typeof(runtime) = 'object')
        """
    )
    op.execute(
        """
        ALTER TABLE kompany.catalog_tool
            ADD COLUMN effect TEXT NOT NULL CHECK (effect = 'read'),
            ADD COLUMN audience TEXT NOT NULL CHECK (audience = 'agent')
        """
    )


def downgrade() -> None:
    op.execute("ALTER TABLE kompany.catalog_tool DROP COLUMN audience, DROP COLUMN effect")
    op.execute("ALTER TABLE kompany.extension_version DROP COLUMN runtime, DROP COLUMN manifest_schema")
