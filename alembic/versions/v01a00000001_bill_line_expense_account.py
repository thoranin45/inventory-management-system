"""Which account a free line of a supplier bill is a cost of (rent, electricity ...).

Additive only: one empty column on supplier_bill_items. An empty value keeps
the posting rule's account, as before. Lines of a purchase order or of a
product never have one: goods are posted to stock accounts.

Revision ID: v01a00000001
Revises: u01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "v01a00000001"
down_revision = "u01a00000001"
branch_labels = None
depends_on = None

TABLE = "supplier_bill_items"
COLUMN = "expense_account_id"


def upgrade() -> None:
    op.add_column(TABLE, sa.Column(COLUMN, sa.Integer(), nullable=True))
    op.create_foreign_key(f"fk_{TABLE}_expense_account", TABLE, "gl_accounts", [COLUMN], ["id"])
    op.create_check_constraint(
        f"ck_{TABLE}_expense_free_line", TABLE,
        f"{COLUMN} IS NULL OR (purchase_order_item_id IS NULL AND product_id IS NULL)")
    op.create_index(f"ix_{TABLE}_expense_account", TABLE, [COLUMN], postgresql_where=sa.text(f"{COLUMN} IS NOT NULL"))


def downgrade() -> None:
    # Entries already posted keep their accounts; only the choice on the line is lost.
    op.drop_index(f"ix_{TABLE}_expense_account", TABLE)
    op.drop_constraint(f"ck_{TABLE}_expense_free_line", TABLE, type_="check")
    op.drop_constraint(f"fk_{TABLE}_expense_account", TABLE, type_="foreignkey")
    op.drop_column(TABLE, COLUMN)
