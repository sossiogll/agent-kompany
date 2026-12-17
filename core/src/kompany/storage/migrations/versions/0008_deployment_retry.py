"""Say when a postponed deployment may be tried again.

Revision ID: 0008
Revises: 0007
"""
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Only a pending deployment looks at it: null means now, and a version that is applied or has ended no longer
    # waits for anything. The table never holds more than one open row per organization, so no index is needed.
    op.execute("ALTER TABLE kompany.policy_deployment ADD COLUMN next_attempt_at TIMESTAMPTZ")


def downgrade() -> None:
    op.execute("ALTER TABLE kompany.policy_deployment DROP COLUMN next_attempt_at")
