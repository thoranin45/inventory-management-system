"""Facebook Messenger beside LINE: who wrote to the shop's Page, their customer, and messages to them.

``messenger_contacts`` keeps the people Meta told us of and when they last wrote. A customer can be linked to
a Facebook account as to a LINE one, never the walk-in customer. Messages may have the channel ``messenger``,
and the rule that one thing is told once covers it. Nothing that is there changes. The way back stops while
Messenger was used: it would drop who the customers are and what they were told.

Revision ID: zj1a00000001
Revises: zi1a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "zj1a00000001"
down_revision = "zi1a00000001"
branch_labels = None
depends_on = None

CHANNELS = "channel = 'webhook' OR channel = 'email' OR channel = 'line'"


def _channels(allowed: str) -> None:
    op.drop_constraint("ck_outbox_messages_channel", "outbox_messages", type_="check")
    op.create_check_constraint("ck_outbox_messages_channel", "outbox_messages", allowed)


def upgrade() -> None:
    op.create_table(
        "messenger_contacts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.String(32), nullable=False),
        sa.Column("name", sa.String(100), nullable=True),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("user_id", name="uq_messenger_contacts_user_id"),
        sa.CheckConstraint("user_id ~ '^[0-9]{1,32}$'", name="ck_messenger_contacts_user_id_format"),
    )
    op.add_column("customers", sa.Column("messenger_user_id", sa.String(32), nullable=True))
    op.add_column("customers", sa.Column("messenger_linked_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("ck_customers_messenger_user_id_format", "customers", "messenger_user_id ~ '^[0-9]{1,32}$'")
    op.create_index("ix_customers_messenger_user_id", "customers", ["messenger_user_id"])
    op.drop_constraint("ck_customers_walk_in_not_linked", "customers", type_="check")
    op.create_check_constraint("ck_customers_walk_in_not_linked", "customers",
                               "NOT is_walk_in OR (line_user_id IS NULL AND messenger_user_id IS NULL)")
    op.add_column("payment_notices", sa.Column("messenger_user_id", sa.String(32), nullable=True))
    _channels(f"{CHANNELS} OR channel = 'messenger'")
    op.create_index("uq_outbox_messages_chat_event", "outbox_messages", ["event_id"], unique=True,
                    postgresql_where=sa.text("channel = 'line' OR channel = 'messenger'"))
    op.drop_index("uq_outbox_messages_line_event", table_name="outbox_messages")


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM messenger_contacts) "
                                    "OR EXISTS (SELECT 1 FROM outbox_messages WHERE channel = 'messenger')")):
        raise RuntimeError("Messenger was used: going back would lose who wrote to the shop and what they were told")
    op.create_index("uq_outbox_messages_line_event", "outbox_messages", ["event_id"], unique=True,
                    postgresql_where=sa.text("channel = 'line'"))
    op.drop_index("uq_outbox_messages_chat_event", table_name="outbox_messages")
    _channels(CHANNELS)
    op.drop_column("payment_notices", "messenger_user_id")
    op.drop_constraint("ck_customers_walk_in_not_linked", "customers", type_="check")
    op.create_check_constraint("ck_customers_walk_in_not_linked", "customers", "NOT is_walk_in OR line_user_id IS NULL")
    op.drop_index("ix_customers_messenger_user_id", table_name="customers")
    op.drop_constraint("ck_customers_messenger_user_id_format", "customers", type_="check")
    op.drop_column("customers", "messenger_linked_at")
    op.drop_column("customers", "messenger_user_id")
    op.drop_table("messenger_contacts")
