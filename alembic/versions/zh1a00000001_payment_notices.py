"""Payment notices: a customer says they paid an order or some bills, with the slip.

Additive: two new tables. The way back refuses while a notice is kept: the slips are evidence.

Revision ID: zh1a00000001
Revises: zg1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zh1a00000001"
down_revision = "zg1a00000001"
branch_labels = None
depends_on = None

_STATUS = (
    "(status = 'WAITING' AND handled_at IS NULL AND handled_by_user_id IS NULL AND refuse_reason IS NULL "
    "AND payment_receipt_id IS NULL) OR "
    "(status = 'DONE' AND handled_at IS NOT NULL AND handled_by_user_id IS NOT NULL AND refuse_reason IS NULL "
    "AND (payment_receipt_id IS NOT NULL OR sales_order_id IS NOT NULL)) OR "
    "(status = 'REFUSED' AND handled_at IS NOT NULL AND handled_by_user_id IS NOT NULL AND refuse_reason IS NOT NULL "
    "AND payment_receipt_id IS NULL)")


def upgrade() -> None:
    op.create_table(
        "payment_notices",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("sales_order_id", sa.Integer(),
                  sa.ForeignKey("sales_orders.id", name="fk_payment_notices_sales_order"), nullable=True),
        sa.Column("customer_id", sa.Integer(),
                  sa.ForeignKey("customers.id", name="fk_payment_notices_customer"), nullable=True),
        sa.Column("line_user_id", sa.String(33), nullable=True),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("paid_on", sa.Date(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="WAITING"),
        sa.Column("refuse_reason", sa.String(300), nullable=True),
        sa.Column("payment_receipt_id", sa.Integer(),
                  sa.ForeignKey("payment_receipts.id", name="fk_payment_notices_receipt"), nullable=True),
        sa.Column("file_name", sa.String(200), nullable=False),
        sa.Column("content_type", sa.String(32), nullable=False),
        sa.Column("original_size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("slip_bank", sa.String(3), nullable=True),
        sa.Column("slip_reference", sa.String(99), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("handled_by_user_id", sa.Integer(),
                  sa.ForeignKey("users.id", name="fk_payment_notices_handled_by"), nullable=True),
        sa.CheckConstraint("num_nonnulls(sales_order_id, customer_id) = 1", name="ck_payment_notices_one_target"),
        sa.CheckConstraint("amount > 0", name="ck_payment_notices_amount_positive"),
        sa.CheckConstraint("content_type = 'application/pdf' OR content_type = 'image/jpeg'",
                           name="ck_payment_notices_content_type"),
        sa.CheckConstraint("num_nonnulls(slip_bank, slip_reference) <> 1", name="ck_payment_notices_slip_complete"),
        sa.CheckConstraint(_STATUS, name="ck_payment_notices_status"),
    )
    op.create_index("uq_payment_notices_file", "payment_notices", ["sha256"], unique=True,
                    postgresql_where=sa.text("status <> 'REFUSED'"))
    op.create_index("uq_payment_notices_slip", "payment_notices", ["slip_bank", "slip_reference"], unique=True,
                    postgresql_where=sa.text("status <> 'REFUSED' AND slip_reference IS NOT NULL"))
    op.create_index("ix_payment_notices_status_id", "payment_notices", ["status", "id"])
    op.create_index("ix_payment_notices_sales_order", "payment_notices", ["sales_order_id"])
    op.create_index("ix_payment_notices_customer", "payment_notices", ["customer_id"])
    op.create_table(
        "payment_notice_invoices",
        sa.Column("payment_notice_id", sa.Integer(),
                  sa.ForeignKey("payment_notices.id", name="fk_payment_notice_invoices_notice"), primary_key=True),
        sa.Column("invoice_id", sa.Integer(),
                  sa.ForeignKey("invoices.id", name="fk_payment_notice_invoices_invoice"), primary_key=True),
    )
    op.create_index("ix_payment_notice_invoices_invoice", "payment_notice_invoices", ["invoice_id"])


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM payment_notices LIMIT 1")).first():
        raise RuntimeError("payment notices and their slips are kept here; restore a backup instead")
    op.drop_table("payment_notice_invoices")
    op.drop_table("payment_notices")
