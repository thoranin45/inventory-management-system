"""Everyday money entries: which accounts hold money, and the plain-language list of what money is for.

Additive only: one column on ``gl_accounts`` (false for every account) and one
new table, empty. The template and the "suggested" button fill them; nothing is
posted by the migration.

The downgrade drops both. No journal entry depends on them, and they can be
entered again.

Revision ID: p01a00000001
Revises: o01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "p01a00000001"
down_revision = "o01a00000001"
branch_labels = None
depends_on = None

MONEY_CHECK = "ck_gl_accounts_money_is_asset"


def upgrade() -> None:
    op.add_column("gl_accounts", sa.Column("is_money", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.create_check_constraint(MONEY_CHECK, "gl_accounts",
                               "NOT is_money OR (account_type = 'ASSET' AND NOT is_group)")
    op.create_table(
        "gl_quick_entries",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("direction", sa.String(8), nullable=False),
        sa.Column("name_th", sa.String(200), nullable=False),
        sa.Column("name_en", sa.String(200), nullable=True),
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("direction", "name_th", name="uq_gl_quick_entries_name"),
        sa.ForeignKeyConstraint(["account_id"], ["gl_accounts.id"], name="fk_gl_quick_entries_account"),
        sa.CheckConstraint("direction = 'PAY' OR direction = 'RECEIVE'", name="ck_gl_quick_entries_direction"),
    )


def downgrade() -> None:
    op.drop_table("gl_quick_entries")
    op.drop_constraint(MONEY_CHECK, "gl_accounts", type_="check")
    op.drop_column("gl_accounts", "is_money")
