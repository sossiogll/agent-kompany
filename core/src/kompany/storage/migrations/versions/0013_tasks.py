"""Create the tasks and the runs that work on them.

Revision ID: 0013
Revises: 0012
"""
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The agent and the phase are not foreign keys: an approval replaces the rows of the statute, and may drop them. The
    # queue notices it and fails the task. A CHECK that comes out NULL passes, hence the explicit IS NOT NULL. `code` says why a task is blocked in the queue, stopped or failed, and
    # `request` what its next run is asked, or the one that is working.
    op.execute(
        """
        CREATE TABLE kompany.task (
            id UUID PRIMARY KEY,
            organization_id UUID NOT NULL REFERENCES kompany.organization ON DELETE CASCADE,
            title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
            description TEXT NOT NULL CHECK (char_length(description) <= 20000),
            agent_id TEXT NOT NULL CHECK (agent_id ~ '^[a-z][a-z0-9-]{0,30}$'),
            phase_id TEXT CHECK (phase_id ~ '^[a-z][a-z0-9-]{0,30}$'),
            state TEXT NOT NULL CHECK (
                state IN ('backlog', 'queued', 'working', 'awaiting_confirmation', 'stopped', 'failed', 'done')
            ),
            state_since TIMESTAMPTZ NOT NULL,
            code TEXT CHECK (code ~ '^[a-z][a-z_]{0,63}$'),
            request TEXT CHECK (request IN ('begin', 'proceed', 'revise', 'resume', 'retry')),
            note TEXT CHECK (char_length(note) BETWEEN 1 AND 4000),
            plan_run_id UUID,
            created_by UUID NOT NULL REFERENCES kompany.account,
            created_at TIMESTAMPTZ NOT NULL,
            UNIQUE (id, organization_id, agent_id),
            CHECK ((phase_id IS NULL) = (state = 'backlog')),
            CHECK (code IS NULL OR state IN ('queued', 'stopped', 'failed')),
            CHECK (code IS NOT NULL OR state NOT IN ('stopped', 'failed')),
            CHECK ((request IS NULL) = (state IN ('awaiting_confirmation', 'done'))),
            CHECK (note IS NULL OR (request IS NOT NULL AND request IN ('proceed', 'revise'))),
            CHECK (request <> 'revise' OR note IS NOT NULL),
            CHECK ((plan_run_id IS NOT NULL) = (state = 'awaiting_confirmation'))
        )
        """
    )
    op.execute("CREATE INDEX task_queue ON kompany.task (state_since) WHERE state = 'queued'")
    op.execute(
        """
        CREATE INDEX task_waiting_plans ON kompany.task (organization_id, agent_id) WHERE state = 'awaiting_confirmation'
        """
    )
    # A run names the agent of its task, so one index is enough to keep an agent, and a task, to one run at a time. A
    # stop is asked first and happens later, when the agent has really stopped: `stop_code` is the request.
    op.execute(
        """
        CREATE TABLE kompany.run (
            id UUID PRIMARY KEY,
            task_id UUID NOT NULL,
            organization_id UUID NOT NULL,
            agent_id TEXT NOT NULL,
            phase_id TEXT NOT NULL CHECK (phase_id ~ '^[a-z][a-z0-9-]{0,30}$'),
            statute_version INTEGER NOT NULL CHECK (statute_version >= 1),
            request TEXT NOT NULL CHECK (request IN ('begin', 'proceed', 'revise', 'resume', 'retry')),
            note TEXT CHECK (char_length(note) BETWEEN 1 AND 4000),
            started_at TIMESTAMPTZ NOT NULL,
            stop_code TEXT CHECK (stop_code ~ '^[a-z][a-z_]{0,63}$'),
            outcome TEXT CHECK (outcome IN ('completed', 'failed', 'stopped', 'timed_out')),
            code TEXT CHECK (code ~ '^[a-z][a-z_]{0,63}$'),
            result TEXT,
            finished_at TIMESTAMPTZ,
            UNIQUE (id, task_id),
            FOREIGN KEY (task_id, organization_id, agent_id) REFERENCES kompany.task (id, organization_id, agent_id)
                ON DELETE CASCADE,
            CHECK ((outcome IS NULL) = (finished_at IS NULL)),
            CHECK ((outcome IS NULL OR outcome = 'completed') = (code IS NULL)),
            CHECK (outcome IS NULL OR (outcome = 'stopped') = (stop_code IS NOT NULL)),
            CHECK (outcome <> 'completed' OR result IS NOT NULL),
            CHECK (result IS NULL OR (outcome IS NOT NULL AND outcome IN ('completed', 'stopped')))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX run_one_per_agent ON kompany.run (organization_id, agent_id) WHERE outcome IS NULL
        """
    )
    op.execute("CREATE INDEX run_task_id_idx ON kompany.run (task_id)")
    op.execute(
        """
        ALTER TABLE kompany.task ADD CONSTRAINT task_plan_run_fkey
            FOREIGN KEY (plan_run_id, id) REFERENCES kompany.run (id, task_id)
        """
    )


def downgrade() -> None:
    # The two tables reference each other, so they go together.
    op.execute("DROP TABLE kompany.task, kompany.run")
