"""GL1: posting documents to the ledger (rules, on/off setting, one row per document).

Additive only: three new tables. Nothing is posted by the migration and
posting stays off until an admin turns it on, so every document flow behaves
as before.

Downgrade is guarded: it refuses once a document has been posted or is waiting
to be posted, because the link between documents and their entries would be
lost. Rules and the setting alone can be entered again and are dropped.

Revision ID: o01a00000001
Revises: n01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "o01a00000001"
down_revision = "n01a00000001"
branch_labels = None
depends_on = None

_NOW = sa.text("now()")


def _timestamp(name: str):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=_NOW)


def upgrade() -> None:
    op.create_table(
        "gl_posting_rules",
        sa.Column("role", sa.String(40), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=False),
        _timestamp("updated_at"),
        sa.Column("updated_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("role"),
        sa.ForeignKeyConstraint(["account_id"], ["gl_accounts.id"], name="fk_gl_posting_rules_account"),
        sa.ForeignKeyConstraint(["updated_by_user_id"], ["users.id"], name="fk_gl_posting_rules_updated_by"),
    )

    op.create_table(
        "gl_posting_settings",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("start_date", sa.Date(), nullable=True),
        _timestamp("updated_at"),
        sa.Column("updated_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["updated_by_user_id"], ["users.id"], name="fk_gl_posting_settings_updated_by"),
        sa.CheckConstraint("id = 1", name="ck_gl_posting_settings_singleton"),
        sa.CheckConstraint("NOT enabled OR start_date IS NOT NULL", name="ck_gl_posting_settings_start_date"),
    )

    op.create_table(
        "gl_postings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("source_type", sa.String(32), nullable=False),
        sa.Column("source_id", sa.Integer(), nullable=False),
        sa.Column("document_number", sa.String(100), nullable=True),
        sa.Column("description", sa.String(500), nullable=False),
        sa.Column("entry_date", sa.Date(), nullable=False),
        sa.Column("lines", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("problem", sa.String(32), nullable=True),
        sa.Column("problem_detail", sa.String(300), nullable=True),
        sa.Column("cost_note", sa.String(16), nullable=True),
        sa.Column("journal_entry_id", sa.Integer(), nullable=True),
        sa.Column("void_date", sa.Date(), nullable=True),
        sa.Column("void_reason", sa.Text(), nullable=True),
        _timestamp("created_at"),
        _timestamp("tried_at"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("source_type", "source_id", name="uq_gl_postings_source"),
        sa.UniqueConstraint("journal_entry_id", name="uq_gl_postings_journal_entry"),
        sa.ForeignKeyConstraint(["journal_entry_id"], ["journal_entries.id"], name="fk_gl_postings_journal_entry"),
        sa.CheckConstraint("status ~ '^(WAITING|POSTED|EMPTY|CANCELLED|REVERSE_WAITING|REVERSED)$'",
                           name="ck_gl_postings_status"),
        sa.CheckConstraint("(status ~ '^(POSTED|REVERSE_WAITING|REVERSED)$') = (journal_entry_id IS NOT NULL)",
                           name="ck_gl_postings_entry_iff_posted"),
        sa.CheckConstraint("(status ~ 'WAITING$') = (problem IS NOT NULL)", name="ck_gl_postings_problem_iff_waiting"),
        sa.CheckConstraint("status !~ '^REVERSE' OR void_date IS NOT NULL", name="ck_gl_postings_void_date"),
        sa.CheckConstraint("cost_note ~ '^(MISSING|ESTIMATED)$'", name="ck_gl_postings_cost_note"),
    )
    op.create_index("ix_gl_postings_waiting", "gl_postings", ["entry_date", "id"],
                    postgresql_where=sa.text("problem IS NOT NULL"))


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM gl_postings)")).scalar():
        raise RuntimeError(
            "Refusing to downgrade: gl_postings has rows. Dropping it would lose which journal entry belongs to "
            "which document; restore a backup taken before the upgrade instead.")
    for table in ("gl_postings", "gl_posting_settings", "gl_posting_rules"):
        op.drop_table(table)
