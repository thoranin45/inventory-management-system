"""What the shop sends to the Revenue Department and the Social Security Office about its employees.

- ``payroll_filings``: which form of which month or year someone sent in, when, and with what totals; also the
  yearly certificates (50 bis) handed to each employee. The system itself sends nothing.
- ``employees.address_parts``: the address in parts, which the yearly tax file asks for. An address already
  written stays whole, as the line of its parts; ``address`` stays the printed text.

Revision ID: zm1a00000001
Revises: zl1a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "zm1a00000001"
down_revision = "zl1a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("employees", sa.Column("address_parts", postgresql.JSONB(), nullable=True))
    op.execute("UPDATE employees SET address_parts = jsonb_build_object('line', address) WHERE address IS NOT NULL")
    op.create_table(
        "payroll_filings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("form", sa.String(8), nullable=False),
        sa.Column("period", sa.Date(), nullable=False),
        sa.Column("employee_id", sa.Integer(), sa.ForeignKey("employees.id", name="fk_payroll_filings_employee"),
                  nullable=True),
        sa.Column("submitted_on", sa.Date(), nullable=False),
        sa.Column("reference", sa.String(100), nullable=True),
        sa.Column("headcount", sa.Integer(), nullable=False),
        sa.Column("income_total", sa.Numeric(14, 2), nullable=False),
        sa.Column("amount_total", sa.Numeric(14, 2), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_by_user_id", sa.Integer(), sa.ForeignKey("users.id", name="fk_payroll_filings_created_by"),
                  nullable=False),
        sa.CheckConstraint("form ~ '^(PND1|SSO|PND1A|CERT)$'", name="ck_payroll_filings_form"),
        sa.CheckConstraint("(form = 'CERT') = (employee_id IS NOT NULL)", name="ck_payroll_filings_employee"),
        sa.CheckConstraint("EXTRACT(day FROM period) = 1", name="ck_payroll_filings_first_of_month"),
        sa.UniqueConstraint("form", "period", "employee_id", name="uq_payroll_filings_once",
                            postgresql_nulls_not_distinct=True),
    )


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE payroll_filings IN ACCESS EXCLUSIVE MODE"))
    if connection.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM payroll_filings)")):
        raise RuntimeError("Forms were marked as sent in: going back would lose when, and with what totals")
    op.drop_table("payroll_filings")
    op.drop_column("employees", "address_parts")
