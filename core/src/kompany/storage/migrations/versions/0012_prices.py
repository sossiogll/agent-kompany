"""Keep the declared prices of the models and the exchange rates.

Revision ID: 0012
Revises: 0011
"""
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The upper limits also keep NaN out: Postgres sorts it above every number, so `>= 0` alone would let it in.
    # The unique constraints are the indexes the estimate reads with: the latest row before a moment.
    op.execute(
        """
        CREATE TABLE kompany.model_price (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            model TEXT NOT NULL CHECK (model ~ '^[!-~]{1,200}$'),
            currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
            above_input_tokens INTEGER NOT NULL CHECK (above_input_tokens BETWEEN 0 AND 1000000000),
            input NUMERIC(12, 6) NOT NULL CHECK (input BETWEEN 0 AND 100000),
            output NUMERIC(12, 6) NOT NULL CHECK (output BETWEEN 0 AND 100000),
            cache_read NUMERIC(12, 6) CHECK (cache_read BETWEEN 0 AND 100000),
            cache_write NUMERIC(12, 6) CHECK (cache_write BETWEEN 0 AND 100000),
            source TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
            valid_from TIMESTAMPTZ NOT NULL,
            added_by UUID NOT NULL REFERENCES kompany.account,
            added_at TIMESTAMPTZ NOT NULL,
            UNIQUE (model, above_input_tokens, valid_from)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE kompany.exchange_rate (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            base TEXT NOT NULL CHECK (base ~ '^[A-Z]{3}$'),
            quote TEXT NOT NULL CHECK (quote ~ '^[A-Z]{3}$'),
            rate NUMERIC(15, 8) NOT NULL CHECK (rate > 0 AND rate <= 1000000),
            source TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
            valid_from TIMESTAMPTZ NOT NULL,
            added_by UUID NOT NULL REFERENCES kompany.account,
            added_at TIMESTAMPTZ NOT NULL,
            CHECK (base <> quote),
            UNIQUE (base, quote, valid_from)
        )
        """
    )
    # A correction is a new row: the costs already estimated name the one they used.
    op.execute(
        """
        CREATE FUNCTION kompany.reject_price_change() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'kompany.% only grows: % is not allowed', TG_TABLE_NAME, TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END
        $$
        """
    )
    for table in ("model_price", "exchange_rate"):
        op.execute(
            f"""
            CREATE TRIGGER {table}_only_grows
                BEFORE UPDATE OR DELETE ON kompany.{table}
                FOR EACH ROW EXECUTE FUNCTION kompany.reject_price_change()
            """
        )
        op.execute(
            f"""
            CREATE TRIGGER {table}_reject_truncate
                BEFORE TRUNCATE ON kompany.{table}
                FOR EACH STATEMENT EXECUTE FUNCTION kompany.reject_price_change()
            """
        )


def downgrade() -> None:
    op.execute("DROP TABLE kompany.exchange_rate")
    op.execute("DROP TABLE kompany.model_price")
    op.execute("DROP FUNCTION kompany.reject_price_change()")
