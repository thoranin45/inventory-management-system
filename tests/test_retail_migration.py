"""C1 (k01a00000001): customer type + contact handles, sales channel + ship-to. Additive and reversible."""
import pytest
from alembic import command
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "j01a00000001"
K01 = "k01a00000001"


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _columns(engine, table) -> set[str]:
    with engine.connect() as connection:
        return {c["name"] for c in inspect(connection).get_columns(table)}


def test_existing_rows_become_companies_and_direct_orders_and_downgrade_removes_the_columns(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        customer_id = connection.execute(text(
            "INSERT INTO customers (customer_name, branch_code) VALUES ('mig-k01 co', '00001') RETURNING id")).scalar_one()
        connection.execute(text(
            "INSERT INTO sales_orders (so_number, customer_id, status, total_amount) "
            "VALUES ('SO-MIG-K01', :c, 'DRAFT', 0)"), {"c": customer_id})
    _move(migration_engine, K01)
    assert {"customer_type", "line_id", "facebook"} <= _columns(migration_engine, "customers")
    assert {"sales_channel", "ship_to"} <= _columns(migration_engine, "sales_orders")
    with migration_engine.begin() as connection:
        assert connection.execute(text(
            "SELECT customer_type, line_id, facebook, branch_code FROM customers WHERE id = :c"),
            {"c": customer_id}).one() == ("JURISTIC", None, None, "00001")
        assert connection.execute(text(
            "SELECT sales_channel, ship_to FROM sales_orders WHERE so_number = 'SO-MIG-K01'")).one() == ("DIRECT", None)
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert not {"customer_type", "line_id", "facebook"} & _columns(migration_engine, "customers")
    assert not {"sales_channel", "ship_to"} & _columns(migration_engine, "sales_orders")
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM sales_orders WHERE so_number = 'SO-MIG-K01'"))
        connection.execute(text("DELETE FROM customers WHERE id = :c"), {"c": customer_id})
    _move(migration_engine, K01)


@pytest.mark.parametrize("sql, constraint", [
    ("INSERT INTO customers (customer_name, customer_type) VALUES ('x', 'PERSON')", "ck_customers_customer_type"),
    ("INSERT INTO customers (customer_name, customer_type, branch_code) VALUES ('x', 'INDIVIDUAL', '00000')",
     "ck_customers_individual_no_branch"),
    ("INSERT INTO sales_orders (so_number, status, total_amount, sales_channel) VALUES ('SO-X1', 'DRAFT', 0, 'TIKTOK')",
     "ck_sales_orders_sales_channel"),
    ("INSERT INTO sales_orders (so_number, status, total_amount, ship_to) VALUES ('SO-X2', 'DRAFT', 0, '[]'::jsonb)",
     "ck_sales_orders_ship_to_object"),
])
def test_constraints_refuse_bad_rows(migration_engine, sql, constraint):
    _move(migration_engine, K01)
    with pytest.raises(IntegrityError, match=constraint):
        with migration_engine.begin() as connection:
            connection.execute(text(sql))
