"""I0: outbound message queue (outbox) and signed webhooks.

Additive only: two new tables, nothing existing changes.

* ``webhook_endpoints``: where an admin wants business events sent (an n8n
  flow, an accounting connector, ...). The signing secret is NOT stored: it
  is derived from the server's secret key, the endpoint id and
  ``secret_version`` whenever a message is signed, so a database copy or
  backup never holds it. Rotating the secret bumps ``secret_version``.
* ``outbox_messages``: one row per message to send, written in the SAME
  transaction as the business change it reports (an issued invoice, a
  shipped order, ...), so a rolled-back change never sends anything and a
  committed one is never lost. A background dispatcher sends them, with
  retries; ``channel`` already allows the email (I1) and LINE (I2) senders.

Downgrade drops both tables (and with them the delivery history).

Revision ID: j01a00000001
Revises: i01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "j01a00000001"
down_revision = "i01a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "webhook_endpoints",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("url", sa.String(500), nullable=False),
        sa.Column("event_types", postgresql.ARRAY(sa.String(64)), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("secret_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name="fk_webhook_endpoints_created_by"),
        # http(s), a host, no user:password@ part, no spaces.
        sa.CheckConstraint("url ~ '^https?://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'",
                           name="ck_webhook_endpoints_url"),
        sa.CheckConstraint("cardinality(event_types) >= 1", name="ck_webhook_endpoints_event_types"),
        sa.CheckConstraint("secret_version >= 1", name="ck_webhook_endpoints_secret_version"),
    )
    op.create_table(
        "outbox_messages",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("event_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("webhook_endpoint_id", sa.Integer(), nullable=True),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="PENDING"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_status_code", sa.Integer(), nullable=True),
        sa.Column("last_error", sa.String(500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["webhook_endpoint_id"], ["webhook_endpoints.id"],
            name="fk_outbox_messages_webhook_endpoint", ondelete="CASCADE"),
        sa.CheckConstraint("channel = 'webhook' OR channel = 'email' OR channel = 'line'",
                           name="ck_outbox_messages_channel"),
        sa.CheckConstraint(
            "status = 'PENDING' OR status = 'SENDING' OR status = 'SENT' OR status = 'SIMULATED' "
            "OR status = 'DEAD' OR status = 'CANCELLED'",
            name="ck_outbox_messages_status"),
        sa.CheckConstraint("channel <> 'webhook' OR webhook_endpoint_id IS NOT NULL",
                           name="ck_outbox_messages_webhook_target"),
        sa.CheckConstraint("attempts >= 0", name="ck_outbox_messages_attempts_nonnegative"),
    )
    # The dispatcher's claim query: due PENDING rows, plus SENDING rows whose lease ran out.
    op.create_index(
        "ix_outbox_messages_due", "outbox_messages", ["next_attempt_at", "id"],
        postgresql_where=sa.text("status = 'PENDING' OR status = 'SENDING'"))
    op.create_index("ix_outbox_messages_created_at", "outbox_messages", ["created_at"])
    op.create_index("ix_outbox_messages_webhook_endpoint_id", "outbox_messages", ["webhook_endpoint_id"])


def downgrade() -> None:
    op.drop_index("ix_outbox_messages_webhook_endpoint_id", table_name="outbox_messages")
    op.drop_index("ix_outbox_messages_created_at", table_name="outbox_messages")
    op.drop_index("ix_outbox_messages_due", table_name="outbox_messages")
    op.drop_table("outbox_messages")
    op.drop_table("webhook_endpoints")
