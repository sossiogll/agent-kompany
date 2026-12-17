"""Create the deployment state of an approved version, and the revision each of its agents was recorded at.

Revision ID: 0007
Revises: 0006
"""
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # A deployment starts when a version is approved and its state moves until the version is in force, refused or
    # replaced, so its rows are updated and no trigger guards them. A rejection always says why, with a code that stays
    # stable, and keeps saying it once superseded; a version that was in force and is then superseded keeps the moment it came into force, and one that was
    # superseded earlier never had it. At most one deployment per organization is open: two writers cannot both apply.
    op.execute(
        """
        CREATE TABLE kompany.policy_deployment (
            organization_id UUID NOT NULL,
            version INTEGER NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('pending', 'applying', 'in_force', 'rejected', 'superseded')),
            error_code TEXT CHECK (error_code ~ '^[a-z][a-z_]{0,63}$'),
            error_message TEXT CHECK (char_length(error_message) <= 1000),
            attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
            updated_at TIMESTAMPTZ NOT NULL,
            in_force_at TIMESTAMPTZ,
            PRIMARY KEY (organization_id, version),
            FOREIGN KEY (organization_id, version) REFERENCES kompany.policy_approval ON DELETE CASCADE,
            CHECK (state <> 'rejected' OR error_code IS NOT NULL),
            CHECK (error_code IS NULL OR state IN ('rejected', 'superseded')),
            CHECK (error_message IS NULL OR error_code IS NOT NULL),
            CHECK (state = 'superseded' OR (state = 'in_force') = (in_force_at IS NOT NULL))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX policy_deployment_one_open ON kompany.policy_deployment (organization_id)
            WHERE state IN ('pending', 'applying')
        """
    )
    # The revision of an Agent is what a session is admitted against: each row says which tools that revision
    # exposed, and changing it afterwards would change what a past session was allowed. Deleting is left to the
    # cascade from the deployment.
    op.execute(
        """
        CREATE TABLE kompany.agent_revision (
            organization_id UUID NOT NULL,
            version INTEGER NOT NULL,
            agent_id TEXT NOT NULL,
            phase_id TEXT NOT NULL,
            kagent_name TEXT NOT NULL CHECK (kagent_name ~ '^ka-[0-9a-f]{20}$'),
            revision TEXT NOT NULL CHECK (char_length(revision) BETWEEN 1 AND 128),
            tools JSONB NOT NULL CHECK (jsonb_typeof(tools) = 'object'),
            recorded_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (organization_id, version, agent_id, phase_id),
            FOREIGN KEY (organization_id, version) REFERENCES kompany.policy_deployment ON DELETE CASCADE
        )
        """
    )
    op.execute("CREATE INDEX agent_revision_lookup ON kompany.agent_revision (kagent_name, revision)")
    op.execute(
        """
        CREATE FUNCTION kompany.reject_agent_revision_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.agent_revision is immutable once recorded: UPDATE is not allowed'
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER agent_revision_reject_update
            BEFORE UPDATE ON kompany.agent_revision
            FOR EACH ROW EXECUTE FUNCTION kompany.reject_agent_revision_update()
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.agent_revision")
    op.execute("DROP FUNCTION kompany.reject_agent_revision_update()")
    op.execute("DROP TABLE kompany.policy_deployment")
