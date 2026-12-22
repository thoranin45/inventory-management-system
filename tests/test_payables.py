"""F4b: supplier bills (BL), payment vouchers (PV) and AP aging."""
from datetime import timedelta
from decimal import Decimal
from io import BytesIO
from uuid import uuid4

import pytest
from openpyxl import load_workbook

from tests import test_costing as costing
from tests import test_purchase_order as purchase

BILLS = "/api/v1/supplier-bills"
PV = "/api/v1/payment-vouchers"


def _seq(number: str, prefix: str):
    kind, year, n = number.split("-")
    assert kind == prefix and len(n) == 4
    return int(year), int(n)


def _supplier(client, headers, **extra) -> dict:
    response = client.post("/api/v1/suppliers", headers=headers, json={
        "supplier_name": f"ผู้ขาย {uuid4().hex[:8]}", "address": "9 ถนนพระราม 4", **extra})
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _po(client, headers, supplier: dict, lines: list[tuple[dict, str, str]], receive: list[str]) -> dict:
    """A confirmed PO with the given (product, quantity, price) lines, received by the given quantities."""
    po = client.post("/api/v1/purchase-orders", headers=costing._key(headers), json={
        "supplier_id": supplier["id"],
        "items": [{"product_id": p["id"], "quantity": q, "unit_price": price} for p, q, price in lines]})
    assert po.status_code == 201, po.text
    po_id = po.json()["data"]["id"]
    purchase._confirm_purchase_order(client, headers, po_id)
    received = client.post(f"/api/v1/purchase-orders/{po_id}/receive", headers=costing._key(headers), json={
        "items": [{"product_id": p["id"], "quantity": r} for (p, _, _), r in zip(lines, receive) if r != "0"]})
    assert received.status_code == 200, received.text
    return {"id": po_id, "products": [p for p, _, _ in lines]}


def _po_lines(client, headers, po_id) -> list[dict]:
    response = client.get(f"{BILLS}/po-lines", headers=headers, params={"purchase_order_id": po_id})
    assert response.status_code == 200, response.text
    return response.json()["data"]["lines"]


def _bill(client, headers, supplier, items, issue=True, **extra) -> dict:
    response = client.post(BILLS, headers=headers, json={"supplier_id": supplier["id"], "items": items, **extra})
    assert response.status_code == 201, response.text
    bill = response.json()["data"]
    if issue:
        response = client.post(f"{BILLS}/{bill['id']}/issue", headers=headers)
        assert response.status_code == 200, response.text
        bill = response.json()["data"]
    return bill


def _pay(client, headers, supplier, allocations, **extra):
    return client.post(PV, headers=headers, json={"supplier_id": supplier["id"], "method": "TRANSFER",
                                                  "allocations": allocations, **extra})


@pytest.fixture
def supplier(client, admin_headers):
    return _supplier(client, admin_headers, tax_id="0105536092641", branch_code="00000", credit_term_days=15)


# ---------------------------------------------------------------- suppliers


def test_supplier_tax_fields_are_optional_and_validated(client, admin_headers, supplier):
    assert (supplier["tax_id"], supplier["branch_code"], supplier["credit_term_days"]) == (
        "0105536092641", "00000", 15)
    bad = client.post("/api/v1/suppliers", headers=admin_headers,
                      json={"supplier_name": f"x {uuid4().hex[:6]}", "tax_id": "1234567890123"})
    assert bad.status_code == 422
    plain = _supplier(client, admin_headers)
    assert plain["tax_id"] is None and plain["credit_term_days"] is None


# ---------------------------------------------------------------- bills


def test_bill_from_po_takes_only_received_and_unbilled_quantity(client, admin_headers, supplier, business_date):
    a = costing._product(client, admin_headers, batch=False)
    b = costing._product(client, admin_headers, batch=False)
    po = _po(client, admin_headers, supplier, [(a, "10", "12.50"), (b, "4", "100.00")], ["6", "4"])
    lines = _po_lines(client, admin_headers, po["id"])
    assert [(l["received_quantity"], l["billable_quantity"], l["unit_price"]) for l in lines] == [
        ("6.000", "6.000", "12.50"), ("4.000", "4.000", "100.00")]

    too_much = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "purchase_order_id": po["id"],
        "items": [{"purchase_order_item_id": lines[0]["purchase_order_item_id"], "quantity": "7", "unit_price": "12.50"}]})
    assert too_much.status_code == 422 and "received and not yet billed" in too_much.text

    bill = _bill(client, admin_headers, supplier, purchase_order_id=po["id"], supplier_invoice_no="IV-001",
                 supplier_invoice_date=business_date.get().isoformat(), vat_amount="7.00", discount_amount="2.00",
                 items=[{"purchase_order_item_id": lines[0]["purchase_order_item_id"], "quantity": "4",
                         "unit_price": "12.50"},
                        {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "30.00"}])
    _seq(bill["bill_number"], "BL")
    assert (bill["subtotal"], bill["grand_total"], bill["balance"], bill["payment_status"]) == (
        "80.00", "85.00", "85.00", "UNPAID")
    row = client.get(BILLS, headers=admin_headers, params={"supplier_id": supplier["id"]}).json()["data"]["items"][0]
    assert (row["id"], row["vat_amount"], row["grand_total"]) == (bill["id"], "7.00", "85.00")
    assert bill["credit_days"] == 15
    assert bill["due_date"] == (business_date.get() + timedelta(days=15)).isoformat()
    assert bill["items"][0]["description"] == a["product_name"]
    assert bill["po_number"] and bill["supplier_snapshot"]["tax_id"] == "0105536092641"

    pos = client.get(f"{BILLS}/billable-pos", headers=admin_headers, params={"supplier_id": supplier["id"]})
    assert pos.json()["data"]["items"] == [{**pos.json()["data"]["items"][0], "id": po["id"], "billable_amount": "425.00"}]
    after = _po_lines(client, admin_headers, po["id"])
    assert (after[0]["billed_quantity"], after[0]["billable_quantity"]) == ("4.000", "2.000")

    duplicate = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "supplier_invoice_no": "IV-001",
        "items": [{"description": "อื่นๆ", "quantity": "1", "unit_price": "1"}]})
    assert duplicate.status_code == 409 and "already recorded" in duplicate.text

    other = _supplier(client, admin_headers)
    wrong = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": other["id"], "purchase_order_id": po["id"],
        "items": [{"purchase_order_item_id": lines[1]["purchase_order_item_id"], "quantity": "1", "unit_price": "1"}]})
    assert wrong.status_code == 422 and "another supplier" in wrong.text


def test_two_drafts_cannot_bill_the_same_received_quantity(client, admin_headers, supplier):
    a = costing._product(client, admin_headers, batch=False)
    po = _po(client, admin_headers, supplier, [(a, "5", "10.00")], ["5"])
    line = _po_lines(client, admin_headers, po["id"])[0]["purchase_order_item_id"]
    item = [{"purchase_order_item_id": line, "quantity": "3", "unit_price": "10.00"}]
    first = _bill(client, admin_headers, supplier, item, issue=False, purchase_order_id=po["id"])
    second = client.post(BILLS, headers=admin_headers,
                         json={"supplier_id": supplier["id"], "purchase_order_id": po["id"], "items": item})
    assert second.status_code == 422
    # Editing the first draft may keep its own quantity.
    edited = client.put(f"{BILLS}/{first['id']}", headers=admin_headers, json={
        "supplier_id": supplier["id"], "purchase_order_id": po["id"],
        "items": [{"purchase_order_item_id": line, "quantity": "5", "unit_price": "10.00"}]})
    assert edited.status_code == 200, edited.text
    assert client.delete(f"{BILLS}/{first['id']}", headers=admin_headers).status_code == 200
    assert _po_lines(client, admin_headers, po["id"])[0]["billable_quantity"] == "5.000"


def test_unreceived_po_and_bad_lines_are_refused(client, admin_headers, supplier):
    a = costing._product(client, admin_headers, batch=False)
    po = client.post("/api/v1/purchase-orders", headers=costing._key(admin_headers), json={
        "supplier_id": supplier["id"], "items": [{"product_id": a["id"], "quantity": "1", "unit_price": "1"}]})
    po_id = po.json()["data"]["id"]
    response = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "purchase_order_id": po_id,
        "items": [{"description": "x", "quantity": "1", "unit_price": "1"}]})
    assert response.status_code == 422 and "only received goods" in response.text
    no_desc = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "items": [{"quantity": "1", "unit_price": "1"}]})
    assert no_desc.status_code == 422
    orphan = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "items": [{"purchase_order_item_id": 1, "quantity": "1", "unit_price": "1"}]})
    assert orphan.status_code == 422
    discount = client.post(BILLS, headers=admin_headers, json={
        "supplier_id": supplier["id"], "discount_amount": "5.00",
        "items": [{"description": "x", "quantity": "1", "unit_price": "1"}]})
    assert discount.status_code == 422


# ---------------------------------------------------------------- vouchers


def test_partial_and_full_payment_with_wht_void_and_idempotency(client, admin_headers, supplier):
    bill = _bill(client, admin_headers, supplier, [{"description": "ค่าบริการขนส่ง", "quantity": "1",
                                                     "unit_price": "1000.00"}])
    other = _bill(client, admin_headers, supplier, [{"description": "ค่าซ่อม", "quantity": "2", "unit_price": "50"}])

    over = _pay(client, admin_headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "1000.01"}])
    assert over.status_code == 422 and "more than the balance" in over.text

    key = uuid4().hex
    first = _pay(client, admin_headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "400.00"}],
                 client_request_id=key)
    assert first.status_code == 201, first.text
    voucher = first.json()["data"]
    _seq(voucher["voucher_number"], "PV")
    again = _pay(client, admin_headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "400.00"}],
                 client_request_id=key)
    assert again.json()["data"]["id"] == voucher["id"] and again.json()["data"]["voucher_created"] is False

    detail = client.get(f"{BILLS}/{bill['id']}", headers=admin_headers).json()["data"]
    assert (detail["paid_total"], detail["balance"], detail["payment_status"]) == ("400.00", "600.00", "PARTIAL")

    rest = _pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "582.00", "wht_amount": "18.00", "wht_certificate_no": "W-9"},
        {"supplier_bill_id": other["id"], "amount": "100.00"}])
    assert rest.status_code == 201, rest.text
    second = rest.json()["data"]
    assert (second["amount_total"], second["wht_total"], second["settled_total"]) == ("682.00", "18.00", "700.00")
    paid = client.get(f"{BILLS}/{bill['id']}", headers=admin_headers).json()["data"]
    assert (paid["balance"], paid["payment_status"], paid["is_overdue"]) == ("0.00", "PAID", False)
    assert [p["voucher_number"] for p in paid["payments"]] == [voucher["voucher_number"], second["voucher_number"]]

    blocked = client.post(f"{BILLS}/{bill['id']}/void", headers=admin_headers, json={"reason": "ผิด"})
    assert blocked.status_code == 409 and "Void the voucher first" in blocked.text

    pdf = client.get(f"{PV}/{second['id']}/pdf", headers=admin_headers)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")

    voided = client.post(f"{PV}/{second['id']}/void", headers=admin_headers, json={"reason": "จ่ายผิดบัญชี"})
    assert voided.status_code == 200 and voided.json()["data"]["status"] == "VOID"
    back = client.get(f"{BILLS}/{bill['id']}", headers=admin_headers).json()["data"]
    assert (back["balance"], back["payment_status"]) == ("600.00", "PARTIAL")

    listed = client.get(PV, headers=admin_headers, params={"bill_id": bill["id"]}).json()["data"]["items"]
    assert {v["id"] for v in listed} == {voucher["id"], second["id"]}
    open_bills = client.get(BILLS, headers=admin_headers,
                            params={"supplier_id": supplier["id"], "payment": "open"}).json()["data"]["items"]
    assert {b["id"] for b in open_bills} == {bill["id"], other["id"]}


def test_voucher_refuses_other_suppliers_and_drafts(client, admin_headers, supplier):
    draft = _bill(client, admin_headers, supplier, [{"description": "x", "quantity": "1", "unit_price": "5"}],
                  issue=False)
    response = _pay(client, admin_headers, supplier, [{"supplier_bill_id": draft["id"], "amount": "5"}])
    assert response.status_code == 422 and "only issued bills" in response.text
    other = _supplier(client, admin_headers)
    issued = _bill(client, admin_headers, other, [{"description": "x", "quantity": "1", "unit_price": "5"}])
    response = _pay(client, admin_headers, supplier, [{"supplier_bill_id": issued["id"], "amount": "5"}])
    assert response.status_code == 422 and "another supplier" in response.text


# ---------------------------------------------------------------- aging and access


def test_ap_aging_buckets_and_export(client, admin_headers, supplier, business_date):
    today = business_date.get()
    bill = _bill(client, admin_headers, supplier, [{"description": "x", "quantity": "1", "unit_price": "300"}])
    _pay(client, admin_headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "100"}])
    due = bill["due_date"]
    business_date(today + timedelta(days=15 + 40))
    report = client.get(f"{BILLS}/ap-aging", headers=admin_headers).json()["data"]
    row = next(r for r in report["rows"] if r["supplier_id"] == supplier["id"])
    assert (row["days_31_60"], row["total"], row["bill_count"], row["oldest_due_date"]) == (
        "200.00", "200.00", 1, due)
    overdue = client.get(BILLS, headers=admin_headers,
                         params={"status": "OVERDUE", "supplier_id": supplier["id"]}).json()["data"]["items"]
    assert [b["id"] for b in overdue] == [bill["id"]] and overdue[0]["is_overdue"] is True

    export = client.get(f"{BILLS}/ap-aging/export", headers=admin_headers, params={"lang": "th"})
    assert export.status_code == 200
    sheet = load_workbook(BytesIO(export.content)).active
    assert sheet["A2"].value == "ผู้จำหน่าย"


def test_payables_are_admin_only(client, warehouse_headers):
    for path in (BILLS, PV, f"{BILLS}/ap-aging", f"{BILLS}/po-lines?purchase_order_id=1"):
        assert client.get(path, headers=warehouse_headers).status_code == 403
    assert client.post(PV, headers=warehouse_headers, json={}).status_code == 403


def test_bill_amounts_are_exact(client, admin_headers, supplier):
    bill = _bill(client, admin_headers, supplier, [{"description": "x", "quantity": "1.125", "unit_price": "10.01"}],
                 issue=False)
    assert Decimal(bill["grand_total"]) == Decimal("11.26")  # 11.26125 rounded half up per line


def test_revenue_summary_counts_cash_paid_to_suppliers(client, admin_headers, supplier, business_date):
    url = "/api/v1/invoices/revenue-summary"
    year = business_date.get().year
    before = client.get(url, params={"year": year}, headers=admin_headers).json()["data"]
    bill = _bill(client, admin_headers, supplier, [{"description": "ค่าเช่า", "quantity": "1", "unit_price": "500.00"}])
    paid = _pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "485.00", "wht_amount": "15.00"}])
    assert paid.status_code == 201, paid.text
    after = client.get(url, params={"year": year}, headers=admin_headers).json()["data"]
    # Cash out is what left the bank: the withheld tax is not paid to the supplier.
    assert Decimal(after["cash_out_total"]) - Decimal(before["cash_out_total"]) == Decimal("485.00")
    assert Decimal(after["cash_in_total"]) == Decimal(before["cash_in_total"])
    assert Decimal(after["net_cash"]) == Decimal(after["cash_in_total"]) - Decimal(after["cash_out_total"])

    voided = client.post(f"{PV}/{paid.json()['data']['id']}/void", headers=admin_headers, json={"reason": "ผิด"})
    assert voided.status_code == 200, voided.text
    again = client.get(url, params={"year": year}, headers=admin_headers).json()["data"]
    assert again["cash_out_total"] == before["cash_out_total"]
    other_year = client.get(url, params={"year": 2001}, headers=admin_headers).json()["data"]
    assert (other_year["cash_in_total"], other_year["cash_out_total"], other_year["net_cash"]) == ("0.00", "0.00", "0.00")
