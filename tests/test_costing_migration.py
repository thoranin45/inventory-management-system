"""F4a (f04a00000001): additive cost columns, back-fill from PO receipts, reversible downgrade."""
from decimal import Decimal
from uuid import uuid4

from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "f03a00000001"
F4A = "f04a00000001"


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _columns(connection, table):
    return {c["name"] for c in inspect(connection).get_columns(table)}


def _seed(c) -> dict:
    """A PO-received lot, a PO-received non-batch product, a hand-made lot, all shipped once."""
    tag = uuid4().hex[:8]
    warehouse = c.execute(text("SELECT id FROM warehouses ORDER BY id LIMIT 1")).scalar()
    location = c.execute(text("SELECT id FROM warehouse_locations WHERE warehouse_id = :w ORDER BY id LIMIT 1"),
                         {"w": warehouse}).scalar()

    def product(name, batch, standard="0"):
        return c.execute(text(
            "INSERT INTO products (sku, product_name, price, stock_qty, track_batch, track_expiry, standard_cost) "
            "VALUES (:s, :n, 10, 0, :b, false, :c) RETURNING id"),
            {"s": f"MIG-{name}-{tag}", "n": name, "b": batch, "c": standard}).scalar()

    lot_product, plain, manual = product("lot", True), product("plain", False), product("manual", True, "3.5")
    supplier = c.execute(text("INSERT INTO suppliers (supplier_name) VALUES ('mig') RETURNING id")).scalar()
    po = c.execute(text("INSERT INTO purchase_orders (po_number, supplier_id, status) "
                        "VALUES (:n, :s, 'RECEIVED') RETURNING id"), {"n": f"PO-{tag}", "s": supplier}).scalar()

    def po_line(product_id, qty, price):
        return c.execute(text("INSERT INTO purchase_order_items (po_id, product_id, quantity, received_quantity, "
                              "unit_price) VALUES (:po, :p, :q, :q, :u) RETURNING id"),
                         {"po": po, "p": product_id, "q": qty, "u": price}).scalar()

    def lot(product_id, name):
        return c.execute(text("INSERT INTO product_batches (product_id, lot_no, quantity) VALUES (:p, :l, 0) "
                              "RETURNING id"), {"p": product_id, "l": name}).scalar()

    def receipt(product_id, batch_id, item_id, qty):
        c.execute(text(
            "INSERT INTO inventory_movements (product_id, batch_id, warehouse_id, location_id, movement_type, "
            "quantity, balance_before, balance_after, purchase_order_item_id) "
            "VALUES (:p, :b, :w, :l, 'PURCHASE_RECEIPT', :q, 0, :q, :i)"),
            {"p": product_id, "b": batch_id, "w": warehouse, "l": location, "q": qty, "i": item_id})

    lot_id = lot(lot_product, "L1")
    receipt(lot_product, lot_id, po_line(lot_product, 4, "12.30"), 4)
    receipt(plain, None, po_line(plain, 2, "10.00"), 2)
    item = c.execute(text("SELECT id FROM purchase_order_items WHERE po_id = :po AND product_id = :p"),
                     {"po": po, "p": plain}).scalar()
    receipt(plain, None, item, 1)  # second receipt of the same line at the same price
    manual_lot = lot(manual, "M1")
    customer = c.execute(text("INSERT INTO customers (customer_name) VALUES ('mig') RETURNING id")).scalar()

    def order(status, shipped):
        oid = c.execute(text("INSERT INTO sales_orders (customer_id, status, total_amount) VALUES (:c, :s, 0) "
                             "RETURNING id"), {"c": customer, "s": status}).scalar()
        c.execute(text("UPDATE sales_orders SET so_number = :n, shipment_number = :sh WHERE id = :i"),
                  {"n": f"SO-M{oid}", "sh": f"SHIP-M{oid}" if shipped else None, "i": oid})
        return oid

    def allocate(order_id, product_id, batch_id, qty=1):
        so_item = c.execute(text("INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit_price, "
                                 "total_price) VALUES (:o, :p, :q, 10, 10) RETURNING id"),
                            {"o": order_id, "p": product_id, "q": qty}).scalar()
        return c.execute(text("INSERT INTO sales_order_batch_allocations (sales_order_id, sales_order_item_id, "
                              "product_id, batch_id, quantity) VALUES (:o, :i, :p, :b, :q) RETURNING id"),
                         {"o": order_id, "i": so_item, "p": product_id, "b": batch_id, "q": qty}).scalar()

    shipped, open_order = order("SHIPPED", True), order("CONFIRMED", False)
    return {
        "lot": lot_id, "plain": plain,
        "a_lot": allocate(shipped, lot_product, lot_id), "a_plain": allocate(shipped, plain, None),
        "a_manual": allocate(shipped, manual, manual_lot), "a_open": allocate(open_order, lot_product, lot_id),
    }


def test_upgrade_backfills_costs_and_downgrade_round_trips(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        ids = _seed(connection)
    _move(migration_engine, F4A)
    with migration_engine.connect() as c:
        assert c.execute(text("SELECT unit_cost FROM product_batches WHERE id = :i"),
                         {"i": ids["lot"]}).scalar() == Decimal("12.3000")
        assert c.execute(text("SELECT average_cost FROM products WHERE id = :i"),
                         {"i": ids["plain"]}).scalar() == Decimal("10.0000")
        snap = dict((r.id, (r.unit_cost, r.cost_source)) for r in c.execute(text(
            "SELECT id, unit_cost, cost_source FROM sales_order_batch_allocations WHERE id IN (:a, :b, :m, :o)"),
            {"a": ids["a_lot"], "b": ids["a_plain"], "m": ids["a_manual"], "o": ids["a_open"]}))
    assert snap == {
        ids["a_lot"]: (Decimal("12.3000"), "PO"),
        ids["a_plain"]: (Decimal("10.0000"), "AVERAGE"),
        ids["a_manual"]: (Decimal("3.5000"), "STANDARD"),
        ids["a_open"]: (None, None),  # not shipped yet: no snapshot
    }

    _move(migration_engine, PREVIOUS, command.downgrade)
    with migration_engine.connect() as c:
        assert "unit_cost" not in _columns(c, "product_batches")
        assert "average_cost" not in _columns(c, "products")
        assert not {"unit_cost", "cost_source"} & _columns(c, "sales_order_batch_allocations")
    _move(migration_engine, F4A)


def test_snapshot_check_refuses_a_cost_without_a_source(migration_engine):
    _move(migration_engine, F4A)
    with migration_engine.connect() as c:
        checks = {ck["name"] for ck in inspect(c).get_check_constraints("sales_order_batch_allocations")}
    assert "ck_sales_allocations_cost_snapshot" in checks
