"""What a customer adds to a chat order besides the goods and the address.

Additive: one empty column. The way back refuses while a note is kept.

Revision ID: zb1a00000001
Revises: za1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zb1a00000001"
down_revision = "za1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("chat_orders", sa.Column("note", sa.String(1000), nullable=True))


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM chat_orders WHERE note IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("notes of chat orders are kept here; restore a backup instead")
    op.drop_column("chat_orders", "note")
