"""zl1a00000001: the rates, what pay runs already hold, the account of the tax withheld, and the way back."""
from datetime import date
from decimal import Decimal

import pytest
from alembic import command
from sqlalchemy import text

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_payroll_migration import _state

BEFORE, AFTER = "zk1a00000001", "zl1a00000001"
TAX, SSO = "ส่งภาษีที่หักจากเงินเดือน (ภ.ง.ด.1)", "ส่งเงินประกันสังคม (ยอดรวมทั้งหมด)"


def _user(connection):
    connection.execute(text("INSERT INTO users (id, username, role) VALUES (1, 'a', 'ADMIN')"))


def _chart(connection, *, taken=False):
    _user(connection)
    connection.execute(text(
        "INSERT INTO gl_accounts (id, code, name_th, account_type, is_group) VALUES (1, '2100', 'หนี้สิน', 'LIABILITY', true), "
        "(2, '2114', 'ประกันสังคมค้าง', 'LIABILITY', false), (3, '4101', 'ขาย', 'REVENUE', false), "
        "(4, '5201', 'เงินเดือน', 'EXPENSE', false), (5, '5202', 'สมทบ', 'EXPENSE', false), "
        "(6, '1112', 'ลูกหนี้อื่น', 'ASSET', false), (7, '2103', 'เจ้าหนี้อื่น', 'LIABILITY', false)"
        + (", (8, '2116', 'ของเดิม', 'LIABILITY', false)" if taken else "")))
    connection.execute(text("SELECT setval('gl_accounts_id_seq', 10)"))
    connection.execute(text("INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) VALUES ('SALES', 3, 1)"))
    connection.execute(text("INSERT INTO gl_quick_entries (direction, name_th, account_id) VALUES "
                            f"('PAY', '{TAX}', 4), ('PAY', '{SSO}', 5), ('PAY', 'จ่ายเงินเดือน', 4)"))


def _run(connection, kind):
    connection.execute(text("INSERT INTO employees (id, employee_code, kind, first_name, last_name, start_date, "
                            "created_by_user_id) VALUES (1, 'E', :kind, 'a', 'b', '2026-01-01', 1)"), {"kind": kind})
    connection.execute(text("INSERT INTO employee_pay_rates (id, employee_id, effective_from, pay_basis, amount, "
                            "created_by_user_id) VALUES (1, 1, '2026-01-01', 'MONTHLY', 30000, 1)"))
    connection.execute(text("INSERT INTO pay_runs (id, period_month, gross_total, net_total, created_by_user_id, "
                            "planned_pay_date) VALUES (1, '2026-02-01', 30000, 30000, 1, '2026-02-28')"
                            if kind == "EMPLOYEE" else
                            "INSERT INTO pay_runs (id, period_month, gross_total, net_total, created_by_user_id) "
                            "VALUES (1, '2026-02-01', 30000, 30000, 1)"))
    connection.execute(text("INSERT INTO pay_run_items (pay_run_id, line_no, employee_id, kind, pay_rate_id, pay_basis, "
                            "rate, gross, net) VALUES (1, 1, 1, :kind, 1, 'MONTHLY', 30000, 30000, 30000)"), {"kind": kind})


def test_up_and_back(migration_engine):  # noqa: F811
    _move(migration_engine, BEFORE)
    objects = _objects(migration_engine)
    with migration_engine.begin() as connection:
        _chart(connection)
        _run(connection, "OWNER")
    before = _state(migration_engine)
    _move(migration_engine, AFTER)
    assert _state(migration_engine) == (
        {"SALES": "4101", "WAGES_SSO_COST": "5202", "SSO_PAYABLE": "2114", "WAGES_TAX_PAYABLE": "2116",
         "STAFF_ADVANCE": "1112", "WAGES_DEDUCTED": "2103"},
        {TAX: "2116", SSO: "2114", "จ่ายเงินเดือน": "5201"}, 8)
    with migration_engine.connect() as connection:
        assert connection.execute(text("SELECT base_pay, extras, sso_employee, tax, net FROM pay_run_items")).one() == (
            Decimal("30000.00"), [], Decimal("0.00"), Decimal("0.00"), Decimal("30000.00"))
        assert connection.scalar(text("SELECT planned_pay_date FROM pay_runs")) == date(2026, 2, 28)
        rules = connection.execute(text("SELECT kind, effective_from, data->>'max_base', checked_at FROM payroll_rule_sets "
                                        "ORDER BY kind, effective_from")).all()
        assert [tuple(row) for row in rules] == [
            ("SSO", date(2026, 1, 1), "17500.00", None), ("SSO", date(2029, 1, 1), "20000.00", None),
            ("SSO", date(2032, 1, 1), "23000.00", None), ("TAX", date(2026, 1, 1), None, None)]
    _move(migration_engine, BEFORE, command.downgrade)
    assert _state(migration_engine) == before and _objects(migration_engine) == objects


def test_an_account_of_their_own_is_left_alone(migration_engine):  # noqa: F811
    _move(migration_engine, BEFORE)
    with migration_engine.begin() as connection:
        _chart(connection, taken=True)
    _move(migration_engine, AFTER)
    rules, entries, accounts = _state(migration_engine)
    assert "WAGES_TAX_PAYABLE" not in rules and entries[TAX] == "5201" and entries[SSO] == "2114" and accounts == 8


def test_no_way_back_once_employees_are_in_a_run(migration_engine):  # noqa: F811
    _move(migration_engine, AFTER)
    with migration_engine.begin() as connection:
        _user(connection)
        _run(connection, "EMPLOYEE")
    with pytest.raises(RuntimeError, match="withheld"):
        _move(migration_engine, BEFORE, command.downgrade)
