"""t01a00000001: existing lines are product lines, new rules follow the chart, and the downgrade is guarded."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move
from tests.test_migrations import migration_engine  # noqa: F401

S01, T01 = "s01a00000001", "t01a00000001"
RULES = "SELECT r.role, a.code FROM gl_posting_rules r JOIN gl_accounts a ON a.id = r.account_id ORDER BY r.role"


def _seed(connection) -> dict:
    one = lambda sql, **values: connection.execute(text(sql), values).scalar()  # noqa: E731
    user = one("INSERT INTO users (username, password_hash, role) VALUES ('svc-mig', 'x', 'admin') RETURNING id")
    customer = one("INSERT INTO customers (customer_name) VALUES ('service migration') RETURNING id")
    product = one("INSERT INTO products (sku, product_name, price, stock_qty) VALUES ('SVC-MIG', 'x', 1, 0) RETURNING id")
    order = one("INSERT INTO sales_orders (so_number, customer_id, status, total_amount) "
                "VALUES ('SO-MIG-SVC', :c, 'SHIPPED', 0) RETURNING id", c=customer)
    invoice = one("INSERT INTO invoices (status, sales_order_id, customer_id, credit_days, subtotal, discount_total, "
                  "vat_base, vat_amount, grand_total, created_by_user_id) "
                  "VALUES ('DRAFT', :o, :c, 0, 1, 0, 1, 0, 1, :u) RETURNING id", o=order, c=customer, u=user)
    connection.execute(text("INSERT INTO invoice_items (invoice_id, line_no, product_id, description, quantity, "
                            "unit_price, discount_amount, line_total) VALUES (:i, 1, :p, 'x', 1, 1, 0, 1)"),
                       {"i": invoice, "p": product})
    return {"user": user, "customer": customer, "invoice": invoice}


def _accounts(connection, codes):
    for code in codes:
        connection.execute(text(
            "INSERT INTO gl_accounts (code, name_th, name_en, account_type, is_group, is_active) "
            "VALUES (:code, :code, :code, 'REVENUE', false, true)"), {"code": code})


def test_existing_lines_and_rules(migration_engine):  # noqa: F811
    _move(migration_engine, S01)
    with migration_engine.begin() as connection:
        ids = _seed(connection)
        _accounts(connection, ("4101", "4102"))  # this chart has no delivery income account
        connection.execute(text("INSERT INTO gl_posting_rules (role, account_id, updated_by_user_id) "
                                "SELECT 'SALES', id, :u FROM gl_accounts WHERE code = '4101'"), {"u": ids["user"]})
    _move(migration_engine, T01)
    with migration_engine.connect() as connection:
        assert connection.execute(text("SELECT item_type FROM invoice_items")).scalar_one() == "PRODUCT"
        assert connection.execute(text(RULES)).all() == [("SALES", "4101"), ("SERVICE_INCOME", "4102")]
    with pytest.raises(IntegrityError, match="product_iff_product_line"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE invoice_items SET product_id = NULL"))
    _move(migration_engine, S01, command.downgrade)
    with migration_engine.connect() as connection:
        assert connection.execute(text(RULES)).all() == [("SALES", "4101")]
    _move(migration_engine, T01)


def test_no_rules_are_added_before_the_first_setup(migration_engine):  # noqa: F811
    _move(migration_engine, S01)
    with migration_engine.begin() as connection:
        _accounts(connection, ("4101", "4102", "4104"))
    _move(migration_engine, T01)
    with migration_engine.connect() as connection:
        assert connection.execute(text(RULES)).all() == []


def test_downgrade_refuses_to_lose_a_service_invoice(migration_engine):  # noqa: F811
    _move(migration_engine, T01)
    with migration_engine.begin() as connection:
        ids = _seed(connection)
        connection.execute(text("INSERT INTO invoice_items (invoice_id, line_no, item_type, description, quantity, "
                                "unit_price, discount_amount, line_total) VALUES (:i, 2, 'SHIPPING', 'x', 1, 1, 0, 1)"),
                           {"i": ids["invoice"]})
    with pytest.raises(RuntimeError, match="delivery or service lines"):
        _move(migration_engine, S01, command.downgrade)
