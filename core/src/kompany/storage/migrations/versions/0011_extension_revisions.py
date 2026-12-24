"""Record the revision each extension of a version was checked at when the version came into force.

Revision ID: 0011
Revises: 0010
"""
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The revision of a template is where the tools of its extension were compared with the approved ones: changing it
    # afterwards would let a call run on something nobody checked. Deleting is left to the cascade from the deployment.
    op.execute(
        """
        CREATE TABLE kompany.extension_revision (
            organization_id UUID NOT NULL,
            version INTEGER NOT NULL,
            extension TEXT NOT NULL,
            extension_version TEXT NOT NULL,
            kagent_name TEXT NOT NULL CHECK (kagent_name ~ '^ka-[0-9a-f]{20}$'),
            revision TEXT NOT NULL CHECK (char_length(revision) BETWEEN 1 AND 128),
            recorded_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (organization_id, version, extension),
            FOREIGN KEY (organization_id, version) REFERENCES kompany.policy_deployment ON DELETE CASCADE,
            FOREIGN KEY (extension, extension_version) REFERENCES kompany.extension_version
        )
        """
    )
    op.execute(
        """
        CREATE FUNCTION kompany.reject_extension_revision_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.extension_revision is immutable once recorded: UPDATE is not allowed'
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER extension_revision_reject_update
            BEFORE UPDATE ON kompany.extension_revision
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_extension_revision_update()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.extension_revision")
    op.execute("DROP FUNCTION kompany.reject_extension_revision_update()")
