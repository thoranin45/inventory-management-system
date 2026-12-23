"""A mark on a sales order that the customer has paid, and files (the slip) kept with a sales order.

Additive: the columns are empty on the orders there are. The way back refuses
while an order is marked as paid or holds a file.

Revision ID: z01a00000001
Revises: y01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "z01a00000001"
down_revision = "y01a00000001"
branch_labels = None
depends_on = None

FILES = "document_attachments"
OWNERS = ("supplier_bill_id", "payment_voucher_id", "payment_receipt_id", "stock_adjustment_request_id",
          "journal_entry_id")
COLUMNS = (
    ("paid_amount", sa.Numeric(14, 2)),
    ("paid_on", sa.Date()),
    ("paid_method", sa.String(16)),
    ("paid_marked_at", sa.DateTime(timezone=True)),
    ("paid_marked_by_user_id", sa.Integer()),
)


def _one_owner(owners) -> None:
    op.drop_constraint(f"ck_{FILES}_one_owner", FILES, type_="check")
    op.create_check_constraint(f"ck_{FILES}_one_owner", FILES, f"num_nonnulls({', '.join(owners)}) = 1")


def upgrade() -> None:
    for name, kind in COLUMNS:
        op.add_column("sales_orders", sa.Column(name, kind, nullable=True))
    op.create_foreign_key("fk_sales_orders_paid_marked_by", "sales_orders", "users", ["paid_marked_by_user_id"], ["id"])
    op.create_check_constraint("ck_sales_orders_paid_complete", "sales_orders",
                               f"num_nonnulls({', '.join(name for name, _ in COLUMNS)}) % 5 = 0")
    op.create_check_constraint("ck_sales_orders_paid_amount_positive", "sales_orders", "paid_amount > 0")
    op.create_check_constraint("ck_sales_orders_paid_method", "sales_orders",
                               "paid_method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'")

    op.add_column(FILES, sa.Column("sales_order_id", sa.Integer(), nullable=True))
    op.create_foreign_key(f"fk_{FILES}_sales_order", FILES, "sales_orders", ["sales_order_id"], ["id"])
    op.create_unique_constraint(f"uq_{FILES}_sales_order", FILES, ["sales_order_id", "sha256"])
    _one_owner((*OWNERS, "sales_order_id"))


def downgrade() -> None:
    used = op.get_bind().execute(sa.text(
        "SELECT (SELECT count(*) FROM sales_orders WHERE paid_amount IS NOT NULL), "
        f"(SELECT count(*) FROM {FILES} WHERE sales_order_id IS NOT NULL)")).one()
    if any(used):
        raise RuntimeError(f"Refusing to go back: {used[0]} sales order(s) marked as paid and {used[1]} file(s) kept "
                           "with a sales order would be lost. Restore the backup taken before the upgrade.")
    _one_owner(OWNERS)
    op.drop_constraint(f"uq_{FILES}_sales_order", FILES, type_="unique")
    op.drop_constraint(f"fk_{FILES}_sales_order", FILES, type_="foreignkey")
    op.drop_column(FILES, "sales_order_id")
    for name in ("ck_sales_orders_paid_method", "ck_sales_orders_paid_amount_positive", "ck_sales_orders_paid_complete"):
        op.drop_constraint(name, "sales_orders", type_="check")
    op.drop_constraint("fk_sales_orders_paid_marked_by", "sales_orders", type_="foreignkey")
    for name, _ in reversed(COLUMNS):
        op.drop_column("sales_orders", name)
