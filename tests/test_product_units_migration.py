"""w01a00000001: units of a product with a price and bar code, and the unit of a document line."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

V01, W01 = "v01a00000001", "w01a00000001"


def test_old_lines_keep_their_meaning_and_cartons_stop_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, V01)
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        user = connection.scalar(text("INSERT INTO users (username, password_hash, role) "
                                      "VALUES ('units-mig', 'x', 'admin') RETURNING id"))
        supplier = connection.scalar(text("INSERT INTO suppliers (supplier_name) VALUES ('ผู้ขาย') RETURNING id"))
        product = connection.scalar(text("INSERT INTO products (sku, product_name, stock_qty) "
                                         "VALUES ('UNIT-1', 'น้ำ', 0) RETURNING id"))
        unit = connection.scalar(text("INSERT INTO units (code, name, unit_type) VALUES ('CARTON', 'ลัง', 'OTHER') RETURNING id"))
        bill = connection.scalar(text(
            "INSERT INTO supplier_bills (status, supplier_id, credit_days, subtotal, discount_amount, vat_amount, "
            "grand_total, created_by_user_id) VALUES ('DRAFT', :s, 30, 20, 0, 0, 20, :u) RETURNING id"),
            {"s": supplier, "u": user})
        connection.execute(text(
            "INSERT INTO supplier_bill_items (supplier_bill_id, line_no, product_id, description, quantity, "
            "unit_price, line_total) VALUES (:b, 1, :p, 'น้ำ', 2, 10, 20)"), {"b": bill, "p": product})

    _move(migration_engine, W01)
    line = "SELECT unit_id, unit_name, unit_factor, base_unit_name, quantity, line_total FROM supplier_bill_items"
    with migration_engine.begin() as connection:
        assert tuple(map(str, connection.execute(text(line)).one())) == ("None", "None", "1.000", "None", "2.000", "20.00")
        connection.execute(text("UPDATE supplier_bill_items SET unit_factor = 12, unit_id = :u"), {"u": unit})
        connection.execute(text("DELETE FROM units"))  # the line keeps its own words
        assert connection.scalar(text("SELECT unit_id FROM supplier_bill_items")) is None
    with pytest.raises(IntegrityError, match="unit_factor_positive"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE supplier_bill_items SET unit_factor = 0"))

    with pytest.raises(RuntimeError, match="restore a backup"):
        _move(migration_engine, V01, command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE supplier_bill_items SET unit_factor = 1"))
    _move(migration_engine, V01, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, W01)
