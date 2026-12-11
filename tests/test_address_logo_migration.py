"""UI pack 3b (h01a00000001): address parts + company_logo, additive and reversible."""
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "g01a00000001"
H01 = "h01a00000001"
PARTS = ("line", "subdistrict", "district", "province", "postal_code")


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _columns(engine, table) -> set[str]:
    with engine.connect() as connection:
        return {c["name"] for c in inspect(connection).get_columns(table)}


def _tables(engine) -> set[str]:
    with engine.connect() as connection:
        return set(inspect(connection).get_table_names())


def test_upgrade_moves_every_existing_address_into_its_street_line(migration_engine):
    _move(migration_engine, PREVIOUS)
    long_billing = "ก" * 900
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (customer_name, address, billing_address) "
            "VALUES ('mig-a', '1 ถนนสุขุมวิท กรุงเทพฯ 10110', :billing), ('mig-b', NULL, '   ')"
        ), {"billing": long_billing})
        connection.execute(text("INSERT INTO suppliers (supplier_name, address) VALUES ('mig-s', 'BKK')"))
        connection.execute(text(
            "INSERT INTO company_profile (id, address_th, address_en) VALUES (1, '99 ถนนพระราม 9', NULL)"
        ))
    _move(migration_engine, H01)

    assert {f"address_{p}" for p in PARTS} | {f"billing_address_{p}" for p in PARTS} <= _columns(
        migration_engine, "customers")
    assert {f"address_{p}" for p in PARTS} <= _columns(migration_engine, "suppliers")
    assert {f"address_th_{p}" for p in PARTS} | {f"address_en_{p}" for p in PARTS} <= _columns(
        migration_engine, "company_profile")
    assert "company_logo" in _tables(migration_engine)

    with migration_engine.connect() as connection:
        a = connection.execute(text(
            "SELECT address, address_line, address_province, billing_address_line "
            "FROM customers WHERE customer_name = 'mig-a'")).one()
        b = connection.execute(text(
            "SELECT address_line, billing_address_line FROM customers WHERE customer_name = 'mig-b'")).one()
        s = connection.execute(text("SELECT address_line FROM suppliers WHERE supplier_name = 'mig-s'")).scalar()
        c = connection.execute(text("SELECT address_th_line, address_en_line FROM company_profile")).one()
    # The printed text is untouched and copied whole (even 900 characters) into the street line.
    assert tuple(a) == ("1 ถนนสุขุมวิท กรุงเทพฯ 10110", "1 ถนนสุขุมวิท กรุงเทพฯ 10110", None, long_billing)
    assert tuple(b) == (None, None)  # blank text is not copied
    assert s == "BKK"
    assert tuple(c) == ("99 ถนนพระราม 9", None)


def test_postal_code_constraint_and_logo_singleton(migration_engine):
    _move(migration_engine, H01)
    with migration_engine.connect() as connection:
        checks = {c["name"] for c in inspect(connection).get_check_constraints("customers")}
        logo_checks = {c["name"] for c in inspect(connection).get_check_constraints("company_logo")}
    assert {"ck_customers_address_postal_code_format", "ck_customers_billing_address_postal_code_format"} <= checks
    assert {"ck_company_logo_singleton", "ck_company_logo_content_type"} <= logo_checks


def test_downgrade_round_trip_keeps_printed_text(migration_engine):
    _move(migration_engine, H01)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (customer_name, address, address_line, address_province, address_postal_code) "
            "VALUES ('mig-down', '5 ถนนนิมมาน จังหวัดเชียงใหม่ 50200', '5 ถนนนิมมาน', 'เชียงใหม่', '50200')"
        ))
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert not {f"address_{p}" for p in PARTS} & _columns(migration_engine, "customers")
    assert "company_logo" not in _tables(migration_engine)
    with migration_engine.connect() as connection:
        printed = connection.execute(text(
            "SELECT address FROM customers WHERE customer_name = 'mig-down'")).scalar()
    assert printed == "5 ถนนนิมมาน จังหวัดเชียงใหม่ 50200"
    _move(migration_engine, H01)
    assert "company_logo" in _tables(migration_engine)
