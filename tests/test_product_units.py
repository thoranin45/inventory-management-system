"""Several units for one product: stock in bottles, prices and documents in packs and cartons."""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import AuditLog, Product, StockBalance
from app.services import quotation_pdf, shipping_papers
from tests import test_costing as costing
from tests import test_payables as payables
from tests import test_purchase_order as purchase
from tests import test_sales_order as sales
from tests.test_general_ledger import empty_ledger  # noqa: F401 - runs by itself: the ledger starts empty
from tests.test_gl_document_posting import _posted, _receipt_ids, ledger, posting  # noqa: F401
from tests.test_sales_order_fulfillment import action, advance, detail
from tests.test_stock import _create_product
from tests.test_units_brands import _add, _name, _preview, _product, _xlsx

API = "/api/v1"


@pytest.fixture
def water(client, admin_headers):
    """Bottles at 10 baht, packs of 6 at 55, cartons of 12 at 100 with their own bar code."""
    return _water(client, admin_headers)


def _water(client, headers, stock: str | None = None, **fields) -> dict:
    bottle, pack, carton = (_add(client, headers, "units", _name(word))["id"] for word in ("ขวด", "แพ็ก", "ลัง"))
    if stock:
        product = _create_product(client, headers, initial_stock=stock)
        assert client.put(f"{API}/products/{product['id']}", headers=headers,
                          json={"base_unit_id": bottle}).status_code == 200
    else:
        product = _product(client, headers, base_unit_id=bottle, barcode=f"B{uuid4().hex[:10]}", **fields)
    response = _set(client, headers, product["id"], [_unit(pack, "6", "55.00"),
                                                     _unit(carton, "12", "100.00", f"C{uuid4().hex[:10]}")])
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _unit(unit_id, factor, sale_price=None, barcode=None) -> dict:
    return {"unit_id": unit_id, "factor": factor, "sale_price": sale_price, "barcode": barcode}


def _set(client, headers, product_id, units):
    return client.put(f"{API}/products/{product_id}/units", headers=headers, json={"units": units})


def _carton(product) -> dict:
    return next(u for u in product["units"] if u["factor"] in ("12.000", "12"))


def _line(product, cartons: int, price="100.00") -> dict:
    """What the screen sends for "2 cartons": 24 bottles, and the unit they were counted in."""
    return {"product_id": product["id"], "quantity": f"{cartons * 12}.000", "unit_price": price,
            "unit_id": _carton(product)["unit_id"], "unit_factor": "12.000"}


def _refused(response, text: str, code: int = 409):
    assert response.status_code == code, response.text
    assert text in response.json()["message"]


def _data(response, code: int = 200):
    assert response.status_code == code, response.text
    return response.json()["data"]


def _customer(client, headers) -> int:
    return sales._create_customer(client, headers)["id"]


# --- the units of a product ---------------------------------------------------------------

def test_the_units_come_with_the_product(client, admin_headers, warehouse_headers, water):
    assert [(u["factor"], u["sale_price"]) for u in water["units"]] == [("6.000", "55.00"), ("12.000", "100.00")]
    listed = client.get(f"{API}/products", params={"search": water["sku"]}, headers=warehouse_headers)
    assert _data(listed)["items"][0]["units"] == water["units"]
    # a carton's bar code finds the product
    by_code = client.get(f"{API}/products", params={"search": _carton(water)["barcode"]}, headers=warehouse_headers)
    assert [p["id"] for p in _data(by_code)["items"]] == [water["id"]]
    assert _set(client, warehouse_headers, water["id"], []).status_code == 403
    assert _set(client, admin_headers, 999999, []).status_code == 404


def test_the_list_is_replaced_and_written_to_the_history_once(client, admin_headers, db_session, water):
    pack, carton = water["units"]
    # the bar code moves from the carton to the pack, and the carton now holds 24
    units = [_unit(pack["unit_id"], "6", "55.00", carton["barcode"]), _unit(carton["unit_id"], "24")]
    changed = _data(_set(client, admin_headers, water["id"], units))
    assert [(u["factor"], u["sale_price"], u["barcode"]) for u in changed["units"]] == [
        ("6.000", "55.00", carton["barcode"]), ("24.000", None, None)]
    _data(_set(client, admin_headers, water["id"], units))  # saved again without a change
    assert _data(_set(client, admin_headers, water["id"], []))["units"] == []

    texts = [text for (text,) in db_session.query(AuditLog.description).filter_by(
        action="UPDATE_PRODUCT_UNITS", record_id=water["id"]).order_by(AuditLog.id)]
    base = water["unit_name"]
    before = f"1 {pack['unit_name']} = 6 {base} at 55.00, 1 {carton['unit_name']} = 12 {base} at 100.00 [{carton['barcode']}]"
    after = f"1 {pack['unit_name']} = 6 {base} at 55.00 [{carton['barcode']}], 1 {carton['unit_name']} = 24 {base}"
    assert texts == [f"Units of {water['sku']}: none -> {before}", f"Units of {water['sku']}: {before} -> {after}",
                     f"Units of {water['sku']}: {after} -> none"]


def test_a_unit_that_makes_no_sense_is_refused(client, admin_headers, water):
    pack, carton = (u["unit_id"] for u in water["units"])
    for units in ([_unit(pack, "1")], [_unit(pack, "0")], [_unit(pack, "1.2345")], [_unit(pack, "6", "0")],
                  [_unit(pack, "6"), _unit(pack, "12")], [_unit(pack, "6", None, "X1"), _unit(carton, "12", None, "X1")]):
        assert _set(client, admin_headers, water["id"], units).status_code == 422, units
    _refused(_set(client, admin_headers, water["id"], [_unit(water["base_unit_id"], "6")]), "can't be the unit")
    _refused(_set(client, admin_headers, water["id"], [_unit(999999, "6")]), "Unit not found", 404)
    loose = _product(client, admin_headers)
    _refused(_set(client, admin_headers, loose["id"], [_unit(pack, "6")]), "Choose the unit the stock is counted in first")


def test_a_bar_code_means_one_thing(client, admin_headers, water):
    code = _carton(water)["barcode"]
    other = _water(client, admin_headers)
    pack = other["units"][0]["unit_id"]
    for taken in (code, water["barcode"], other["barcode"]):
        _refused(_set(client, admin_headers, other["id"], [_unit(pack, "6", None, taken)]), "Barcode already exists")
    response = client.post(f"{API}/products", headers=admin_headers, json={
        "sku": f"UB-{uuid4().hex[:10]}", "product_name": "x", "price": "1.00", "barcode": code})
    _refused(response, "arcode already exists")
    _refused(client.put(f"{API}/products/{other['id']}", headers=admin_headers, json={"barcode": code}),
             "arcode already exists")
    file = _xlsx(["sku", "product_name", "price", "barcode"], [[f"UB-{uuid4().hex[:8]}", "x", 1, code]])
    checked = _preview(client, admin_headers, "products", file).json()["data"]
    assert checked["error_rows"] == 1


def test_the_base_unit_can_be_renamed_but_not_taken_away(client, admin_headers, water):
    url = f"{API}/products/{water['id']}"
    piece = _add(client, admin_headers, "units", _name("ชิ้น"))
    for unit_id in (None, water["units"][0]["unit_id"]):
        _refused(client.put(url, headers=admin_headers, json={"base_unit_id": unit_id}), "Change those first")
    changed = _data(client.put(url, headers=admin_headers, json={"base_unit_id": piece["id"]}))
    assert (changed["unit_name"], [u["factor"] for u in changed["units"]]) == (piece["name"], ["6.000", "12.000"])


# --- selling -------------------------------------------------------------------------------

def test_two_cartons_from_the_quotation_to_the_credit_note(client, admin_headers, db_session, monkeypatch):
    water = _water(client, admin_headers, stock="30.000")
    loose = _create_product(client, admin_headers, initial_stock="5.000")
    printed: list[list[str]] = []
    texts = quotation_pdf.quantity_texts
    for module in (quotation_pdf, shipping_papers):
        monkeypatch.setattr(module, "quantity_texts", lambda *a: printed.append(texts(*a)) or printed[-1])
    carton, base = _carton(water)["unit_name"], water["unit_name"]

    quotation = _data(client.post(f"{API}/quotations", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "valid_until": "2099-01-01",
        "items": [_line(water, 2), {"product_id": loose["id"], "quantity": "1.500", "unit_price": "10.00"}]}), 201)
    first, second = quotation["items"]
    assert (first["quantity"], first["unit_price"], first["line_total"]) == ("24.000", "100.00", "200.00")
    assert (first["unit_name"], first["unit_factor"], first["base_unit_name"]) == (carton, "12.000", base)
    assert (second["unit_id"], second["unit_factor"], second["line_total"]) == (None, "1.000", "15.00")
    assert quotation["grand_total"] == "215.00"
    # what was read can be sent back
    url = f"{API}/quotations/{quotation['id']}"
    keys = ("product_id", "quantity", "unit_price", "unit_id", "unit_factor")
    body = {"customer_id": quotation["customer_id"], "valid_until": "2099-01-01",
            "items": [{key: line[key] for key in keys} for line in quotation["items"]]}
    assert _data(client.put(url, headers=admin_headers, json=body))["grand_total"] == "215.00"
    for step in ("issue", "accept"):
        _data(client.post(f"{url}/{step}", headers=admin_headers, json={}))

    def paper(path) -> list[list[str]]:
        printed.clear()
        assert client.get(f"{API}/{path}", headers=admin_headers).status_code == 200
        return list(printed)

    two_cartons = [f"2.000 {carton}", f"(24.000 {base})"]
    assert paper(f"quotations/{quotation['id']}/pdf") == [two_cartons, ["1.500"]]

    # the carton now holds 24: a new line with the old count is refused, this order is not touched
    _data(_set(client, admin_headers, water["id"], [_unit(first["unit_id"], "24", "190.00")]))
    _refused(client.post(f"{API}/quotations", headers=admin_headers, json=body), "Choose the unit again")

    order_id = _data(client.post(f"{url}/convert", headers=admin_headers))["sales_order_id"]
    order = detail(client, admin_headers, order_id)
    line = next(i for i in order["items"] if i["product_id"] == water["id"])
    assert (line["quantity"], line["unit_name"], line["unit_factor"]) == (24, carton, 12)
    assert (line["total_price"], order["total_amount"]) == (200.0, 215.0)
    assert action(client, admin_headers, order_id, "ship-in-one-step").status_code == 200
    assert db_session.query(StockBalance).filter_by(product_id=water["id"]).one().on_hand_qty == Decimal("6.000")

    invoice = costing._invoice(client, admin_headers, order_id)
    sold = next(i for i in invoice["items"] if i["product_id"] == water["id"])
    assert (sold["quantity"], sold["unit_price"], sold["line_total"], sold["unit_name"]) == (
        "24.000", "100.00", "200.00", carton)
    assert invoice["grand_total"] == "215.00"
    assert paper(f"invoices/{invoice['id']}/pdf") == [two_cartons, ["1.500"]]
    assert paper(f"sales-orders/{order_id}/packing-slip/pdf") == [two_cartons, ["1.500"]]
    slip = _data(client.get(f"{API}/sales-orders/{order_id}/packing-slip-data", headers=admin_headers))["items"]
    assert [(i["quantity"], i["unit_name"], i["unit_factor"]) for i in slip] == [(24, carton, 12), (1.5, None, 1)]

    # one carton of the two is reduced by 20 baht a carton
    note = _data(client.post(f"{API}/adjustment-notes", headers=admin_headers, json={
        "invoice_id": invoice["id"], "reason": "ลังบุบ",
        "items": [{"invoice_item_id": sold["id"], "quantity": "12.000", "unit_price": "20.00"}]}), 201)
    assert (note["items"][0]["line_total"], note["items"][0]["unit_name"], note["grand_total"]) == ("20.00", carton, "20.00")
    assert paper(f"adjustment-notes/{note['id']}/pdf") == [[f"1.000 {carton}", f"(12.000 {base})"]]


def test_an_order_in_cartons_uses_the_count_of_the_day(client, admin_headers, water):
    customer = _customer(client, admin_headers)

    def order(**changes):
        return client.post(f"{API}/sales-orders", headers=admin_headers, json={
            "customer_id": customer, "items": [{**_line(water, 1), **changes}]})

    assert _data(order(quantity="30.000"))["total_amount"] == 250.0  # two and a half cartons
    assert _data(order(quantity="7.000", unit_price="99.99"))["total_amount"] == 58.33  # rounded once: 58.3275
    for changes in ({"unit_factor": "6.000"}, {"unit_id": 999999}, {"unit_id": water["base_unit_id"]}):
        _refused(order(**changes), "Choose the unit again")
    for changes in ({"unit_factor": None}, {"unit_id": None}):
        assert order(**changes).status_code == 422


def test_one_scan_of_a_carton_counts_twelve(client, admin_headers, db_session):
    water = _water(client, admin_headers, stock="40.000")
    order_id = _data(client.post(f"{API}/sales-orders", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "items": [_line(water, 2)]}))["sales_order_id"]
    advance(client, admin_headers, order_id, "PICKING")

    def scan(barcode, quantity="1", name="scan-pick"):
        return client.post(f"{API}/sales-orders/{order_id}/{name}", headers=admin_headers,
                           json={"barcode": barcode, "quantity": quantity})

    def picked():
        return detail(client, admin_headers, order_id)["items"][0]["fulfillment_allocations"][0]["picked_quantity"]

    code, bottle = _carton(water)["barcode"], water["barcode"]
    _data(scan(code))
    assert picked() == 12
    _data(scan(bottle))
    _refused(scan(code), "EXCEEDS_REMAINING")  # 13 + 12 is more than the 24 ordered
    assert picked() == 13
    _data(scan(bottle, "11"))
    assert action(client, admin_headers, order_id, "complete-picking",
                  sales._fulfillment_payload(client, admin_headers, order_id)).status_code == 200
    _data(scan(code, "2", name="scan-pack"))
    texts = [text for (text,) in db_session.query(AuditLog.description).filter_by(
        action="SCAN_PICK", record_id=order_id).order_by(AuditLog.id)]
    assert "increment 12.000; picked_quantity=12.000" in texts[0]


def test_the_scanner_says_which_unit_it_saw(client, admin_headers, water):
    def resolve(barcode):
        return _data(client.get(f"{API}/scan/resolve", headers=admin_headers,
                                params={"barcode": barcode, "context": "lookup"}))

    carton = resolve(_carton(water)["barcode"])
    assert (carton["unit_id"], carton["product"]["id"]) == (_carton(water)["unit_id"], water["id"])
    assert carton["product"]["units"] == water["units"] and carton["product"]["unit_name"] == water["unit_name"]
    assert resolve(water["barcode"])["unit_id"] is None
    found = _data(client.get(f"{API}/search", headers=admin_headers, params={"q": _carton(water)["barcode"]}))
    assert ("product", water["id"]) in [(row["type"], row["id"]) for row in found["results"]]


# --- buying --------------------------------------------------------------------------------

def test_bought_by_the_carton_and_costed_by_the_bottle(client, admin_headers, db_session, posting):  # noqa: F811
    supplier = payables._supplier(client, admin_headers)
    water = _water(client, admin_headers)
    created = _data(client.post(f"{API}/purchase-orders", headers=costing._key(admin_headers), json={
        "supplier_id": supplier["id"], "items": [_line(water, 5, price="90.00")]}), 201)
    url = f"{API}/purchase-orders/{created['id']}"
    line = created["items"][0]
    assert (line["quantity"], line["total_price"], line["unit_name"]) == ("60.000", "450.00", _carton(water)["unit_name"])
    assert client.get(f"{url}/pdf", headers=admin_headers).status_code == 200
    listed = _data(client.get(f"{API}/purchase-orders", headers=admin_headers, params={"search": created["po_number"]}))
    assert Decimal(str(listed["items"][0]["total_amount"])) == Decimal("450.00")
    purchase._confirm_purchase_order(client, admin_headers, created["id"])
    _data(client.post(f"{url}/receive", headers=costing._key(admin_headers),
                      json={"items": [{"product_id": water["id"], "quantity": "24"}]}))
    assert db_session.query(StockBalance).filter_by(product_id=water["id"]).one().on_hand_qty == Decimal("24.000")
    assert db_session.get(Product, water["id"]).average_cost == Decimal("7.5000")  # 90 baht / 12 bottles
    (receipt_id,) = _receipt_ids(created["id"])
    assert _posted("GOODS_RECEIPT", receipt_id) == {"1120": "180.00", "2102": "-180.00"}

    waiting = _data(client.get(f"{payables.BILLS}/billable-pos", headers=admin_headers,
                               params={"supplier_id": supplier["id"]}))["items"]
    assert [row["billable_amount"] for row in waiting] == ["180.00"]
    ordered = payables._po_lines(client, admin_headers, created["id"])[0]
    assert (ordered["billable_quantity"], ordered["unit_price"], ordered["unit_factor"]) == ("24.000", "90.00", "12.000")
    # billed at 96 a carton, and two loose packs bought without an order
    pack = water["units"][0]
    bill = payables._bill(client, admin_headers, supplier, purchase_order_id=created["id"], items=[
        {"purchase_order_item_id": ordered["purchase_order_item_id"], "quantity": "24", "unit_price": "96.00"},
        {"product_id": water["id"], "quantity": "12", "unit_price": "50.00", "unit_id": pack["unit_id"],
         "unit_factor": pack["factor"]},
        {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "30.00"}])
    assert [(i["line_total"], i["unit_factor"]) for i in bill["items"]] == [
        ("192.00", "12.000"), ("100.00", "6.000"), ("30.00", "1.000")]
    assert bill["grand_total"] == "322.00"
    booked = _posted("SUPPLIER_BILL", bill["id"])
    assert booked["2102"] == "180.00" and sum(map(Decimal, booked.values())) == 0
    assert Decimal("12.00") in map(Decimal, booked.values())  # 6 baht more for each of the two cartons
