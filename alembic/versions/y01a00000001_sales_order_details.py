"""What a sales order says besides its goods, and the customer's PO number on the invoice.

Every column is new and empty on the rows there are. The way back drops them,
so it refuses while any of them holds something.

Revision ID: y01a00000001
Revises: x01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "y01a00000001"
down_revision = "x01a00000001"
branch_labels = None
depends_on = None

COLUMNS = (
    ("sales_orders", "customer_reference", sa.String(100)),
    ("sales_orders", "promised_date", sa.Date()),
    ("sales_orders", "notes", sa.Text()),
    ("sales_orders", "carrier", sa.String(100)),
    ("sales_orders", "tracking_number", sa.String(100)),
    ("invoices", "customer_reference", sa.String(100)),
)


def upgrade() -> None:
    for table, name, kind in COLUMNS:
        op.add_column(table, sa.Column(name, kind, nullable=True))


def downgrade() -> None:
    for table, name, _ in COLUMNS:
        if op.get_bind().execute(sa.text(f"SELECT 1 FROM {table} WHERE {name} IS NOT NULL LIMIT 1")).first():
            raise RuntimeError(f"{table}.{name} is in use; restore a backup instead")
    for table, name, _ in reversed(COLUMNS):
        op.drop_column(table, name)
