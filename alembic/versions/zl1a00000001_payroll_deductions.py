"""What the shop withholds from employees: social security and tax, by month, and what else changes a pay.

- ``payroll_rule_sets``: the rates, each from a month on, with their source. A new ceiling is a new row. They
  come unchecked: employees can't be paid until someone records who checked them.
- ``employees``: whether they are insured (section 33), and the tax allowances they told the shop.
- ``pay_run_items``: overtime and other extras, both sides' social security, tax, other deductions, and how the
  tax was worked out. ``pay_runs``: the planned day of payment, which decides the tax year.
- A chart made from the template gets account 2116 (tax withheld from wages), when that code is free. The two
  everyday entries that send in this tax and social security move from the cost accounts to what is owed, where
  nobody changed them: a pay run books the cost already. Entries already posted stay as they are.
- Five posting rules, for a company that already chose its posting accounts.

Revision ID: zl1a00000001
Revises: zk1a00000001
"""
import json

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "zl1a00000001"
down_revision = "zk1a00000001"
branch_labels = None
depends_on = None

SSO_SOURCE = "กฎกระทรวงฐานค่าจ้างประกันสังคม มีผล 1 ม.ค. 2569 (อ่านจากข่าวประชาชาติธุรกิจ ยังไม่ได้เทียบกับราชกิจจานุเบกษา)"
TAX_SOURCE = "ประมวลรัษฎากร, คำสั่งกรมสรรพากร ป.96/2543 และเอกสารหักภาษี ณ ที่จ่ายของกรมสรรพากร (ปี 2560)"
SSO_RULES = [
    ("2026-01-01", {"rate": "5.00", "min_base": "1650.00", "max_base": "17500.00"}),
    ("2029-01-01", {"rate": "5.00", "min_base": "1650.00", "max_base": "20000.00"}),
    ("2032-01-01", {"rate": "5.00", "min_base": "1650.00", "max_base": "23000.00"}),
]
TAX_RULES = {
    "expense_percent": "50.00", "expense_max": "100000.00",
    "personal": "60000.00", "spouse": "60000.00", "child": "30000.00", "child_double": "60000.00",
    "parent": "30000.00", "disabled": "60000.00",
    "brackets": [{"over": over, "percent": percent} for over, percent in (
        ("0.00", "0.00"), ("150000.00", "5.00"), ("300000.00", "10.00"), ("500000.00", "15.00"),
        ("750000.00", "20.00"), ("1000000.00", "25.00"), ("2000000.00", "30.00"), ("5000000.00", "35.00"))],
}
RULES = [("SSO", start, data, SSO_SOURCE) for start, data in SSO_RULES] + [("TAX", "2026-01-01", TAX_RULES, TAX_SOURCE)]

TAX_ACCOUNT = "ภาษีหัก ณ ที่จ่ายเงินเดือนค้างนำส่ง"
# (everyday entry, the cost it was booked to, what is owed)
SENT_IN = (("ส่งภาษีที่หักจากเงินเดือน (ภ.ง.ด.1)", "5201", "2116"), ("ส่งเงินประกันสังคม (ยอดรวมทั้งหมด)", "5202", "2114"))
POSTING = (("WAGES_SSO_COST", "5202", "EXPENSE"), ("SSO_PAYABLE", "2114", "LIABILITY"),
           ("WAGES_TAX_PAYABLE", "2116", "LIABILITY"), ("STAFF_ADVANCE", "1112", "ASSET"),
           ("WAGES_DEDUCTED", "2103", "LIABILITY"))


def _money(name: str) -> sa.Column:
    return sa.Column(name, sa.Numeric(14, 2), nullable=False, server_default=sa.text("0"))


def upgrade() -> None:
    rule_sets = op.create_table(
        "payroll_rule_sets",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("data", postgresql.JSONB(), nullable=False),
        sa.Column("source", sa.Text(), nullable=True),
        sa.Column("checked_by_name", sa.String(100), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checked_by_user_id", sa.Integer(),
                  sa.ForeignKey("users.id", name="fk_payroll_rule_sets_checked_by"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("kind", "effective_from", name="uq_payroll_rule_sets_kind_from"),
        sa.CheckConstraint("kind = 'SSO' OR kind = 'TAX'", name="ck_payroll_rule_sets_kind"),
        sa.CheckConstraint("EXTRACT(day FROM effective_from) = 1", name="ck_payroll_rule_sets_first_of_month"),
        sa.CheckConstraint("(checked_at IS NULL) = (checked_by_name IS NULL)", name="ck_payroll_rule_sets_checked"),
    )
    insert = sa.text(f"INSERT INTO {rule_sets.name} (kind, effective_from, data, source) "
                     "VALUES (:kind, CAST(:start AS date), CAST(:data AS jsonb), :source)")
    connection = op.get_bind()
    for kind, start, data, source in RULES:
        connection.execute(insert, {"kind": kind, "start": start, "data": json.dumps(data), "source": source})

    op.add_column("employees", sa.Column("sso_insured", sa.Boolean(), nullable=False, server_default=sa.text("true")))
    op.add_column("employees", sa.Column("tax_allowances", postgresql.JSONB(), nullable=False,
                                         server_default=sa.text("'{}'::jsonb")))
    op.add_column("pay_runs", sa.Column("planned_pay_date", sa.Date(), nullable=True))
    op.execute("UPDATE pay_runs SET planned_pay_date = "
               "COALESCE(pay_date, (period_month + interval '1 month' - interval '1 day')::date)")
    op.alter_column("pay_runs", "planned_pay_date", nullable=False)

    for name in ("base_pay", "sso_wage", "sso_employee", "sso_employer", "tax", "tax_special", "other_deductions"):
        op.add_column("pay_run_items", _money(name))
    op.add_column("pay_run_items", sa.Column("extras", postgresql.JSONB(), nullable=False,
                                             server_default=sa.text("'[]'::jsonb")))
    op.add_column("pay_run_items", sa.Column("working", postgresql.JSONB(), nullable=True))
    op.execute("UPDATE pay_run_items SET base_pay = gross")
    op.create_check_constraint("ck_pay_run_items_net", "pay_run_items",
                               "net = gross - sso_employee - tax - other_deductions")
    op.create_check_constraint("ck_pay_run_items_deductions_nonnegative", "pay_run_items",
                               "sso_employee >= 0 AND sso_employer >= 0 AND tax >= 0 AND other_deductions >= 0")

    account = connection.execute(sa.text(
        "INSERT INTO gl_accounts (code, name_th, name_en, account_type, parent_id) "
        "SELECT '2116', :name, 'Tax withheld from wages', 'LIABILITY', id FROM gl_accounts "
        "WHERE code = '2100' AND is_group AND account_type = 'LIABILITY' "
        "AND NOT EXISTS (SELECT 1 FROM gl_accounts WHERE code = '2116') RETURNING id"),
        {"name": TAX_ACCOUNT}).scalar_one_or_none()
    for name, cost, owed in SENT_IN:
        if owed != "2116" or account is not None:
            _move(connection, name, cost, owed)
    for role, code, account_type in POSTING:
        if code != "2116" or account is not None:
            connection.execute(sa.text(
                "INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) "
                "SELECT :role, account.id, sales.updated_by_user_id "
                "FROM gl_posting_rules sales JOIN gl_accounts account ON account.code = :code "
                "WHERE sales.role = 'SALES' AND account.is_active AND NOT account.is_group "
                "AND account.account_type = :account_type"), {"role": role, "code": code, "account_type": account_type})


def _move(connection, name: str, source: str, target: str) -> None:
    connection.execute(sa.text(
        "UPDATE gl_quick_entries SET account_id = target.id FROM gl_accounts source, gl_accounts target "
        "WHERE gl_quick_entries.name_th = :name AND source.code = :source AND target.code = :target "
        "AND target.is_active AND NOT target.is_group AND gl_quick_entries.account_id = source.id"),
        {"name": name, "source": source, "target": target})


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE employees, pay_runs IN ACCESS EXCLUSIVE MODE"))
    if connection.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM pay_run_items WHERE kind = 'EMPLOYEE')")):
        raise RuntimeError("Employees are in pay runs: going back would lose what was withheld from them")
    connection.execute(sa.text("DELETE FROM gl_posting_rules WHERE role = ANY(:roles)"),
                       {"roles": [role for role, _, _ in POSTING]})
    for name, cost, owed in SENT_IN:
        _move(connection, name, owed, cost)
    # Kept when something was posted to it, or another line uses it: an account like any other.
    connection.execute(sa.text(
        "DELETE FROM gl_accounts account WHERE code = '2116' AND name_th = :name "
        "AND NOT EXISTS (SELECT 1 FROM journal_lines WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_quick_entries WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_posting_rules WHERE account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM supplier_bill_items WHERE expense_account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM bank_accounts WHERE gl_account_id = account.id) "
        "AND NOT EXISTS (SELECT 1 FROM gl_accounts child WHERE child.parent_id = account.id)"),
        {"name": TAX_ACCOUNT})
    op.drop_constraint("ck_pay_run_items_deductions_nonnegative", "pay_run_items", type_="check")
    op.drop_constraint("ck_pay_run_items_net", "pay_run_items", type_="check")
    for name in ("working", "extras", "other_deductions", "tax_special", "tax", "sso_employer", "sso_employee",
                 "sso_wage", "base_pay"):
        op.drop_column("pay_run_items", name)
    op.drop_column("pay_runs", "planned_pay_date")
    op.drop_column("employees", "tax_allowances")
    op.drop_column("employees", "sso_insured")
    op.drop_table("payroll_rule_sets")
