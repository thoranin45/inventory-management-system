"""I3: the company's PromptPay id, for a payment QR on invoices and billing notes.

Additive only.

* company_profile.promptpay_id: the id the company's bank account is
  registered with on PromptPay, digits only: a 13-digit tax id (a company
  account) or a 10-digit mobile number. Empty = no QR is printed. Issued
  documents are not touched: the QR is drawn when a PDF is rendered, from
  the profile as it is then (like the logo), with the balance still due.

Downgrade drops the column; nothing printed depends on it.

Revision ID: m01a00000001
Revises: l01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "m01a00000001"
down_revision = "l01a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("company_profile", sa.Column("promptpay_id", sa.String(13), nullable=True))
    op.create_check_constraint(
        "ck_company_profile_promptpay_id_format", "company_profile",
        "promptpay_id ~ '^(0[0-9]{9}|[0-9]{13})$'",
    )


def downgrade() -> None:
    op.drop_constraint("ck_company_profile_promptpay_id_format", "company_profile", type_="check")
    op.drop_column("company_profile", "promptpay_id")
