"""What the QR of an attached transfer slip says: the sending bank and its reference.

Additive only: two empty columns on document_attachments. Files attached
before this keep them empty; nothing reads old files again.

Revision ID: s01a00000001
Revises: r01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "s01a00000001"
down_revision = "r01a00000001"
branch_labels = None
depends_on = None

TABLE = "document_attachments"


def upgrade() -> None:
    op.add_column(TABLE, sa.Column("slip_bank", sa.String(3), nullable=True))
    op.add_column(TABLE, sa.Column("slip_reference", sa.String(99), nullable=True))
    op.create_check_constraint(f"ck_{TABLE}_slip_complete", TABLE, "num_nonnulls(slip_bank, slip_reference) <> 1")
    op.create_index(f"ix_{TABLE}_slip_reference", TABLE, ["slip_reference"])


def downgrade() -> None:
    # Loses nothing of value: the slips themselves stay, and the QR can be read again.
    op.drop_index(f"ix_{TABLE}_slip_reference", TABLE)
    op.drop_constraint(f"ck_{TABLE}_slip_complete", TABLE)
    op.drop_column(TABLE, "slip_reference")
    op.drop_column(TABLE, "slip_bank")
