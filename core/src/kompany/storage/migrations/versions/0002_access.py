"""Create the owner account, the setup codes, the API sessions and the login failures.

Revision ID: 0002
Revises: 0001
"""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE kompany.account (
            id UUID PRIMARY KEY,
            name TEXT NOT NULL CHECK (name <> ''),
            email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('owner')),
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    # The database, not the code, guarantees one owner: concurrent creations race on this index.
    op.execute("CREATE UNIQUE INDEX account_one_owner ON kompany.account (role) WHERE role = 'owner'")
    op.execute(
        """
        CREATE TABLE kompany.setup_code (
            code_hash TEXT PRIMARY KEY,
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.api_session (
            token_hash TEXT PRIMARY KEY,
            account_id UUID NOT NULL REFERENCES kompany.account (id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL,
            last_used_at TIMESTAMPTZ NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute("CREATE INDEX api_session_account_id_idx ON kompany.api_session (account_id)")
    op.execute("CREATE INDEX api_session_expires_at_idx ON kompany.api_session (expires_at)")
    op.execute(
        """
        CREATE TABLE kompany.login_failure (
            email TEXT NOT NULL,
            at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute("CREATE INDEX login_failure_email_at_idx ON kompany.login_failure (email, at)")
    # Every login purges the stale failures of everybody, emails that do not exist included.
    op.execute("CREATE INDEX login_failure_at_idx ON kompany.login_failure (at)")


def downgrade() -> None:
    op.execute("DROP TABLE kompany.login_failure")
    op.execute("DROP TABLE kompany.api_session")
    op.execute("DROP TABLE kompany.setup_code")
    op.execute("DROP TABLE kompany.account")
