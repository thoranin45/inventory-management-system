"""The delivery fee of a sales order, and one LINE message per thing told.

Additive: one empty column and one index over LINE messages, whose event ids were random and so
never clash. The way back refuses while an order has a delivery fee.

Revision ID: zg1a00000001
Revises: zf1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zg1a00000001"
down_revision = "zf1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sales_orders", sa.Column("delivery_fee", sa.Numeric(14, 2), nullable=True))
    op.create_check_constraint("ck_sales_orders_delivery_fee_positive", "sales_orders", "delivery_fee > 0")
    op.create_index("uq_outbox_messages_line_event", "outbox_messages", ["event_id"], unique=True,
                    postgresql_where=sa.text("channel = 'line'"))


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM sales_orders WHERE delivery_fee IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("delivery fees of orders are kept here; restore a backup instead")
    op.drop_index("uq_outbox_messages_line_event", table_name="outbox_messages")
    op.drop_constraint("ck_sales_orders_delivery_fee_positive", "sales_orders", type_="check")
    op.drop_column("sales_orders", "delivery_fee")
