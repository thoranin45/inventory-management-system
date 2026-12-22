"""Bank accounts, imported statements and what each bank transaction is for.

Additive only: three new tables, empty. No existing table or row changes.

The downgrade drops them, so it refuses while there are transactions: which
document each one was matched with is people's work and is held nowhere else.

Revision ID: r01a00000001
Revises: q01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "r01a00000001"
down_revision = "q01a00000001"
branch_labels = None
depends_on = None

DOCUMENTS = {"payment_receipt_id": ("payment_receipts", "payment_receipt"),
             "payment_voucher_id": ("payment_vouchers", "payment_voucher"),
             "journal_entry_id": ("journal_entries", "journal_entry")}


def _now(name: str = "created_at") -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "bank_accounts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("number_tail", sa.String(4), nullable=True),
        sa.Column("gl_account_id", sa.Integer(), nullable=True),
        sa.Column("file_layout", postgresql.JSONB(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        _now(),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_bank_accounts_name"),
        sa.ForeignKeyConstraint(["gl_account_id"], ["gl_accounts.id"], name="fk_bank_accounts_gl_account"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name="fk_bank_accounts_created_by"),
        sa.CheckConstraint("number_tail IS NULL OR number_tail ~ '^[0-9]{3,4}$'",
                           name="ck_bank_accounts_number_tail"),
    )
    op.create_table(
        "bank_statements",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("bank_account_id", sa.Integer(), nullable=False),
        sa.Column("file_name", sa.String(200), nullable=False),
        sa.Column("rows_new", sa.Integer(), nullable=False),
        sa.Column("rows_known", sa.Integer(), nullable=False),
        sa.Column("first_date", sa.Date(), nullable=False),
        sa.Column("last_date", sa.Date(), nullable=False),
        _now(),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["bank_account_id"], ["bank_accounts.id"], name="fk_bank_statements_account"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name="fk_bank_statements_created_by"),
        sa.CheckConstraint("rows_new > 0 AND rows_known >= 0", name="ck_bank_statements_rows"),
        sa.CheckConstraint("first_date <= last_date", name="ck_bank_statements_dates"),
    )
    op.create_index("ix_bank_statements_bank_account_id", "bank_statements", ["bank_account_id", "id"])
    op.create_table(
        "bank_transactions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("bank_account_id", sa.Integer(), nullable=False),
        sa.Column("statement_id", sa.Integer(), nullable=False),
        sa.Column("row_number", sa.Integer(), nullable=False),
        sa.Column("row_key", sa.String(64), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("clock", sa.Time(), nullable=True),
        sa.Column("direction", sa.String(3), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("balance", sa.Numeric(14, 2), nullable=True),
        sa.Column("description", sa.String(500), nullable=False),
        sa.Column("status", sa.String(8), nullable=False, server_default="OPEN"),
        *(sa.Column(column, sa.Integer(), nullable=True) for column in DOCUMENTS),
        sa.Column("ignore_reason", sa.String(200), nullable=True),
        sa.Column("matched_automatically", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_by_user_id", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["bank_account_id"], ["bank_accounts.id"], name="fk_bank_transactions_account"),
        sa.ForeignKeyConstraint(["statement_id"], ["bank_statements.id"], name="fk_bank_transactions_statement"),
        *(sa.ForeignKeyConstraint([column], [f"{table}.id"], name=f"fk_bank_transactions_{suffix}")
          for column, (table, suffix) in DOCUMENTS.items()),
        sa.ForeignKeyConstraint(["resolved_by_user_id"], ["users.id"], name="fk_bank_transactions_resolved_by"),
        sa.UniqueConstraint("bank_account_id", "row_key", name="uq_bank_transactions_row"),
        sa.UniqueConstraint("payment_receipt_id", name="uq_bank_transactions_payment_receipt"),
        sa.UniqueConstraint("payment_voucher_id", name="uq_bank_transactions_payment_voucher"),
        sa.UniqueConstraint("journal_entry_id", "bank_account_id", name="uq_bank_transactions_journal_entry"),
        sa.CheckConstraint("status = 'OPEN' OR status = 'MATCHED' OR status = 'IGNORED'",
                           name="ck_bank_transactions_status"),
        sa.CheckConstraint("direction = 'IN' OR direction = 'OUT'", name="ck_bank_transactions_direction"),
        sa.CheckConstraint("amount > 0", name="ck_bank_transactions_amount_positive"),
        sa.CheckConstraint(f"num_nonnulls({', '.join(DOCUMENTS)}) = (CASE WHEN status = 'MATCHED' THEN 1 ELSE 0 END)",
                           name="ck_bank_transactions_one_document_iff_matched"),
        sa.CheckConstraint("(status = 'IGNORED') = (ignore_reason IS NOT NULL)",
                           name="ck_bank_transactions_reason_iff_ignored"),
        sa.CheckConstraint("(payment_receipt_id IS NULL OR direction = 'IN') AND "
                           "(payment_voucher_id IS NULL OR direction = 'OUT')",
                           name="ck_bank_transactions_document_direction"),
    )
    op.create_index("ix_bank_transactions_account_status_day", "bank_transactions",
                    ["bank_account_id", "status", "day"])
    op.create_index("ix_bank_transactions_statement_id", "bank_transactions", ["statement_id"])


def downgrade() -> None:
    rows = op.get_bind().execute(sa.text("SELECT count(*) FROM bank_transactions")).scalar_one()
    if rows:
        raise RuntimeError(f"Refusing to drop the bank tables: they hold {rows} transaction(s). "
                           "Restore the backup taken before the upgrade instead.")
    op.drop_table("bank_transactions")
    op.drop_table("bank_statements")
    op.drop_table("bank_accounts")
