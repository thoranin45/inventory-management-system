"""Which products customers can order on the LINE order page.

Additive: one column, off for every product. The way back refuses while a product is on.

Revision ID: zf1a00000001
Revises: ze1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zf1a00000001"
down_revision = "ze1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("products", sa.Column("sell_in_line", sa.Boolean(), nullable=False, server_default=sa.text("false")))


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM products WHERE sell_in_line LIMIT 1")).first():
        raise RuntimeError("the products chosen for the order page are kept here; restore a backup instead")
    op.drop_column("products", "sell_in_line")
