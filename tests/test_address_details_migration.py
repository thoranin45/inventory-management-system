"""UI pack 3c (i01a00000001): address detail parts + PO snapshots, additive and reversible."""
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "h01a00000001"
I01 = "i01a00000001"
DETAILS = ("house_no", "building", "floor", "room", "moo", "soi", "road")


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _columns(engine, table) -> set[str]:
    with engine.connect() as connection:
        return {c["name"] for c in inspect(connection).get_columns(table)}


def test_upgrade_adds_detail_parts_and_keeps_every_address(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (customer_name, address, address_line, billing_address, billing_address_line) "
            "VALUES ('mig-c', '1 ถนนสุขุมวิท กรุงเทพฯ 10110', '1 ถนนสุขุมวิท กรุงเทพฯ 10110', 'บิล', 'บิล')"
        ))
        connection.execute(text(
            "INSERT INTO suppliers (supplier_name, address, address_line) VALUES ('mig-s', 'BKK', 'BKK')"))
        connection.execute(text(
            "INSERT INTO purchase_orders (po_number, supplier_id, status) "
            "VALUES ('PO-I01', (SELECT id FROM suppliers WHERE supplier_name = 'mig-s'), 'CONFIRMED')"
        ))
    _move(migration_engine, I01)

    customers = _columns(migration_engine, "customers")
    assert {f"address_{p}" for p in DETAILS} | {f"billing_address_{p}" for p in DETAILS} <= customers
    assert {f"address_{p}" for p in DETAILS} <= _columns(migration_engine, "suppliers")
    assert {f"address_th_{p}" for p in DETAILS} | {f"address_en_{p}" for p in DETAILS} <= _columns(
        migration_engine, "company_profile")
    assert {"seller_snapshot", "supplier_snapshot"} <= _columns(migration_engine, "purchase_orders")

    with migration_engine.connect() as connection:
        row = connection.execute(text(
            "SELECT address, address_line, address_house_no, address_road, billing_address_line "
            "FROM customers WHERE customer_name = 'mig-c'")).one()
        po = connection.execute(text(
            "SELECT seller_snapshot, supplier_snapshot FROM purchase_orders WHERE po_number = 'PO-I01'")).one()
    # Nothing is split by guessing: the old text stays printed and in the street line.
    assert tuple(row) == ("1 ถนนสุขุมวิท กรุงเทพฯ 10110", "1 ถนนสุขุมวิท กรุงเทพฯ 10110", None, None, "บิล")
    assert tuple(po) == (None, None)


def test_downgrade_round_trip_keeps_printed_text(migration_engine):
    _move(migration_engine, I01)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (customer_name, address, address_house_no, address_soi, address_province) "
            "VALUES ('mig-down', '5 ซอยนิมมาน 9 จังหวัดเชียงใหม่', '5', 'นิมมาน 9', 'เชียงใหม่')"
        ))
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert not {f"address_{p}" for p in DETAILS} & _columns(migration_engine, "customers")
    assert not {"seller_snapshot", "supplier_snapshot"} & _columns(migration_engine, "purchase_orders")
    with migration_engine.connect() as connection:
        printed, province = connection.execute(text(
            "SELECT address, address_province FROM customers WHERE customer_name = 'mig-down'")).one()
    assert (printed, province) == ("5 ซอยนิมมาน 9 จังหวัดเชียงใหม่", "เชียงใหม่")
    _move(migration_engine, I01)
    assert "address_road" in _columns(migration_engine, "customers")
