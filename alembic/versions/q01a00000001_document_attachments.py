"""Files kept with a document: a photo or PDF of the bill, slip or count sheet.

Additive only: one new table, empty. No existing table or row changes.

The downgrade drops the table and every file in it, so it refuses while there
are files: they are evidence, and nothing else holds a copy.

Revision ID: q01a00000001
Revises: p01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "q01a00000001"
down_revision = "p01a00000001"
branch_labels = None
depends_on = None

TABLE = "document_attachments"
# owner column -> (table, constraint suffix, ON DELETE)
OWNERS = {
    "supplier_bill_id": ("supplier_bills", "supplier_bill", "CASCADE"),
    "payment_voucher_id": ("payment_vouchers", "payment_voucher", None),
    "payment_receipt_id": ("payment_receipts", "payment_receipt", None),
    "stock_adjustment_request_id": ("stock_adjustment_requests", "stock_adjustment", None),
    "journal_entry_id": ("journal_entries", "journal_entry", None),
}


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), nullable=False),
        *(sa.Column(column, sa.Integer(), nullable=True) for column in OWNERS),
        sa.Column("file_name", sa.String(200), nullable=False),
        sa.Column("content_type", sa.String(32), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("original_size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        *(sa.ForeignKeyConstraint([column], [f"{table}.id"], name=f"fk_{TABLE}_{suffix}", ondelete=on_delete)
          for column, (table, suffix, on_delete) in OWNERS.items()),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name=f"fk_{TABLE}_created_by"),
        *(sa.UniqueConstraint(column, "sha256", name=f"uq_{TABLE}_{suffix}")
          for column, (_table, suffix, _on_delete) in OWNERS.items()),
        sa.CheckConstraint(f"num_nonnulls({', '.join(OWNERS)}) = 1", name=f"ck_{TABLE}_one_owner"),
        sa.CheckConstraint("content_type = 'application/pdf' OR content_type = 'image/jpeg'",
                           name=f"ck_{TABLE}_content_type"),
        sa.CheckConstraint("byte_size > 0 AND byte_size <= 10485760", name=f"ck_{TABLE}_byte_size_range"),
    )
    op.create_index(f"ix_{TABLE}_sha256", TABLE, ["sha256"])
    # Photos and PDFs are compressed already: keep PostgreSQL from trying again on every write.
    op.execute(f"ALTER TABLE {TABLE} ALTER COLUMN content SET STORAGE EXTERNAL")


def downgrade() -> None:
    files = op.get_bind().execute(sa.text(f"SELECT count(*) FROM {TABLE}")).scalar_one()
    if files:
        raise RuntimeError(f"Refusing to drop {TABLE}: it holds {files} attached file(s). "
                           "Save or remove them first, or restore the backup taken before the upgrade.")
    op.drop_table(TABLE)
