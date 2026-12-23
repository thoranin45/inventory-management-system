"""One product sold in two units on one document: 2 cartons at 100 and 3 bottles at 10."""
from decimal import Decimal

from app.models import StockBalance
from tests import test_costing as costing
from tests import test_sales_order as sales
from tests.test_general_ledger import empty_ledger  # noqa: F401 - runs by itself: the ledger starts empty
from tests.test_gl_document_posting import _posted, ledger, posting  # noqa: F401
from tests.test_product_units import API, _carton, _customer, _data, _line, _refused, _set, _unit, _water
from tests.test_sales_order_fulfillment import action, advance, detail


def _mixed(product, cartons=2, bottles="3.000") -> list[dict]:
    return [_line(product, cartons), {"product_id": product["id"], "quantity": bottles, "unit_price": "10.00"}]


def _order(client, headers, items) -> int:
    return _data(client.post(f"{API}/sales-orders", headers=headers, json={
        "customer_id": _customer(client, headers), "items": items}))["sales_order_id"]


def _give_back(client, headers, order_id, product_id, quantity):
    return client.post(f"{API}/sales-orders/{order_id}/return", headers=costing._key(headers),
                       json={"items": [{"product_id": product_id, "quantity": quantity}]})


def _suggested(client, headers, invoice_id) -> list[list[tuple[str, str]]]:
    invoice = _data(client.get(f"{API}/invoices/{invoice_id}", headers=headers))
    return [[(line["returned_quantity"], line["adjusted_quantity"]) for line in receipt["items"]]
            for receipt in invoice["return_receipts"]]


def test_from_the_quotation_to_the_credit_note(client, admin_headers, db_session):
    water = _water(client, admin_headers, stock="30.000")
    quotation = _data(client.post(f"{API}/quotations", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "valid_until": "2099-01-01", "items": _mixed(water)}), 201)
    assert ([line["line_total"] for line in quotation["items"]], quotation["grand_total"]) == (["200.00", "30.00"], "230.00")
    url = f"{API}/quotations/{quotation['id']}"
    assert client.put(url, headers=admin_headers, json={
        "customer_id": quotation["customer_id"], "items": _mixed(water)[::-1]}).status_code == 200
    assert client.put(url, headers=admin_headers, json={
        "customer_id": quotation["customer_id"], "valid_until": "2099-01-01", "items": _mixed(water)}).status_code == 200
    for step in ("issue", "accept"):
        _data(client.post(f"{url}/{step}", headers=admin_headers, json={}))
    assert client.get(f"{url}/pdf", headers=admin_headers).status_code == 200
    order_id = _data(client.post(f"{url}/convert", headers=admin_headers))["sales_order_id"]
    assert action(client, admin_headers, order_id, "ship-in-one-step").status_code == 200
    balance = db_session.query(StockBalance).filter_by(product_id=water["id"]).one()
    assert (balance.on_hand_qty, balance.reserved_qty) == (Decimal("3.000"), Decimal("0.000"))
    slip = _data(client.get(f"{API}/sales-orders/{order_id}/packing-slip-data", headers=admin_headers))["items"]
    assert [(line["quantity"], line["unit_factor"]) for line in slip] == [(24, 12), (3, 1)]

    invoice = costing._invoice(client, admin_headers, order_id)
    cartons, bottles = invoice["items"]
    assert (cartons["line_total"], bottles["line_total"], invoice["grand_total"]) == ("200.00", "30.00", "230.00")
    assert _data(client.post(f"{API}/invoices", headers=admin_headers, json={"sales_order_id": order_id}), 201)["id"] == invoice["id"]

    # 14 bottles come back: one carton, and two of the loose ones
    receipt = _data(_give_back(client, admin_headers, order_id, water["id"], "14.000"))
    assert receipt["returned_items"][0]["remaining_returnable"] == 13
    assert _suggested(client, admin_headers, invoice["id"]) == [[("12.000", "0.000"), ("2.000", "0.000")]]
    receipt_id = _data(client.get(f"{API}/invoices/{invoice['id']}", headers=admin_headers))["return_receipts"][0]["id"]

    def credit(*lines):
        return client.post(f"{API}/adjustment-notes", headers=admin_headers, json={
            "invoice_id": invoice["id"], "reason": "คืนของ", "sales_return_receipt_id": receipt_id,
            "items": [{"invoice_item_id": line["id"], "quantity": quantity, "unit_price": line["unit_price"]}
                      for line, quantity in lines]})

    # both lines together can't be credited for more than came back
    _refused(credit((cartons, "12.000"), (bottles, "3.000")), "only 2.000 returned", 422)
    note = _data(credit((cartons, "12.000"), (bottles, "2.000")), 201)
    assert note["grand_total"] == "120.00"
    _data(client.post(f"{API}/adjustment-notes/{note['id']}/issue", headers=admin_headers))
    assert _suggested(client, admin_headers, invoice["id"]) == [[("12.000", "12.000"), ("2.000", "2.000")]]
    _refused(credit((cartons, "1.000")), "only 0.000 returned", 422)

    # the rest: a carton and one bottle, on a receipt of its own
    _refused(_give_back(client, admin_headers, order_id, water["id"], "14.000"), "Remaining: 13.000")
    _data(_give_back(client, admin_headers, order_id, water["id"], "13.000"))
    assert _suggested(client, admin_headers, invoice["id"])[1] == [("12.000", "0.000"), ("1.000", "0.000")]
    db_session.expire_all()
    assert db_session.query(StockBalance).filter_by(product_id=water["id"]).one().on_hand_qty == Decimal("30.000")


def test_lots_are_picked_returned_and_costed_across_the_two_lines(client, admin_headers, db_session, posting):  # noqa: F811
    water = _water(client, admin_headers, track_batch=True, track_expiry=True)
    costing._receive(client, admin_headers, water, "20", "5.00", lot="A")
    costing._receive(client, admin_headers, water, "20", "6.00", lot="B")
    order_id = _order(client, admin_headers, _mixed(water))
    advance(client, admin_headers, order_id, "PICKING")
    lines = detail(client, admin_headers, order_id)["items"]
    assert [[a["quantity"] for a in line["fulfillment_allocations"]] for line in lines] == [[20, 4], [3]]
    # two lots: the person says which one the scan was
    scan = client.post(f"{API}/sales-orders/{order_id}/scan-pick", headers=admin_headers,
                       json={"barcode": water["barcode"], "quantity": "1"})
    _refused(scan, "ALLOCATION_IDENTIFICATION_REQUIRED")
    for packing, step in ((False, "complete-picking"), (True, "complete-packing")):
        sales._scan_fulfillment_to_full(client, admin_headers, order_id, packing=packing)
        assert action(client, admin_headers, order_id, step,
                      sales._fulfillment_payload(client, admin_headers, order_id)).status_code == 200
    sales._ship_sales_order(client, admin_headers, order_id)
    assert _posted("SHIPMENT", order_id) == {"5101": "142.00", "1120": "-142.00"}  # 20 x 5 and 7 x 6

    invoice = costing._invoice(client, admin_headers, order_id)

    def costs():
        items = _data(client.get(f"{API}/invoices/{invoice['id']}", headers=admin_headers))["items"]
        return [line["cost_total"] for line in items]

    assert costs() == ["124.00", "18.00"]
    _data(_give_back(client, admin_headers, order_id, water["id"], "22.000"))  # all of lot A and 2 of B
    assert costs() == ["12.00", "18.00"]
    assert _suggested(client, admin_headers, invoice["id"]) == [[("19.000", "0.000"), ("3.000", "0.000")]]
    _data(_give_back(client, admin_headers, order_id, water["id"], "3.000"))
    assert costs() == ["0.00", "12.00"]  # one more of the carton line, one of the loose three
    on_hand = [row.on_hand_qty for row in db_session.query(StockBalance).filter_by(product_id=water["id"])
               .order_by(StockBalance.batch_id)]
    assert on_hand == [Decimal("20.000"), Decimal("18.000")]


def test_a_scan_counts_on_the_line_in_its_own_unit_first(client, admin_headers):
    water = _water(client, admin_headers, stock="40.000")
    order_id = _order(client, admin_headers, _mixed(water))
    advance(client, admin_headers, order_id, "PICKING")

    def scan(barcode, quantity="1", name="scan-pick", field="picked_quantity"):
        response = client.post(f"{API}/sales-orders/{order_id}/{name}", headers=admin_headers,
                               json={"barcode": barcode, "quantity": quantity})
        counted = [line["fulfillment_allocations"][0][field]
                   for line in detail(client, admin_headers, order_id)["items"]]
        return counted if response.status_code == 200 else response.json()["message"]

    carton, bottle = _carton(water)["barcode"], water["barcode"]
    assert scan(bottle) == [0, 1]
    assert scan(carton) == [12, 1]
    assert scan(bottle, "2") == [12, 3]
    assert scan(bottle) == [13, 3]  # the loose ones are complete: a bottle of the cartons
    assert scan(carton) == "ALLOCATION_SCAN_EXCEEDS_REMAINING"
    assert scan(bottle, "11") == [24, 3]
    assert scan(bottle) == "ALLOCATION_SCAN_EXCEEDS_REMAINING"
    assert action(client, admin_headers, order_id, "complete-picking",
                  sales._fulfillment_payload(client, admin_headers, order_id)).status_code == 200
    assert scan(carton, "2", "scan-pack", "packed_quantity") == [24, 0]
    assert scan(bottle, "3", "scan-pack", "packed_quantity") == [24, 3]


def test_the_two_lines_share_one_stock_and_one_line_is_one_unit(client, admin_headers, db_session):
    water = _water(client, admin_headers, stock="26.000")
    order_id = _order(client, admin_headers, _mixed(water))  # 27 bottles
    _refused(action(client, admin_headers, order_id, "confirm"), "")
    assert db_session.query(StockBalance).filter_by(product_id=water["id"]).one().reserved_qty == 0

    customer = _customer(client, admin_headers)
    twice = [[_line(water, 1), _line(water, 2)], _mixed(water)[1:] * 2]
    for items in twice:
        for path in ("sales-orders", "quotations"):
            response = client.post(f"{API}/{path}", headers=admin_headers, json={"customer_id": customer, "items": items})
            assert response.status_code == 422 and "two lines in the same unit" in response.text
    # a pack, a carton and a bottle are three lines
    pack = water["units"][0]
    items = [*_mixed(water, 1, "1.000"), {"product_id": water["id"], "quantity": "6.000", "unit_price": "55.00",
                                          "unit_id": pack["unit_id"], "unit_factor": pack["factor"]}]
    assert _data(client.post(f"{API}/sales-orders", headers=admin_headers, json={
        "customer_id": customer, "items": items}))["total_amount"] == 165.0
