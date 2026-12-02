"""F4b (f05a00000001): additive payables migration with a guarded downgrade."""
import pytest
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "f04a00000001"
F4B = "f05a00000001"
NEW_TABLES = {"supplier_bills", "supplier_bill_items", "payment_vouchers", "payment_voucher_allocations"}


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def test_upgrade_adds_tables_and_optional_supplier_columns(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.connect() as connection:
        before = set(inspect(connection).get_table_names())
    _move(migration_engine, F4B)
    with migration_engine.connect() as connection:
        inspector = inspect(connection)
        assert set(inspector.get_table_names()) - before == NEW_TABLES
        columns = {c["name"]: c for c in inspector.get_columns("suppliers")}
        assert all(columns[name]["nullable"] for name in ("tax_id", "branch_code", "credit_term_days"))


def test_downgrade_round_trip_when_empty(migration_engine):
    _move(migration_engine, F4B)
    _move(migration_engine, PREVIOUS, command.downgrade)
    with migration_engine.connect() as connection:
        assert not NEW_TABLES & set(inspect(connection).get_table_names())
        assert "tax_id" not in {c["name"] for c in inspect(connection).get_columns("suppliers")}
    _move(migration_engine, F4B)


def test_downgrade_refuses_to_destroy_bills(migration_engine):
    _move(migration_engine, F4B)
    with migration_engine.begin() as connection:
        user_id = connection.execute(text(
            "INSERT INTO users (username, password_hash, role) VALUES ('bl-mig', 'x', 'admin') RETURNING id"
        )).scalar()
        supplier_id = connection.execute(text(
            "INSERT INTO suppliers (supplier_name) VALUES ('BL migration') RETURNING id")).scalar()
        connection.execute(text(
            "INSERT INTO supplier_bills (status, supplier_id, credit_days, subtotal, discount_amount, vat_amount, "
            "grand_total, created_by_user_id) VALUES ('DRAFT', :s, 30, 0, 0, 0, 0, :u)"
        ), {"s": supplier_id, "u": user_id})
    with pytest.raises(RuntimeError, match="Refusing to downgrade f05a00000001"):
        _move(migration_engine, PREVIOUS, command.downgrade)
