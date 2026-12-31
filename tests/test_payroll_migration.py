"""zk1a00000001: new empty tables, the drawings account in a chart from the template, and the way back."""
import pytest
from alembic import command
from sqlalchemy import text

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

BEFORE, AFTER = "zj1a00000001", "zk1a00000001"
TAKES = "เจ้าของเบิกเงินไปใช้ส่วนตัว"


def _chart(connection, *, taken=False):
    connection.execute(text("INSERT INTO users (id, username, role) VALUES (1, 'a', 'ADMIN')"))
    connection.execute(text(
        "INSERT INTO gl_accounts (id, code, name_th, account_type, is_group) VALUES (1, '3000', 'ส่วนของเจ้าของ', 'EQUITY', "
        "true), (2, '1112', 'ลูกหนี้อื่น', 'ASSET', false), (3, '4101', 'ขาย', 'REVENUE', false), "
        "(4, '5201', 'เงินเดือน', 'EXPENSE', false)" + (", (5, '3004', 'ของเดิม', 'EQUITY', false)" if taken else "")))
    connection.execute(text("SELECT setval('gl_accounts_id_seq', 10)"))
    connection.execute(text("INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) VALUES ('SALES', 3, 1)"))
    connection.execute(text("INSERT INTO gl_quick_entries (direction, name_th, account_id) VALUES "
                            f"('PAY', '{TAKES}', 2), ('PAY', 'ให้พนักงานยืม', 2)"))


def _state(engine):
    with engine.connect() as connection:
        rules = dict(connection.execute(text("SELECT role, code FROM gl_posting_rules r JOIN gl_accounts a "
                                             "ON a.id = r.account_id")).all())
        entries = dict(connection.execute(text("SELECT q.name_th, code FROM gl_quick_entries q JOIN gl_accounts a "
                                               "ON a.id = q.account_id")).all())
        return rules, entries, connection.scalar(text("SELECT count(*) FROM gl_accounts"))


def test_a_chart_from_the_template_gets_the_account_and_gives_it_back(migration_engine):  # noqa: F811
    _move(migration_engine, BEFORE)
    objects = _objects(migration_engine)
    with migration_engine.begin() as connection:
        _chart(connection)
    before = _state(migration_engine)
    _move(migration_engine, AFTER)
    assert _state(migration_engine) == ({"SALES": "4101", "OWNER_DRAWINGS": "3004", "WAGES": "5201"},
                                        {TAKES: "3004", "ให้พนักงานยืม": "1112"}, 5)
    with migration_engine.connect() as connection:
        assert connection.execute(text("SELECT parent_id, account_type FROM gl_accounts WHERE code = '3004'")
                                  ).one() == (1, "EQUITY")
        assert connection.scalar(text("SELECT can_see_pay FROM users")) is False
    _move(migration_engine, BEFORE, command.downgrade)
    assert _state(migration_engine) == before and _objects(migration_engine) == objects


def test_an_account_of_their_own_is_left_alone(migration_engine):  # noqa: F811
    _move(migration_engine, BEFORE)
    with migration_engine.begin() as connection:
        _chart(connection, taken=True)
    _move(migration_engine, AFTER)
    assert _state(migration_engine) == ({"SALES": "4101", "WAGES": "5201"}, {TAKES: "1112", "ให้พนักงานยืม": "1112"}, 5)


def test_no_way_back_once_someone_is_in_the_register(migration_engine):  # noqa: F811
    _move(migration_engine, AFTER)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO users (id, username, role) VALUES (1, 'a', 'ADMIN')"))
        connection.execute(text("INSERT INTO employees (employee_code, kind, first_name, last_name, start_date, "
                                "created_by_user_id) VALUES ('E', 'OWNER', 'a', 'b', '2026-01-01', 1)"))
    with pytest.raises(RuntimeError, match="paid what"):
        _move(migration_engine, BEFORE, command.downgrade)
