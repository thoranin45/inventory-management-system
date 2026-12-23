"""A sales order besides its goods: writing a draft again, what is left to sell, PO number, dates and tracking."""
from datetime import date

import pytest
from alembic import command
from sqlalchemy import text

from app.models import AuditLog, SalesOrder, SalesOrderItem
from app.services import invoice_pdf, shipping_papers
from tests.test_general_ledger_migration import _move, _objects
from tests.test_invoices import _draft, _issued, customer, make_order  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_outbox import _create, _messages, clean_outbox  # noqa: F401
from tests.test_product_units import API, _customer, _data, _line, _refused, _water
from tests.test_sales_order_fulfillment import action, advance, detail
from tests.test_shipping_papers import _texts
from tests.test_stock import _create_batch, _create_product

ORDERS = f"{API}/sales-orders"
DETAILS = {"customer_reference": " PO-7788 ", "promised_date": "2026-12-25", "notes": "ลูกค้าประจำ โทรก่อนส่ง"}


def _loose(product, quantity="3.000", price="10.00") -> dict:
    return {"product_id": product["id"], "quantity": quantity, "unit_price": price}


def _new(client, headers, items, **extra) -> int:
    body = {"customer_id": _customer(client, headers), "items": items, **extra}
    return _data(client.post(f"{ORDERS}/", headers=headers, json=body))["sales_order_id"]


def _history(db, order_id) -> list[tuple[str, str]]:
    db.expire_all()
    return [(a.action, a.description.split(". ", 1)[1]) for a in db.query(AuditLog).filter_by(
        table_name="sales_orders", record_id=order_id).order_by(AuditLog.id)]


# ---------------------------------------------------------------- a draft written again


def test_a_draft_is_written_again_from_the_start(client, admin_headers, db_session):
    water, other = _water(client, admin_headers), _create_product(client, admin_headers)
    order_id = _new(client, admin_headers, [_line(water, 2), _loose(water)], **DETAILS)
    before = detail(client, admin_headers, order_id)
    assert (before["customer_reference"], before["promised_date"]) == ("PO-7788", "2026-12-25")

    body = {"customer_id": _customer(client, admin_headers), "sales_channel": "LINE",
            "items": [_loose(other, "1.500", "20.00"), _line(water, 1)]}
    saved = _data(client.put(f"{ORDERS}/{order_id}", headers=admin_headers, json=body))

    after = detail(client, admin_headers, order_id)
    assert (saved["so_number"], after["so_number"], after["status"]) == (before["so_number"],) * 2 + ("DRAFT",)
    assert (after["customer_id"], after["sales_channel"]) == (body["customer_id"], "LINE")
    assert after["ship_to"]["name"] == after["customer_name"] and after["ship_to"]["matches_customer"] is True
    # what is left out is emptied, not kept from before
    assert (after["customer_reference"], after["promised_date"], after["notes"]) == (None, None, None)
    assert [(i["product_id"], i["quantity"], i["unit_factor"]) for i in after["items"]] == [
        (other["id"], 1.5, 1), (water["id"], 12, 12)]
    assert after["total_amount"] == saved["total_amount"] == sum(i["total_price"] for i in after["items"]) == 130
    assert db_session.query(SalesOrderItem).filter_by(sales_order_id=order_id).count() == 2
    assert _history(db_session, order_id)[-1] == ("UPDATE_SALES_ORDER", "Lines 2; total 230.00 -> 130.00")


def test_only_a_draft_and_only_a_whole_one(client, admin_headers, warehouse_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock="5.000")
    order_id = _new(client, admin_headers, [_loose(product)])
    body = {"customer_id": _customer(client, admin_headers), "items": [_loose(product, "1.000")]}
    url = f"{ORDERS}/{order_id}"

    assert client.put(url, headers=warehouse_headers, json=body).status_code == 403
    assert client.put(f"{ORDERS}/999999999", headers=admin_headers, json=body).status_code == 404
    assert client.put(url, headers=admin_headers, json={**body, "customer_id": 999999999}).status_code == 404
    # a product that is gone: the order stays as it was, lines and all
    bad = [_loose(product, "1.000"), {"product_id": 999999999, "quantity": "1", "unit_price": "1"}]
    assert client.put(url, headers=admin_headers, json={**body, "items": bad}).status_code == 404
    kept = detail(client, admin_headers, order_id)
    assert [i["quantity"] for i in kept["items"]] == [3] and kept["customer_id"] != body["customer_id"]

    advance(client, admin_headers, order_id, "CONFIRMED")
    _refused(client.put(url, headers=admin_headers, json=body), "requires DRAFT", 409)


def test_an_own_ship_to_is_told_apart_from_a_copy(client, admin_headers):
    product = _create_product(client, admin_headers)
    order_id = _new(client, admin_headers, [_loose(product)], ship_to={"name": "คลังสาขา 2"})
    ship_to = detail(client, admin_headers, order_id)["ship_to"]
    assert (ship_to["name"], ship_to["matches_customer"]) == ("คลังสาขา 2", False)


# ---------------------------------------------------------------- what is left to sell


def _available(client, headers, *ids) -> dict[int, str]:
    rows = _data(client.get(f"{ORDERS}/availability", headers=headers, params={"product_ids": ",".join(map(str, ids))}))
    return {row["product_id"]: row["available"] for row in rows}


def test_available_is_what_confirming_can_take(client, admin_headers, warehouse_headers, db_session):
    plain = _create_product(client, admin_headers, initial_stock="10.000")
    lots, none = _create_product(client, admin_headers), _create_product(client, admin_headers)
    _create_batch(client, admin_headers, lots["id"], quantity=4, expiry_days=30)
    expired = _create_batch(client, admin_headers, lots["id"], quantity=6, expiry_days=60)
    db_session.execute(text("UPDATE product_batches SET expiry_date = '2020-01-01' WHERE id = :i"), {"i": expired["id"]})
    db_session.commit()
    advance(client, admin_headers, _new(client, admin_headers, [_loose(plain, "2.500")]), "CONFIRMED")

    assert _available(client, warehouse_headers, plain["id"], lots["id"], none["id"]) == {
        plain["id"]: 7.5, lots["id"]: 4, none["id"]: 0}
    for ids in ("", "a", "1,", "1;2"):
        assert client.get(f"{ORDERS}/availability", headers=admin_headers,
                          params={"product_ids": ids}).status_code == 422, ids


@pytest.mark.parametrize("step", ["confirm", "ship-in-one-step"])
def test_a_short_order_names_every_product_that_is_short(client, admin_headers, step):
    water = _water(client, admin_headers, stock="25.000")
    enough = _create_product(client, admin_headers, initial_stock="1.000")
    none = _create_product(client, admin_headers)
    order_id = _new(client, admin_headers, [
        _line(water, 2), _loose(water), _loose(enough, "1.000"), _loose(none, "0.500")])
    response = action(client, admin_headers, order_id, step)
    # 2 cartons and 3 bottles are 27 bottles of the one stock
    _refused(response, f"Not enough stock: {water['sku']} {water['product_name']} (needs 27, has 25 {water['unit_name']}); "
                       f"{none['sku']} {none['product_name']} (needs 0.5, has 0)", 409)
    assert detail(client, admin_headers, order_id)["status"] == "DRAFT"
    assert _available(client, admin_headers, water["id"], enough["id"]) == {water["id"]: 25, enough["id"]: 1}


# ---------------------------------------------------------------- PO number, promised date, notes, courier


def test_details_and_tracking(client, admin_headers, warehouse_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock="5.000")
    order_id = _new(client, admin_headers, [_loose(product)])
    url = f"{ORDERS}/{order_id}"
    courier = {"carrier": "Flash", "tracking_number": " TH0123 "}

    _refused(client.put(f"{url}/delivery", headers=warehouse_headers, json=courier), "requires CONFIRMED", 409)
    assert client.put(f"{url}/details", headers=warehouse_headers, json=DETAILS).status_code == 403
    advance(client, admin_headers, order_id, "READY_TO_SHIP")
    changed = _data(client.put(f"{url}/details", headers=admin_headers, json=DETAILS))
    assert (changed["customer_reference"], changed["notes"]) == ("PO-7788", DETAILS["notes"])
    assert _data(client.put(f"{url}/delivery", headers=warehouse_headers, json=courier))["tracking_number"] == "TH0123"
    # saved again with nothing new: no line in the history
    _data(client.put(f"{url}/delivery", headers=warehouse_headers, json=courier))
    assert _history(db_session, order_id)[-2:] == [
        ("UPDATE_ORDER_DETAILS", "Customer PO: none -> PO-7788; Promised date: none -> 2026-12-25; Notes"),
        ("UPDATE_DELIVERY", "Carrier: none -> Flash; Tracking: none -> TH0123")]

    _create(client, admin_headers, events=("sales_order.shipped",))
    assert action(client, admin_headers, order_id, "ship").status_code == 200
    # the number often comes from the courier after the parcel has left
    _data(client.put(f"{url}/delivery", headers=warehouse_headers, json={"carrier": "Flash", "tracking_number": "TH9"}))
    row = _data(client.get(f"{ORDERS}/", headers=admin_headers, params={"search": "TH9"}))["items"]
    assert [(r["id"], r["tracking_number"], r["promised_date"]) for r in row] == [(order_id, "TH9", "2026-12-25")]
    assert _data(client.get(f"{ORDERS}/", headers=admin_headers, params={"search": "PO-7788"}))["pagination"]["total_items"] >= 1
    sent = _messages(event_type="sales_order.shipped")[0].payload["data"]
    assert (sent["carrier"], sent["tracking_number"]) == ("Flash", "TH0123")


def test_bad_details_are_refused(client, admin_headers):
    product = _create_product(client, admin_headers)
    order_id = _new(client, admin_headers, [_loose(product)])
    for path, body in (("details", {"customer_reference": "x" * 101}), ("details", {"promised_date": "25/12/2026"}),
                       ("details", {"notes": "x" * 1001}), ("delivery", {"tracking_number": "x" * 101}),
                       ("delivery", {"status": "SHIPPED"})):
        assert client.put(f"{ORDERS}/{order_id}/{path}", headers=admin_headers, json=body).status_code == 422, body
    assert action(client, admin_headers, order_id, "cancel").status_code == 200
    for path in ("details", "delivery"):
        assert client.put(f"{ORDERS}/{order_id}/{path}", headers=admin_headers, json={}).status_code == 409


def test_the_papers_carry_the_po_number_and_never_the_notes(client, admin_headers, db_session, make_order, monkeypatch):  # noqa: F811
    order = make_order()
    order.customer_reference, order.promised_date, order.notes = "PO-55", date(2026, 12, 25), "ห้ามพิมพ์"
    order.carrier, order.tracking_number = "Kerry", "KX1"
    db_session.commit()
    paper = detail(client, admin_headers, order.id)
    slip = _texts(shipping_papers._slip_story({**paper, "created_at": None, "promised_date": date(2026, 12, 25)}, [], {}, None))
    assert {"PO ลูกค้า / Customer PO PO-55", "ขนส่ง / Carrier Kerry KX1"} <= set(slip)
    assert any(t.startswith("นัดส่ง / Promised") for t in slip) and not any("ห้ามพิมพ์" in t for t in slip)

    invoice = _draft(client, admin_headers, order)
    assert invoice["customer_reference"] == "PO-55"
    db_session.get(SalesOrder, order.id).customer_reference = "PO-56"
    db_session.commit()
    issued = _issued(client, admin_headers, order)
    assert issued["customer_reference"] == "PO-56"
    # an issued invoice keeps what it said
    _data(client.put(f"{ORDERS}/{order.id}/details", headers=admin_headers, json={"customer_reference": "PO-57"}))
    heads = []
    build = invoice_pdf._build
    monkeypatch.setattr(invoice_pdf, "_build", lambda title, head, *a, **k: heads.append(head) or build(title, head, *a, **k))
    assert client.get(f"{API}/invoices/{issued['id']}/pdf", headers=admin_headers).status_code == 200
    assert "PO ลูกค้า / Customer PO PO-56" in heads[0]


def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "x01a00000001")
    before = _objects(migration_engine)
    _move(migration_engine, "y01a00000001")
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO sales_orders (so_number, status, notes) VALUES ('SO-1', 'DRAFT', 'x')"))
    with pytest.raises(RuntimeError, match="sales_orders.notes is in use"):
        _move(migration_engine, "x01a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE sales_orders SET notes = NULL"))
    _move(migration_engine, "x01a00000001", command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, "y01a00000001")
