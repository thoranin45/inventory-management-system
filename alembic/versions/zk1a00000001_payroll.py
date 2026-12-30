"""Employees and pay runs, and the owner's drawings account.

- ``employees``, ``employee_pay_rates``, ``pay_runs``, ``pay_run_items``: new and empty.
- ``users.can_see_pay``: off for everyone. The first admin who opens the pages can take it, and from then on
  only someone who has it can give it.
- A chart made from the template gets account 3004 (owner's drawings), when that code is free. The shop is a
  sole proprietor's: what the owner takes lowers equity, it is not a cost and not a debt to the shop. The two
  everyday entries "owner takes money" and "owner returns money" move there from 1112, where nobody changed
  them. Entries already posted stay as they are.
- Two posting rules, for drawings and for wages. A company that already chose its posting accounts gets the
  template's, so its ledger keeps posting without a visit to the setup page.

Revision ID: zk1a00000001
Revises: zj1a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "zk1a00000001"
down_revision = "zj1a00000001"
branch_labels = None
depends_on = None

DRAWINGS_NAME = "ถอนใช้ส่วนตัวของเจ้าของ"
OWNER_ENTRIES = ("เจ้าของเบิกเงินไปใช้ส่วนตัว", "เจ้าของคืนเงินที่เบิกไปใช้ส่วนตัว")


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def _user(name: str, constraint: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.Integer(), sa.ForeignKey("users.id", name=constraint), nullable=nullable)


def _money(name: str, **options) -> sa.Column:
    return sa.Column(name, sa.Numeric(14, 2), nullable=False, **options)


def upgrade() -> None:
    op.add_column("users", sa.Column("can_see_pay", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.create_table(
        "employees",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("employee_code", sa.String(20), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("title", sa.String(30), nullable=True),
        sa.Column("first_name", sa.String(100), nullable=False),
        sa.Column("last_name", sa.String(100), nullable=False),
        sa.Column("nickname", sa.String(50), nullable=True),
        sa.Column("national_id", sa.String(13), nullable=True),
        sa.Column("position", sa.String(100), nullable=True),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=True),
        sa.Column("phone", sa.String(50), nullable=True),
        sa.Column("address", sa.Text(), nullable=True),
        sa.Column("bank_name", sa.String(100), nullable=True),
        sa.Column("bank_account_no", sa.String(30), nullable=True),
        _user("user_id", "fk_employees_user", nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        _now("created_at"),
        _now("updated_at"),
        _user("created_by_user_id", "fk_employees_created_by"),
        sa.UniqueConstraint("employee_code", name="uq_employees_employee_code"),
        sa.UniqueConstraint("user_id", name="uq_employees_user"),
        sa.CheckConstraint("kind = 'OWNER' OR kind = 'EMPLOYEE'", name="ck_employees_kind"),
        sa.CheckConstraint("end_date IS NULL OR end_date >= start_date", name="ck_employees_dates"),
        sa.CheckConstraint("national_id ~ '^[0-9]{13}$'", name="ck_employees_national_id_format"),
    )
    op.create_index("uq_employees_one_owner", "employees", ["kind"], unique=True,
                    postgresql_where=sa.text("kind = 'OWNER'"))
    op.create_index("uq_employees_national_id", "employees", ["national_id"], unique=True,
                    postgresql_where=sa.text("national_id IS NOT NULL"))
    op.create_table(
        "employee_pay_rates",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("employee_id", sa.Integer(), sa.ForeignKey(
            "employees.id", name="fk_employee_pay_rates_employee", ondelete="CASCADE"), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("pay_basis", sa.String(8), nullable=False),
        _money("amount"),
        _now("created_at"),
        _user("created_by_user_id", "fk_employee_pay_rates_created_by"),
        sa.UniqueConstraint("employee_id", "effective_from", name="uq_employee_pay_rates_from"),
        sa.CheckConstraint("pay_basis = 'MONTHLY' OR pay_basis = 'DAILY'", name="ck_employee_pay_rates_basis"),
        sa.CheckConstraint("amount > 0", name="ck_employee_pay_rates_amount_positive"),
        sa.CheckConstraint("EXTRACT(day FROM effective_from) = 1", name="ck_employee_pay_rates_first_of_month"),
    )
    op.create_table(
        "pay_runs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("run_number", sa.String(20), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="DRAFT"),
        sa.Column("period_month", sa.Date(), nullable=False),
        _money("gross_total", server_default=sa.text("0")),
        _money("net_total", server_default=sa.text("0")),
        sa.Column("pay_date", sa.Date(), nullable=True),
        sa.Column("method", sa.String(16), nullable=True),
        sa.Column("reference", sa.String(100), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("seller_snapshot", postgresql.JSONB(), nullable=True),
        sa.Column("void_reason", sa.Text(), nullable=True),
        _now("created_at"),
        _user("created_by_user_id", "fk_pay_runs_created_by"),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        _user("confirmed_by_user_id", "fk_pay_runs_confirmed_by", nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        _user("paid_by_user_id", "fk_pay_runs_paid_by", nullable=True),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        _user("voided_by_user_id", "fk_pay_runs_voided_by", nullable=True),
        sa.UniqueConstraint("run_number", name="uq_pay_runs_run_number"),
        sa.CheckConstraint("status ~ '^(DRAFT|CONFIRMED|PAID|VOID)$'", name="ck_pay_runs_status"),
        sa.CheckConstraint("status = 'DRAFT' OR run_number IS NOT NULL", name="ck_pay_runs_number_once_confirmed"),
        sa.CheckConstraint("status <> 'PAID' OR (pay_date IS NOT NULL AND method IS NOT NULL AND paid_at IS NOT NULL)",
                           name="ck_pay_runs_paid_details"),
        sa.CheckConstraint("status <> 'VOID' OR (voided_at IS NOT NULL AND void_reason IS NOT NULL)",
                           name="ck_pay_runs_void_details"),
        sa.CheckConstraint("method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_pay_runs_method"),
        sa.CheckConstraint("EXTRACT(day FROM period_month) = 1", name="ck_pay_runs_first_of_month"),
        sa.CheckConstraint("gross_total >= 0 AND net_total >= 0", name="ck_pay_runs_totals_nonnegative"),
    )
    op.create_index("ix_pay_runs_period_month", "pay_runs", ["period_month", "id"])
    op.create_table(
        "pay_run_items",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("pay_run_id", sa.Integer(), sa.ForeignKey(
            "pay_runs.id", name="fk_pay_run_items_run", ondelete="CASCADE"), nullable=False),
        sa.Column("line_no", sa.SmallInteger(), nullable=False),
        sa.Column("employee_id", sa.Integer(), sa.ForeignKey("employees.id", name="fk_pay_run_items_employee"),
                  nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("pay_rate_id", sa.Integer(), sa.ForeignKey("employee_pay_rates.id", name="fk_pay_run_items_rate"),
                  nullable=False),
        sa.Column("pay_basis", sa.String(8), nullable=False),
        _money("rate"),
        sa.Column("days", sa.Numeric(5, 2), nullable=True),
        _money("gross"),
        _money("net"),
        sa.Column("employee_snapshot", postgresql.JSONB(), nullable=True),
        sa.UniqueConstraint("pay_run_id", "employee_id", name="uq_pay_run_items_run_employee"),
        sa.UniqueConstraint("pay_run_id", "line_no", name="uq_pay_run_items_run_line"),
        sa.CheckConstraint("kind = 'OWNER' OR kind = 'EMPLOYEE'", name="ck_pay_run_items_kind"),
        sa.CheckConstraint("pay_basis = 'MONTHLY' OR pay_basis = 'DAILY'", name="ck_pay_run_items_basis"),
        sa.CheckConstraint("days >= 0 AND days <= 31", name="ck_pay_run_items_days_range"),
        sa.CheckConstraint("pay_basis = 'MONTHLY' OR days IS NOT NULL", name="ck_pay_run_items_daily_has_days"),
        sa.CheckConstraint("gross >= 0 AND net >= 0 AND net <= gross", name="ck_pay_run_items_amounts"),
    )
    op.create_index("ix_pay_run_items_employee_id", "pay_run_items", ["employee_id"])
    op.create_index("ix_pay_run_items_pay_rate_id", "pay_run_items", ["pay_rate_id"])

    connection = op.get_bind()
    drawings = connection.execute(sa.text(
        "INSERT INTO gl_accounts (code, name_th, name_en, account_type, parent_id) "
        "SELECT '3004', :name, 'Owner''s drawings', 'EQUITY', id FROM gl_accounts "
        "WHERE code = '3000' AND is_group AND account_type = 'EQUITY' "
        "AND NOT EXISTS (SELECT 1 FROM gl_accounts WHERE code = '3004') RETURNING id"),
        {"name": DRAWINGS_NAME}).scalar_one_or_none()
    if drawings is not None:
        connection.execute(sa.text(
            "UPDATE gl_quick_entries SET account_id = :drawings WHERE name_th = ANY(:names) "
            "AND account_id = (SELECT id FROM gl_accounts WHERE code = '1112')"),
            {"drawings": drawings, "names": list(OWNER_ENTRIES)})
        _add_rule(connection, "OWNER_DRAWINGS", "3004", "EQUITY")
    _add_rule(connection, "WAGES", "5201", "EXPENSE")


def _add_rule(connection, role: str, code: str, account_type: str) -> None:
    connection.execute(sa.text(
        "INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) "
        "SELECT :role, account.id, sales.updated_by_user_id "
        "FROM gl_posting_rules sales JOIN gl_accounts account ON account.code = :code "
        "WHERE sales.role = 'SALES' AND account.is_active AND NOT account.is_group "
        "AND account.account_type = :account_type"), {"role": role, "code": code, "account_type": account_type})


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE employees, pay_runs IN ACCESS EXCLUSIVE MODE"))
    if connection.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM employees) OR EXISTS (SELECT 1 FROM pay_runs)")):
        raise RuntimeError("Employees or pay runs exist: going back would lose who was paid what")
    connection.execute(sa.text("DELETE FROM gl_posting_rules WHERE role = 'OWNER_DRAWINGS' OR role = 'WAGES'"))
    connection.execute(sa.text(
        "UPDATE gl_quick_entries SET account_id = (SELECT id FROM gl_accounts WHERE code = '1112') "
        "WHERE name_th = ANY(:names) AND account_id = (SELECT id FROM gl_accounts WHERE code = '3004') "
        "AND EXISTS (SELECT 1 FROM gl_accounts WHERE code = '1112')"), {"names": list(OWNER_ENTRIES)})
    # Kept when something was posted to it, or another line uses it: an account like any other.
    connection.execute(sa.text(
        "DELETE FROM gl_accounts account WHERE code = '3004' AND name_th = :name "
        "AND NOT EXISTS (SELECT 1 FROM journal_lines WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_quick_entries WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_posting_rules WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM supplier_bill_items WHERE expense_account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM bank_accounts WHERE gl_account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_accounts child WHERE child.parent_id = account.id)"),
        {"name": DRAWINGS_NAME})
    op.drop_table("pay_run_items")
    op.drop_table("pay_runs")
    op.drop_table("employee_pay_rates")
    op.drop_table("employees")
    op.drop_column("users", "can_see_pay")
