"""Selling at the counter: what one sale was, the customer without a name, and prices that include VAT.

Additive: one new table and two columns. The way back refuses while a counter sale is kept.

Revision ID: zc1a00000001
Revises: zb1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zc1a00000001"
down_revision = "zb1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sales_orders", sa.Column("prices_include_vat", sa.Boolean(), nullable=True))
    op.add_column("customers", sa.Column("is_walk_in", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.create_index("uq_customers_walk_in", "customers", ["is_walk_in"], unique=True,
                    postgresql_where=sa.text("is_walk_in"))
    op.create_table(
        "counter_sales",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("client_request_id", sa.String(64), nullable=False),
        sa.Column("request_fingerprint", sa.String(64), nullable=False),
        sa.Column("sales_order_id", sa.Integer(),
                  sa.ForeignKey("sales_orders.id", name="fk_counter_sales_sales_order"), nullable=False),
        sa.Column("invoice_id", sa.Integer(), sa.ForeignKey("invoices.id", name="fk_counter_sales_invoice"),
                  nullable=False),
        sa.Column("payment_receipt_id", sa.Integer(),
                  sa.ForeignKey("payment_receipts.id", name="fk_counter_sales_payment_receipt"), nullable=False),
        sa.Column("amount_due", sa.Numeric(14, 2), nullable=False),
        sa.Column("cash_received", sa.Numeric(14, 2), nullable=True),
        sa.Column("cash_change", sa.Numeric(14, 2), nullable=True),
        sa.Column("sold_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("sold_by_user_id", sa.Integer(), sa.ForeignKey("users.id", name="fk_counter_sales_sold_by"),
                  nullable=False),
        sa.UniqueConstraint("client_request_id", name="uq_counter_sales_client_request_id"),
        sa.UniqueConstraint("sales_order_id", name="uq_counter_sales_sales_order"),
        sa.UniqueConstraint("invoice_id", name="uq_counter_sales_invoice"),
        sa.UniqueConstraint("payment_receipt_id", name="uq_counter_sales_payment_receipt"),
        sa.CheckConstraint("amount_due > 0", name="ck_counter_sales_amount_due_positive"),
        sa.CheckConstraint(
            "(cash_received IS NULL AND cash_change IS NULL) OR "
            "(cash_received IS NOT NULL AND cash_change IS NOT NULL AND cash_change >= 0 "
            "AND cash_received - cash_change = amount_due)",
            name="ck_counter_sales_cash"),
    )
    op.create_index("ix_counter_sales_sold_by_sold_at", "counter_sales", ["sold_by_user_id", "sold_at"])


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM counter_sales LIMIT 1")).first():
        raise RuntimeError("counter sales are kept here; restore a backup instead")
    op.drop_table("counter_sales")
    op.drop_index("uq_customers_walk_in", table_name="customers")
    op.drop_column("customers", "is_walk_in")
    op.drop_column("sales_orders", "prices_include_vat")
