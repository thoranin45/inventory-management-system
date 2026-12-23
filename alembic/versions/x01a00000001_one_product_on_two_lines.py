"""One product on two lines of a sales document, when the lines are in different units.

2 cartons at the carton price and 3 bottles at the bottle price. The unique
constraints on quotation, sales order and invoice lines get the unit's factor.
No row changes.

Revision ID: x01a00000001
Revises: w01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "x01a00000001"
down_revision = "w01a00000001"
branch_labels = None
depends_on = None

# table, its document column, the constraint before
LINES = (
    ("sales_order_items", "sales_order_id", "uq_sales_order_items_order_product"),
    ("quotation_items", "quotation_id", "uq_quotation_items_quotation_product"),
    ("invoice_items", "invoice_id", "uq_invoice_items_invoice_product"),
)


def upgrade() -> None:
    for table, document, name in LINES:
        op.create_unique_constraint(f"{name}_unit", table, [document, "product_id", "unit_factor"])
        op.drop_constraint(name, table, type_="unique")


def downgrade() -> None:
    for table, document, _ in LINES:
        if op.get_bind().execute(sa.text(
                f"SELECT 1 FROM {table} WHERE product_id IS NOT NULL "
                f"GROUP BY {document}, product_id HAVING count(*) > 1 LIMIT 1")).first():
            raise RuntimeError(f"{table} has one product on two lines; restore a backup instead")
    for table, document, name in LINES:
        op.create_unique_constraint(name, table, [document, "product_id"])
        op.drop_constraint(f"{name}_unit", table, type_="unique")
