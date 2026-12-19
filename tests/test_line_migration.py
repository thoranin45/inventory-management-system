"""I2 (l01a00000001): LINE link columns, link codes, document links. Additive and reversible."""
import pytest
from alembic import command
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "k01a00000001"
L01 = "l01a00000001"
LINE_COLUMNS = {"line_user_id", "line_linked_at", "line_unfollowed_at"}


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _inspect(engine):
    with engine.connect() as connection:
        inspector = inspect(connection)
        return {c["name"] for c in inspector.get_columns("customers")}, set(inspector.get_table_names())


def test_existing_customers_are_not_linked_and_downgrade_removes_everything(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        customer_id = connection.execute(text(
            "INSERT INTO customers (customer_name) VALUES ('mig-l01 co') RETURNING id")).scalar_one()
    _move(migration_engine, L01)
    columns, tables = _inspect(migration_engine)
    assert LINE_COLUMNS <= columns and {"line_link_codes", "document_links"} <= tables
    with migration_engine.begin() as connection:
        assert connection.execute(text(
            "SELECT line_user_id, line_linked_at, line_unfollowed_at FROM customers WHERE id = :c"),
            {"c": customer_id}).one() == (None, None, None)
    _move(migration_engine, PREVIOUS, command.downgrade)
    columns, tables = _inspect(migration_engine)
    assert not LINE_COLUMNS & columns and not {"line_link_codes", "document_links"} & tables
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM customers WHERE id = :c"), {"c": customer_id})
    _move(migration_engine, L01)


@pytest.mark.parametrize("sql, constraint", [
    ("INSERT INTO customers (customer_name, line_user_id) VALUES ('x', 'not-a-line-user')",
     "ck_customers_line_user_id_format"),
    ("INSERT INTO customers (customer_name, line_user_id) VALUES ('x', 'U' || repeat('A', 32))",
     "ck_customers_line_user_id_format"),
    ("INSERT INTO document_links (kind, doc_id, created_by, expires_at) VALUES ('purchase_order', 1, 'a', now() + "
     "interval '1 day')", "ck_document_links_kind"),
    ("INSERT INTO document_links (kind, doc_id, created_by, expires_at) VALUES ('invoice', 1, 'a', now() - "
     "interval '1 day')", "ck_document_links_expiry"),
    ("INSERT INTO line_link_codes (customer_id, code_hash, created_by, expires_at) VALUES "
     "((SELECT min(id) FROM customers), 'h', 'a', now() - interval '1 day')", "ck_line_link_codes_expiry"),
])
def test_constraints_refuse_bad_rows(migration_engine, sql, constraint):
    _move(migration_engine, L01)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO customers (customer_name) VALUES ('mig-l01 constraint')"))
    try:
        with pytest.raises(IntegrityError, match=constraint):
            with migration_engine.begin() as connection:
                connection.execute(text(sql))
    finally:
        with migration_engine.begin() as connection:
            connection.execute(text("DELETE FROM customers WHERE customer_name = 'mig-l01 constraint'"))


def test_one_open_link_code_per_customer(migration_engine):
    _move(migration_engine, L01)
    with migration_engine.begin() as connection:
        customer_id = connection.execute(text(
            "INSERT INTO customers (customer_name) VALUES ('mig-l01 codes') RETURNING id")).scalar_one()
    insert = text("INSERT INTO line_link_codes (customer_id, code_hash, created_by, expires_at) "
                  "VALUES (:c, :h, 'a', now() + interval '7 days')")
    try:
        with migration_engine.begin() as connection:
            connection.execute(insert, {"c": customer_id, "h": "a" * 64})
        with pytest.raises(IntegrityError, match="uq_line_link_codes_one_open_per_customer"):
            with migration_engine.begin() as connection:
                connection.execute(insert, {"c": customer_id, "h": "b" * 64})
        with migration_engine.begin() as connection:  # a used code no longer counts
            connection.execute(text("UPDATE line_link_codes SET used_at = now() WHERE customer_id = :c"),
                               {"c": customer_id})
            connection.execute(insert, {"c": customer_id, "h": "b" * 64})
    finally:
        with migration_engine.begin() as connection:  # codes go with the customer (ON DELETE CASCADE)
            connection.execute(text("DELETE FROM customers WHERE id = :c"), {"c": customer_id})
            assert connection.execute(text("SELECT count(*) FROM line_link_codes WHERE customer_id = :c"),
                                      {"c": customer_id}).scalar_one() == 0
