"""zm1a00000001: addresses already written become the line of their parts, and the way back."""
import pytest
from alembic import command
from sqlalchemy import text

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

BEFORE, AFTER = "zl1a00000001", "zm1a00000001"


def _people(connection):
    connection.execute(text("INSERT INTO users (id, username, role) VALUES (1, 'a', 'ADMIN')"))
    connection.execute(text("INSERT INTO employees (id, employee_code, kind, first_name, last_name, start_date, address, "
                            "created_by_user_id) VALUES (1, 'E1', 'OWNER', 'a', 'b', '2026-01-01', '99/1 ถนน', 1), "
                            "(2, 'E2', 'EMPLOYEE', 'c', 'd', '2026-01-01', NULL, 1)"))


def test_up_and_back(migration_engine):  # noqa: F811
    _move(migration_engine, BEFORE)
    objects = _objects(migration_engine)
    with migration_engine.begin() as connection:
        _people(connection)
    _move(migration_engine, AFTER)
    with migration_engine.connect() as connection:
        rows = connection.execute(text("SELECT address, address_parts FROM employees ORDER BY id")).all()
    assert [tuple(row) for row in rows] == [("99/1 ถนน", {"line": "99/1 ถนน"}), (None, None)]
    _move(migration_engine, BEFORE, command.downgrade)
    assert _objects(migration_engine) == objects


def test_no_way_back_once_a_form_was_sent_in(migration_engine):  # noqa: F811
    _move(migration_engine, AFTER)
    with migration_engine.begin() as connection:
        _people(connection)
        connection.execute(text("INSERT INTO payroll_filings (form, period, submitted_on, headcount, income_total, "
                                "amount_total, created_by_user_id) VALUES ('PND1', '2026-10-01', '2026-11-05', 1, 1, 0, 1)"))
    with pytest.raises(RuntimeError, match="sent in"):
        _move(migration_engine, BEFORE, command.downgrade)
