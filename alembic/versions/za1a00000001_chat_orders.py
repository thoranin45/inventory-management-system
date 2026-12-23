"""Orders written in a chat: the keys other programs hand them in with, and the orders waiting for a person.

Additive: two new tables. The way back refuses while a chat order is kept.

Revision ID: za1a00000001
Revises: z01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "za1a00000001"
down_revision = "z01a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "api_keys",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("key_hash", sa.String(64), nullable=False),
        sa.Column("last_characters", sa.String(4), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_by_user_id", sa.Integer(), sa.ForeignKey("users.id", name="fk_api_keys_created_by"),
                  nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("key_hash", name="uq_api_keys_key_hash"),
    )
    op.create_table(
        "chat_orders",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("message_id", sa.String(200), nullable=False),
        sa.Column("source", sa.String(100), nullable=False),
        sa.Column("sender_id", sa.String(100), nullable=True),
        sa.Column("sender_name", sa.String(255), nullable=True),
        sa.Column("phone", sa.String(50), nullable=True),
        sa.Column("address", sa.String(500), nullable=True),
        sa.Column("message", sa.Text(), nullable=True),
        sa.Column("lines", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("status", sa.String(16), nullable=False, server_default="NEW"),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("sales_order_id", sa.Integer(),
                  sa.ForeignKey("sales_orders.id", name="fk_chat_orders_sales_order"), nullable=True),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("handled_by_user_id", sa.Integer(), sa.ForeignKey("users.id", name="fk_chat_orders_handled_by"),
                  nullable=True),
        sa.UniqueConstraint("channel", "message_id", name="uq_chat_orders_message"),
        sa.UniqueConstraint("sales_order_id", name="uq_chat_orders_sales_order"),
        sa.CheckConstraint("channel = 'LINE' OR channel = 'FACEBOOK' OR channel = 'OTHER'",
                           name="ck_chat_orders_channel"),
        sa.CheckConstraint("jsonb_typeof(lines) = 'array'", name="ck_chat_orders_lines_array"),
        sa.CheckConstraint(
            "(status = 'NEW' AND sales_order_id IS NULL AND handled_at IS NULL AND handled_by_user_id IS NULL) OR "
            "(status = 'ORDERED' AND sales_order_id IS NOT NULL AND handled_at IS NOT NULL "
            "AND handled_by_user_id IS NOT NULL) OR "
            "(status = 'DISMISSED' AND sales_order_id IS NULL AND handled_at IS NOT NULL "
            "AND handled_by_user_id IS NOT NULL)",
            name="ck_chat_orders_status"),
    )
    op.create_index("ix_chat_orders_status_id", "chat_orders", ["status", "id"])
    op.create_index("ix_chat_orders_sender", "chat_orders", ["channel", "sender_id"])


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM chat_orders LIMIT 1")).first():
        raise RuntimeError("chat orders are kept here; restore a backup instead")
    op.drop_table("chat_orders")
    op.drop_table("api_keys")
