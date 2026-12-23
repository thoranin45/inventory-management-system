"""Several units for one product (piece, pack, carton), and the unit of a document line.

Additive only. ``product_unit_conversions`` existed, unused; it gets the unit's own
price and bar code. Every line table gets the unit the line was written in.
Quantities stay in the base unit, so no quantity, price or total changes: an
existing line has a factor of 1 and no unit names.

Revision ID: w01a00000001
Revises: v01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "w01a00000001"
down_revision = "v01a00000001"
branch_labels = None
depends_on = None

CONVERSIONS = "product_unit_conversions"
LINES = ("sales_order_items", "purchase_order_items", "quotation_items", "invoice_items",
         "adjustment_note_items", "supplier_bill_items")


def upgrade() -> None:
    op.add_column(CONVERSIONS, sa.Column("sale_price", sa.Numeric(10, 2), nullable=True))
    op.add_column(CONVERSIONS, sa.Column("barcode", sa.String(100), nullable=True))
    op.create_check_constraint("ck_conversion_sale_price_positive", CONVERSIONS, "sale_price > 0")
    op.create_unique_constraint(f"uq_{CONVERSIONS}_barcode", CONVERSIONS, ["barcode"])
    for table in LINES:
        op.add_column(table, sa.Column("unit_id", sa.Integer(), nullable=True))
        op.add_column(table, sa.Column("unit_name", sa.String(100), nullable=True))
        # a constant default needs no rewrite of the table (PostgreSQL 11 and later)
        op.add_column(table, sa.Column("unit_factor", sa.Numeric(12, 3), nullable=False, server_default=sa.text("1")))
        op.add_column(table, sa.Column("base_unit_name", sa.String(100), nullable=True))
        op.create_foreign_key(f"fk_{table}_unit", table, "units", ["unit_id"], ["id"], ondelete="SET NULL")
        op.create_check_constraint(f"ck_{table}_unit_factor_positive", table, "unit_factor > 0")


def downgrade() -> None:
    # A line written in cartons has a price per carton: without its factor its amount could not be worked out.
    for table in LINES:
        if op.get_bind().execute(sa.text(f"SELECT 1 FROM {table} WHERE unit_factor <> 1 LIMIT 1")).first():
            raise RuntimeError(f"{table} has lines in units of several pieces; restore a backup instead")
    for table in LINES:
        op.drop_constraint(f"ck_{table}_unit_factor_positive", table, type_="check")
        op.drop_constraint(f"fk_{table}_unit", table, type_="foreignkey")
        for column in ("base_unit_name", "unit_factor", "unit_name", "unit_id"):
            op.drop_column(table, column)
    op.drop_constraint(f"uq_{CONVERSIONS}_barcode", CONVERSIONS, type_="unique")
    op.drop_constraint("ck_conversion_sale_price_positive", CONVERSIONS, type_="check")
    op.drop_column(CONVERSIONS, "barcode")
    op.drop_column(CONVERSIONS, "sale_price")
