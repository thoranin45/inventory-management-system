"""Delivery and service lines on invoices, and invoices without a sales order.

- invoice_items.item_type: PRODUCT, SHIPPING or SERVICE. Every line written
  before this is a PRODUCT line. Only a PRODUCT line has a product.
- invoices.sales_order_id may be empty: an invoice for services only.
- Two posting rules, for service income and delivery income. A company that
  already chose its posting accounts gets the template's accounts for them,
  where its chart still has them, so its ledger keeps posting without a visit
  to the setup page. Anyone else chooses them with the other rules.

Revision ID: t01a00000001
Revises: s01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "t01a00000001"
down_revision = "s01a00000001"
branch_labels = None
depends_on = None

NEW_RULES = {"SERVICE_INCOME": "4102", "DELIVERY_INCOME": "4104"}


def upgrade() -> None:
    op.add_column("invoice_items", sa.Column("item_type", sa.String(16), nullable=False,
                                             server_default=sa.text("'PRODUCT'")))
    op.alter_column("invoice_items", "product_id", existing_type=sa.Integer(), nullable=True)
    op.create_check_constraint("ck_invoice_items_item_type", "invoice_items",
                               "item_type ~ '^(PRODUCT|SHIPPING|SERVICE)$'")
    op.create_check_constraint("ck_invoice_items_product_iff_product_line", "invoice_items",
                               "(item_type = 'PRODUCT') = (product_id IS NOT NULL)")
    op.alter_column("invoices", "sales_order_id", existing_type=sa.Integer(), nullable=True)
    connection = op.get_bind()
    for role, code in NEW_RULES.items():
        connection.execute(sa.text(
            "INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) "
            "SELECT :role, account.id, sales.updated_by_user_id "
            "FROM gl_posting_rules sales JOIN gl_accounts account ON account.code = :code "
            "WHERE sales.role = 'SALES' AND account.is_active AND NOT account.is_group "
            "AND account.account_type = 'REVENUE'"
        ), {"role": role, "code": code})


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE invoices, invoice_items IN ACCESS EXCLUSIVE MODE"))
    if connection.execute(sa.text(
            "SELECT EXISTS (SELECT 1 FROM invoices WHERE sales_order_id IS NULL) "
            "OR EXISTS (SELECT 1 FROM invoice_items WHERE product_id IS NULL)")).scalar():
        raise RuntimeError("Invoices with delivery or service lines exist; the older version can't hold them")
    connection.execute(sa.text("DELETE FROM gl_posting_rules WHERE role IN ('SERVICE_INCOME', 'DELIVERY_INCOME')"))
    op.alter_column("invoices", "sales_order_id", existing_type=sa.Integer(), nullable=False)
    op.drop_constraint("ck_invoice_items_product_iff_product_line", "invoice_items")
    op.drop_constraint("ck_invoice_items_item_type", "invoice_items")
    op.alter_column("invoice_items", "product_id", existing_type=sa.Integer(), nullable=False)
    op.drop_column("invoice_items", "item_type")
