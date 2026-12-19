"""I2: LINE Official Account links for customers, link codes, document links.

Additive only.

* customers.line_user_id: the LINE Messaging API user id of the person who
  linked this customer (``U`` + 32 hex digits). It is set only by the LINE
  webhook, after the person sent the customer's link code to the shop's OA,
  and is never typed by staff (C1's ``line_id`` stays the handle staff type).
  customers.line_linked_at: when. customers.line_unfollowed_at: set when the
  person blocks or removes the OA (nothing is sent then), cleared when they
  add it again.
* line_link_codes: one-time codes an admin makes for a customer. Only an
  HMAC of the code is stored, so the table cannot be used to link.
* document_links: a link to one document's PDF, sent to the customer through
  LINE. The token is derived from the server secret key and the row id (not
  stored); a link stops working when it expires, is revoked, or the document
  is voided.

Downgrade drops the new tables and columns.

Revision ID: l01a00000001
Revises: k01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "l01a00000001"
down_revision = "k01a00000001"
branch_labels = None
depends_on = None

DOCUMENT_LINK_KINDS = ("quotation", "invoice", "adjustment_note", "billing_note", "payment_receipt")


def upgrade() -> None:
    op.add_column("customers", sa.Column("line_user_id", sa.String(33), nullable=True))
    op.add_column("customers", sa.Column("line_linked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("customers", sa.Column("line_unfollowed_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_customers_line_user_id_format", "customers", "line_user_id ~ '^U[0-9a-f]{32}$'",
    )
    op.create_index("ix_customers_line_user_id", "customers", ["line_user_id"])

    op.create_table(
        "line_link_codes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "customer_id", sa.Integer(),
            sa.ForeignKey("customers.id", name="fk_line_link_codes_customer", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("created_by", sa.String(100), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("code_hash", name="uq_line_link_codes_code_hash"),
        sa.CheckConstraint("expires_at > created_at", name="ck_line_link_codes_expiry"),
    )
    # At most one code per customer can still be used.
    op.create_index(
        "uq_line_link_codes_one_open_per_customer", "line_link_codes", ["customer_id"], unique=True,
        postgresql_where=sa.text("used_at IS NULL AND revoked_at IS NULL"),
    )

    kinds = " OR ".join(f"kind = '{k}'" for k in DOCUMENT_LINK_KINDS)
    op.create_table(
        "document_links",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("doc_id", sa.Integer(), nullable=False),
        sa.Column(
            "customer_id", sa.Integer(),
            sa.ForeignKey("customers.id", name="fk_document_links_customer", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_by", sa.String(100), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by", sa.String(100), nullable=True),
        sa.Column("open_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("last_opened_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(kinds, name="ck_document_links_kind"),
        sa.CheckConstraint("expires_at > created_at", name="ck_document_links_expiry"),
        sa.CheckConstraint("open_count >= 0", name="ck_document_links_open_count_nonnegative"),
    )
    op.create_index("ix_document_links_kind_doc_id", "document_links", ["kind", "doc_id"])


def downgrade() -> None:
    op.drop_index("ix_document_links_kind_doc_id", table_name="document_links")
    op.drop_table("document_links")
    op.drop_index("uq_line_link_codes_one_open_per_customer", table_name="line_link_codes")
    op.drop_table("line_link_codes")
    op.drop_index("ix_customers_line_user_id", table_name="customers")
    op.drop_constraint("ck_customers_line_user_id_format", "customers", type_="check")
    op.drop_column("customers", "line_unfollowed_at")
    op.drop_column("customers", "line_linked_at")
    op.drop_column("customers", "line_user_id")
