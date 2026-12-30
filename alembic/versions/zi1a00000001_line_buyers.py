"""Buyers from LINE: what LINE calls them, and no LINE account for the walk-in customer.

One empty column on chat orders. The walk-in customer ("ลูกค้าทั่วไป") stands for everybody who gives no
name, and whoever is linked to a customer sees their bills: a link it may have is removed here, and a
check keeps it from getting one again. The way back drops the names; they are only a help to find a chat.

Revision ID: zi1a00000001
Revises: zh1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zi1a00000001"
down_revision = "zh1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("chat_orders", sa.Column("line_name", sa.String(100), nullable=True))
    op.execute("UPDATE customers SET line_user_id = NULL, line_linked_at = NULL, line_unfollowed_at = NULL "
               "WHERE line_user_id IS NOT NULL AND (is_walk_in OR customer_name = 'ลูกค้าทั่วไป')")
    op.create_check_constraint("ck_customers_walk_in_not_linked", "customers", "NOT is_walk_in OR line_user_id IS NULL")


def downgrade() -> None:
    op.drop_constraint("ck_customers_walk_in_not_linked", "customers", type_="check")
    op.drop_column("chat_orders", "line_name")
