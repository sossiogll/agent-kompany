"""Create the proposals: the documents of the versions that were proposed for a statute, immutable once written.

Revision ID: 0005
Revises: 0004
"""
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE kompany.policy_version (
            organization_id UUID NOT NULL REFERENCES kompany.organization ON DELETE CASCADE,
            number INTEGER NOT NULL CHECK (number >= 1),
            base_version INTEGER,
            document JSONB NOT NULL CHECK (jsonb_typeof(document) = 'object'),
            document_hash TEXT NOT NULL CHECK (char_length(document_hash) = 64),
            proposed_by UUID NOT NULL REFERENCES kompany.account,
            reason TEXT NOT NULL CHECK (char_length(reason) <= 1000),
            proposed_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (organization_id, number)
        )
        """
    )
    # A proposal is what the owner will be asked to approve: changing it afterwards would change what was approved.
    # Deleting is left to the cascade from the organization.
    op.execute(
        """
        CREATE FUNCTION kompany.reject_policy_version_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.policy_version is immutable once proposed: UPDATE is not allowed'
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER policy_version_reject_update
            BEFORE UPDATE ON kompany.policy_version
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_policy_version_update()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.policy_version")
    op.execute("DROP FUNCTION kompany.reject_policy_version_update()")
