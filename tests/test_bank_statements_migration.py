"""r01a00000001: three additive tables; the downgrade refuses to destroy matched transactions."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

Q01, R01 = "q01a00000001", "r01a00000001"
INSERT = """
INSERT INTO bank_transactions (bank_account_id, statement_id, row_number, row_key, day, direction, amount,
                               description, status, payment_receipt_id, payment_voucher_id, ignore_reason)
VALUES (:account, :statement, 1, :key, '2027-01-31', :direction, :amount, '', :status, :receipt, :voucher, :reason)"""


def _seed(connection) -> dict:
    user = connection.execute(text("INSERT INTO users (username, password_hash, role, is_active) "
                                   "VALUES ('bank', 'x', 'ADMIN', true) RETURNING id")).scalar_one()
    account = connection.execute(text("INSERT INTO bank_accounts (name, created_by_user_id) VALUES ('x', :u) "
                                      "RETURNING id"), {"u": user}).scalar_one()
    statement = connection.execute(text(
        "INSERT INTO bank_statements (bank_account_id, file_name, rows_new, rows_known, first_date, last_date, "
        "created_by_user_id) VALUES (:a, 'x', 1, 0, '2027-01-31', '2027-01-31', :u) RETURNING id"),
        {"a": account, "u": user}).scalar_one()
    return {"account": account, "statement": statement, "key": "k", "direction": "IN", "amount": "1.00",
            "status": "OPEN", "receipt": None, "voucher": None, "reason": None}


def test_round_trip_and_a_downgrade_that_would_lose_work(migration_engine):  # noqa: F811
    _move(migration_engine, Q01)
    before = _objects(migration_engine)
    _move(migration_engine, R01)
    assert _objects(migration_engine)[0] - before[0] == {"bank_accounts", "bank_statements", "bank_transactions"}
    _move(migration_engine, Q01, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, R01)
    with migration_engine.begin() as connection:
        connection.execute(text(INSERT), _seed(connection))
    with pytest.raises(RuntimeError, match="1 transaction"):
        _move(migration_engine, Q01, command.downgrade)


def test_the_database_refuses_an_impossible_transaction(migration_engine):  # noqa: F811
    _move(migration_engine, R01)
    with migration_engine.begin() as connection:
        good = _seed(connection)
        connection.execute(text(INSERT), good)
    for wrong in ({}, {"amount": "0"}, {"direction": "UP"}, {"status": "DONE"}, {"status": "MATCHED"},
                  {"status": "IGNORED"}, {"reason": "x"}, {"receipt": 1}, {"status": "MATCHED", "receipt": 1, "voucher": 1},
                  {"status": "MATCHED", "voucher": 1}):
        with pytest.raises(IntegrityError), migration_engine.begin() as connection:
            connection.execute(text(INSERT), {**good, "key": "k" if not wrong else str(wrong), **wrong})
