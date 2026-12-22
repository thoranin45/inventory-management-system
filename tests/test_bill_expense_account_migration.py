"""v01a00000001: a free line of a supplier bill can name its expense account."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

U01, V01 = "u01a00000001", "v01a00000001"


def test_round_trip_keeps_the_bills(migration_engine):  # noqa: F811
    _move(migration_engine, U01)
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        user = connection.scalar(text("INSERT INTO users (username, password_hash, role) "
                                      "VALUES ('expense-mig', 'x', 'admin') RETURNING id"))
        supplier = connection.scalar(text("INSERT INTO suppliers (supplier_name) VALUES ('ผู้ให้เช่า') RETURNING id"))
        product = connection.scalar(text("INSERT INTO products (sku, product_name, stock_qty) "
                                         "VALUES ('EXP-1', 'x', 0) RETURNING id"))
        account = connection.scalar(text("INSERT INTO gl_accounts (code, name_th, account_type) "
                                         "VALUES ('5203', 'ค่าเช่า', 'EXPENSE') RETURNING id"))
        bill = connection.scalar(text(
            "INSERT INTO supplier_bills (status, supplier_id, credit_days, subtotal, discount_amount, vat_amount, "
            "grand_total, created_by_user_id) VALUES ('DRAFT', :s, 30, 2, 0, 0, 2, :u) RETURNING id"),
            {"s": supplier, "u": user})
        connection.execute(text(
            "INSERT INTO supplier_bill_items (supplier_bill_id, line_no, product_id, description, quantity, "
            "unit_price, line_total) VALUES (:b, 1, NULL, 'ค่าเช่า', 1, 1, 1), (:b, 2, :p, 'ของ', 1, 1, 1)"),
            {"b": bill, "p": product})

    _move(migration_engine, V01)
    name_it = text("UPDATE supplier_bill_items SET expense_account_id = :a WHERE line_no = :line")
    with migration_engine.begin() as connection:
        assert connection.scalar(text("SELECT count(expense_account_id) FROM supplier_bill_items")) == 0
        connection.execute(name_it, {"a": account, "line": 1})
    with pytest.raises(IntegrityError, match="expense_free_line"), migration_engine.begin() as connection:
        connection.execute(name_it, {"a": account, "line": 2})
    with pytest.raises(IntegrityError, match="expense_account"), migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM gl_accounts"))

    _move(migration_engine, U01, command.downgrade)
    assert _objects(migration_engine) == before
    with migration_engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM supplier_bill_items")) == 2
    _move(migration_engine, V01)
