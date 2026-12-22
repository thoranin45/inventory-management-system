"""One worker per order: a fulfilment holder without a claim token.

The holder columns on sales_orders (ed1a00000001) required a token hash with
every holder. The mounted scan routes name the holder by the signed-in user
alone, so the token hash may now be empty while an order is held. The user, the
phase and the time are still all set or all empty, and a token hash still needs
a holder.

The table's data does not change on upgrade. On downgrade, holders without a
token are released (the counts and the order stay as they are), because the
older rule can't hold them.

Revision ID: u01a00000001
Revises: t01a00000001
"""
from alembic import op

revision = "u01a00000001"
down_revision = "t01a00000001"
branch_labels = None
depends_on = None

NAME = "ck_sales_orders_fulfillment_claim_complete"
FREE = ("(fulfillment_claim_token_hash IS NULL AND fulfillment_claim_user_id IS NULL "
        "AND fulfillment_claim_phase IS NULL AND fulfillment_claim_acquired_at IS NULL)")
HELD = ("fulfillment_claim_user_id IS NOT NULL "
        "AND fulfillment_claim_phase IS NOT NULL AND fulfillment_claim_acquired_at IS NOT NULL")


def upgrade() -> None:
    op.drop_constraint(NAME, "sales_orders", type_="check")
    op.create_check_constraint(NAME, "sales_orders", f"{FREE} OR ({HELD})")


def downgrade() -> None:
    op.execute("LOCK TABLE sales_orders IN ACCESS EXCLUSIVE MODE")
    op.execute("UPDATE sales_orders SET fulfillment_claim_epoch = fulfillment_claim_epoch + 1, "
               "fulfillment_claim_user_id = NULL, fulfillment_claim_phase = NULL, "
               "fulfillment_claim_acquired_at = NULL "
               "WHERE fulfillment_claim_user_id IS NOT NULL AND fulfillment_claim_token_hash IS NULL")
    op.drop_constraint(NAME, "sales_orders", type_="check")
    op.create_check_constraint(NAME, "sales_orders",
                               f"{FREE} OR (fulfillment_claim_token_hash IS NOT NULL AND {HELD})")
