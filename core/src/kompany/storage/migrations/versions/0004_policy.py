"""Create the tables of the statute in force: organization, policy, org chart, action rules, grants and goals.

Revision ID: 0004
Revises: 0003
"""
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

# Ids of statute objects are at most 31 characters: the kagent Agent of an agent is named <agent>-<phase>, a DNS label
# of at most 63. Foreign keys that the approval must violate in the middle of its transaction are deferred; where
# deferral is needed they are NO ACTION, checked at commit, because RESTRICT cannot be deferred.
ID = "~ '^[a-z][a-z0-9-]{0,30}$'"


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE kompany.organization (
            id UUID PRIMARY KEY,
            name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.policy (
            organization_id UUID PRIMARY KEY REFERENCES kompany.organization ON DELETE CASCADE,
            version INTEGER NOT NULL CHECK (version >= 1),
            mission TEXT NOT NULL CHECK (char_length(mission) <= 4000),
            budget_currency TEXT NOT NULL CHECK (budget_currency ~ '^[A-Z]{3}$'),
            budget_monthly NUMERIC(12, 2) NOT NULL CHECK (budget_monthly > 0),
            unknown_cost TEXT NOT NULL CHECK (unknown_cost IN ('stop', 'approval')),
            approver TEXT NOT NULL CHECK (approver IN ('owner'))
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.policy_extension (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            extension TEXT NOT NULL,
            version TEXT NOT NULL,
            PRIMARY KEY (organization_id, extension),
            UNIQUE (organization_id, extension, version),
            FOREIGN KEY (extension, version) REFERENCES kompany.extension_version DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE kompany.phase (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            id TEXT NOT NULL CHECK (id {ID}),
            name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            position INTEGER NOT NULL CHECK (position >= 0),
            plan_confirmation BOOLEAN NOT NULL,
            PRIMARY KEY (organization_id, id),
            UNIQUE (organization_id, position) DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    # Along a cycle the depth would have to grow forever, so no cycle satisfies the constraints.
    op.execute(
        f"""
        CREATE TABLE kompany.agent (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            id TEXT NOT NULL CHECK (id {ID}),
            name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            role TEXT NOT NULL CHECK (char_length(role) <= 4000),
            model TEXT NOT NULL CHECK (model ~ '^[a-z0-9]([-a-z0-9.]{{0,251}}[a-z0-9])?$'),
            parent_id TEXT,
            depth INTEGER NOT NULL CHECK (depth >= 0),
            parent_depth INTEGER,
            PRIMARY KEY (organization_id, id),
            UNIQUE (organization_id, id, depth),
            CHECK (
                (parent_id IS NULL AND parent_depth IS NULL AND depth = 0)
                OR (parent_id IS NOT NULL AND parent_depth IS NOT NULL AND depth = parent_depth + 1)
            ),
            FOREIGN KEY (organization_id, parent_id, parent_depth) REFERENCES kompany.agent (organization_id, id, depth)
                DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    op.execute("CREATE UNIQUE INDEX agent_name_key ON kompany.agent (organization_id, lower(name))")
    op.execute(
        """
        CREATE TABLE kompany.action_rule (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            extension TEXT NOT NULL,
            version TEXT NOT NULL,
            tool TEXT NOT NULL,
            class TEXT NOT NULL CHECK (class IN ('free', 'approval', 'forbidden')),
            PRIMARY KEY (organization_id, extension, tool),
            UNIQUE (organization_id, extension, version, tool),
            FOREIGN KEY (organization_id, extension, version) REFERENCES kompany.policy_extension (organization_id, extension, version)
                ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
            FOREIGN KEY (extension, version, tool) REFERENCES kompany.catalog_tool (extension, version, name)
                DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.action_cap (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            extension TEXT NOT NULL,
            tool TEXT NOT NULL,
            period TEXT NOT NULL CHECK (period IN ('hour', 'day', 'week', 'month')),
            max INTEGER NOT NULL CHECK (max > 0),
            PRIMARY KEY (organization_id, extension, tool, period),
            FOREIGN KEY (organization_id, extension, tool) REFERENCES kompany.action_rule ON DELETE CASCADE
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.argument_rule (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            extension TEXT NOT NULL,
            version TEXT NOT NULL,
            tool TEXT NOT NULL,
            parameter TEXT NOT NULL,
            allowed JSONB NOT NULL CHECK (jsonb_typeof(allowed) = 'array' AND jsonb_array_length(allowed) BETWEEN 1 AND 256),
            PRIMARY KEY (organization_id, extension, tool, parameter),
            FOREIGN KEY (organization_id, extension, version, tool)
                REFERENCES kompany.action_rule (organization_id, extension, version, tool)
                ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
            FOREIGN KEY (extension, version, tool, parameter)
                REFERENCES kompany.catalog_tool_parameter (extension, version, tool, name) DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.tool_grant (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            agent_id TEXT NOT NULL,
            phase_id TEXT NOT NULL,
            extension TEXT NOT NULL,
            tool TEXT NOT NULL,
            PRIMARY KEY (organization_id, agent_id, phase_id, extension, tool),
            FOREIGN KEY (organization_id, agent_id) REFERENCES kompany.agent ON DELETE CASCADE,
            FOREIGN KEY (organization_id, phase_id) REFERENCES kompany.phase ON DELETE CASCADE,
            FOREIGN KEY (organization_id, extension, tool) REFERENCES kompany.action_rule DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    # The generated column holds the responsible only when the goal has an audience: with MATCH SIMPLE the foreign key
    # to goal_audience is skipped when it is null, so a goal for all needs no audience row.
    op.execute(
        f"""
        CREATE TABLE kompany.goal (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            id TEXT NOT NULL CHECK (id {ID}),
            position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 11),
            title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
            description TEXT NOT NULL CHECK (char_length(description) <= 1000),
            deadline DATE,
            target_kind TEXT CHECK (target_kind IN ('min', 'max')),
            target_value NUMERIC,
            for_all BOOLEAN NOT NULL,
            responsible_id TEXT,
            measure_phase TEXT,
            measure_extension TEXT,
            measure_tool TEXT,
            cadence TEXT NOT NULL CHECK (cadence IN ('manual', 'week')),
            cadence_day TEXT CHECK (cadence_day IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')),
            state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'reached')),
            audience_responsible_id TEXT GENERATED ALWAYS AS (CASE WHEN for_all THEN NULL ELSE responsible_id END) STORED,
            PRIMARY KEY (organization_id, id),
            UNIQUE (organization_id, position) DEFERRABLE INITIALLY DEFERRED,
            UNIQUE (organization_id, id, for_all),
            CHECK ((target_kind IS NULL) = (target_value IS NULL)),
            CHECK ((measure_phase IS NULL) = (measure_extension IS NULL) AND (measure_phase IS NULL) = (measure_tool IS NULL)),
            CHECK (measure_phase IS NULL OR responsible_id IS NOT NULL),
            CHECK (target_kind IS NULL OR measure_phase IS NOT NULL),
            CHECK ((cadence = 'week') = (cadence_day IS NOT NULL)),
            CHECK (cadence <> 'week' OR responsible_id IS NOT NULL),
            FOREIGN KEY (organization_id, responsible_id) REFERENCES kompany.agent DEFERRABLE INITIALLY DEFERRED,
            FOREIGN KEY (organization_id, responsible_id, measure_phase, measure_extension, measure_tool)
                REFERENCES kompany.tool_grant DEFERRABLE INITIALLY DEFERRED
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.goal_audience (
            organization_id UUID NOT NULL REFERENCES kompany.policy ON DELETE CASCADE,
            goal_id TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            for_all BOOLEAN NOT NULL DEFAULT false CHECK (for_all = false),
            PRIMARY KEY (organization_id, goal_id, agent_id),
            FOREIGN KEY (organization_id, goal_id, for_all) REFERENCES kompany.goal (organization_id, id, for_all)
                ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
            FOREIGN KEY (organization_id, agent_id) REFERENCES kompany.agent ON DELETE CASCADE
        )
        """
    )
    op.execute(
        """
        ALTER TABLE kompany.goal ADD CONSTRAINT goal_audience_responsible_fkey
            FOREIGN KEY (organization_id, id, audience_responsible_id)
            REFERENCES kompany.goal_audience (organization_id, goal_id, agent_id) DEFERRABLE INITIALLY DEFERRED
        """
    )


def downgrade() -> None:
    # goal and goal_audience reference each other, so they go together.
    op.execute("DROP TABLE kompany.goal, kompany.goal_audience")
    op.execute("DROP TABLE kompany.tool_grant")
    op.execute("DROP TABLE kompany.argument_rule")
    op.execute("DROP TABLE kompany.action_cap")
    op.execute("DROP TABLE kompany.action_rule")
    op.execute("DROP TABLE kompany.agent")
    op.execute("DROP TABLE kompany.phase")
    op.execute("DROP TABLE kompany.policy_extension")
    op.execute("DROP TABLE kompany.policy")
    op.execute("DROP TABLE kompany.organization")
