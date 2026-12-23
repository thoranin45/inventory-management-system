"""x01a00000001: one product may be on two lines of a sales document when their units differ."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

W01, X01 = "w01a00000001", "x01a00000001"
LINE = ("INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit_price, total_price, unit_factor) "
        "VALUES (:o, :p, 12, 10, 120, :f)")


def test_two_units_are_two_lines_and_stop_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, W01)
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        ids = {"p": connection.scalar(text("INSERT INTO products (sku, product_name, stock_qty) "
                                           "VALUES ('TWO-1', 'น้ำ', 0) RETURNING id")),
               "o": connection.scalar(text("INSERT INTO sales_orders (so_number, status) VALUES ('SO-1', 'DRAFT') RETURNING id"))}
        connection.execute(text(LINE), {**ids, "f": 1})
    with pytest.raises(IntegrityError, match="order_product"), migration_engine.begin() as connection:
        connection.execute(text(LINE), {**ids, "f": 12})

    _move(migration_engine, X01)
    with migration_engine.begin() as connection:
        connection.execute(text(LINE), {**ids, "f": 12})
    with pytest.raises(IntegrityError, match="order_product_unit"), migration_engine.begin() as connection:
        connection.execute(text(LINE), {**ids, "f": 12})

    with pytest.raises(RuntimeError, match="restore a backup"):
        _move(migration_engine, W01, command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM sales_order_items WHERE unit_factor = 12"))
    _move(migration_engine, W01, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, X01)
