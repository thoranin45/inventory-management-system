"""The products a shop puts on the buttons of the counter page. Empty: what sold in the most orders lately.

Revision ID: zd1a00000001
Revises: zc1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zd1a00000001"
down_revision = "zc1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "counter_quick_products",
        sa.Column("product_id", sa.Integer(),
                  sa.ForeignKey("products.id", name="fk_counter_quick_products_product"), primary_key=True,
                  autoincrement=False),
        sa.Column("position", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("counter_quick_products")
