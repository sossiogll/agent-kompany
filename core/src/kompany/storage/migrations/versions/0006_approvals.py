"""Create the approvals: which proposal became which version of a statute, immutable once written.

Revision ID: 0006
Revises: 0005
"""
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The snapshot of an approved version is the stored document of its proposal: there is no second copy to diverge.
    # The unique key on the proposal makes "approved at most once" a property of the data, not only of the code.
    op.execute(
        """
        CREATE TABLE kompany.policy_approval (
            organization_id UUID NOT NULL,
            version INTEGER NOT NULL CHECK (version >= 1),
            proposal_number INTEGER NOT NULL,
            approved_by UUID NOT NULL REFERENCES kompany.account,
            approved_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (organization_id, version),
            UNIQUE (organization_id, proposal_number),
            FOREIGN KEY (organization_id, proposal_number) REFERENCES kompany.policy_version ON DELETE CASCADE
        )
        """
    )
    # What was approved is history: changing it afterwards would rewrite who approved what. Deleting is left to the
    # cascade from the organization.
    op.execute(
        """
        CREATE FUNCTION kompany.reject_policy_approval_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.policy_approval is immutable once approved: UPDATE is not allowed'
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER policy_approval_reject_update
            BEFORE UPDATE ON kompany.policy_approval
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_policy_approval_update()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.policy_approval")
    op.execute("DROP FUNCTION kompany.reject_policy_approval_update()")
