"""The history of an order, the documents made from it, and notes for the team (/api/v1/documents)."""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import AuditLog
from tests import test_invoices as invoices
from tests import test_payables as payables
from tests import test_sales_order as sales
from tests.test_invoices import customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401
from tests.test_sales_order_fulfillment import action, advance, fulfillment  # noqa: F401
from tests.test_stock import _create_product

API = "/api/v1/documents"


def _trail(client, headers, kind, document_id) -> dict:
    response = client.get(f"{API}/{kind}/{document_id}/trail", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _steps(trail) -> list[tuple]:
    """The status changes, oldest first."""
    return [(e["action"], e["from_status"], e["to_status"]) for e in reversed(trail["history"]) if e["to_status"]]


def test_every_step_of_a_sales_order_with_who_did_it(client, admin_headers, warehouse_headers, admin_user,
                                                     warehouse_user, fulfillment):  # noqa: F811
    _, order_id = fulfillment
    advance(client, admin_headers, order_id, "READY_TO_SHIP")
    assert action(client, warehouse_headers, order_id, "ship").status_code == 200

    trail = _trail(client, admin_headers, "SALES_ORDER", order_id)
    assert _steps(trail) == [
        ("CONFIRM_SALES_ORDER", "DRAFT", "CONFIRMED"), ("START_PICKING", "CONFIRMED", "PICKING"),
        ("COMPLETE_PICKING", "PICKING", "PACKING"), ("COMPLETE_PACKING", "PACKING", "READY_TO_SHIP"),
        ("SHIP_SALES_ORDER", "READY_TO_SHIP", "SHIPPED")]
    newest, oldest = trail["history"][0], trail["history"][-1]
    assert (newest["username"], oldest["username"]) == (warehouse_user.username, admin_user.username)
    assert oldest["action"] == "CREATE_SALES_ORDER"
    # the scans of picking and packing are on the audit page, not here
    assert not [e for e in trail["history"] if "SCAN" in e["action"]]
    assert all(e["at"] and e["document"] is None for e in trail["history"])
    assert trail["links"] == []


def test_goods_that_came_back_are_named(client, admin_headers, fulfillment):  # noqa: F811
    product, order_id = fulfillment
    advance(client, admin_headers, order_id, "COMPLETED")
    returned = action(client, admin_headers, order_id, "return",
                      {"items": [{"product_id": product["id"], "quantity": "0.125"}]})
    assert returned.status_code == 200, returned.text

    event = _trail(client, admin_headers, "SALES_ORDER", order_id)["history"][0]
    assert event["action"] == "SALES_RETURN" and event["to_status"] is None
    assert [(g["product_name"], Decimal(g["quantity"])) for g in event["goods"]] == [
        (product["product_name"], Decimal("0.125"))]
    assert event["receipt_number"].startswith("SRR-")


def test_the_invoice_shows_what_is_still_owed_and_only_to_an_admin(client, admin_headers, warehouse_headers,
                                                                   make_order):  # noqa: F811
    order = make_order()
    assert _trail(client, admin_headers, "SALES_ORDER", order.id)["links"] == []
    invoice = invoices._issued(client, admin_headers, order)

    trail = _trail(client, admin_headers, "SALES_ORDER", order.id)
    [link] = trail["links"]
    assert (link["kind"], link["id"], link["number"], link["status"], link["payment_status"]) == (
        "INVOICE", invoice["id"], invoice["invoice_number"], "ISSUED", "UNPAID")
    assert link["amount"] == link["balance"] == invoice["grand_total"] and link["is_overdue"] is False
    assert link["due_date"] == invoice["due_date"]
    # the invoice's own steps are in the same history, under its number, and don't move the order
    issued = next(e for e in trail["history"] if e["action"] == "ISSUE_INVOICE")
    assert issued["document"] == {"kind": "INVOICE", "id": invoice["id"], "number": invoice["invoice_number"]}
    assert issued["to_status"] is None

    paid = client.post("/api/v1/payment-receipts", headers=admin_headers, json={
        "customer_id": order.customer_id, "method": "CASH",
        "allocations": [{"invoice_id": invoice["id"], "amount": invoice["grand_total"], "wht_amount": "0"}]})
    assert paid.status_code == 201, paid.text
    links = _trail(client, admin_headers, "SALES_ORDER", order.id)["links"]
    assert [(link["kind"], link["payment_status"], link["balance"]) for link in links] == [
        ("INVOICE", "PAID", "0.00"), ("PAYMENT_RECEIPT", None, None)]

    seen = _trail(client, warehouse_headers, "SALES_ORDER", order.id)
    assert seen["links"] == [] and not [e for e in seen["history"] if e["document"]]


def test_a_purchase_order_with_its_receipts_bill_and_voucher(client, admin_headers, warehouse_headers,
                                                             supplier):  # noqa: F811
    product = _create_product(client, admin_headers)
    po = payables._po(client, admin_headers, supplier, [(product, "10.000", "20.00")], ["4.000"])
    [line] = payables._po_lines(client, admin_headers, po["id"])
    bill = payables._bill(client, admin_headers, supplier, [
        {"purchase_order_item_id": line["purchase_order_item_id"], "quantity": "4.000", "unit_price": "20.00"}],
        purchase_order_id=po["id"])
    voucher = payables._pay(client, admin_headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "30.00"}])
    assert voucher.status_code == 201, voucher.text

    trail = _trail(client, admin_headers, "PURCHASE_ORDER", po["id"])
    assert _steps(trail) == [("CONFIRM_PURCHASE_ORDER", "DRAFT", "CONFIRMED"),
                             ("RECEIVE_PURCHASE_ORDER", "CONFIRMED", "PARTIALLY_RECEIVED")]
    received = next(e for e in trail["history"] if e["action"] == "RECEIVE_PURCHASE_ORDER")
    assert [(g["product_name"], g["quantity"]) for g in received["goods"]] == [(product["product_name"], "4.000")]
    assert [(link["kind"], link["number"], link["payment_status"]) for link in trail["links"]] == [
        ("SUPPLIER_BILL", bill["bill_number"], "PARTIAL"),
        ("PAYMENT_VOUCHER", voucher.json()["data"]["voucher_number"], None)]
    assert Decimal(trail["links"][0]["balance"]) == Decimal(bill["grand_total"]) - 30

    seen = _trail(client, warehouse_headers, "PURCHASE_ORDER", po["id"])
    assert seen["links"] == [] and _steps(seen) == _steps(trail)


def test_a_cancelled_purchase_order_says_from_where(client, admin_headers, supplier):  # noqa: F811
    product = _create_product(client, admin_headers)
    created = client.post("/api/v1/purchase-orders", headers={**admin_headers, "Idempotency-Key": uuid4().hex}, json={
        "supplier_id": supplier["id"], "items": [{"product_id": product["id"], "quantity": "1", "unit_price": "1"}]})
    po = created.json()["data"]
    for step in ("confirm", "cancel"):
        assert client.post(f"/api/v1/purchase-orders/{po['id']}/{step}", headers=admin_headers).status_code == 200
    assert _steps(_trail(client, admin_headers, "PURCHASE_ORDER", po["id"]))[-1] == (
        "CANCEL_PURCHASE_ORDER", "CONFIRMED", "CANCELLED")
    # its own page names the supplier
    seen = client.get(f"/api/v1/purchase-orders/{po['id']}", headers=admin_headers).json()["data"]
    assert seen["supplier_name"] == supplier["supplier_name"]


def test_a_note_for_the_team_is_kept_as_written(client, admin_headers, warehouse_headers, warehouse_user,
                                                db_session, fulfillment):  # noqa: F811
    _, order_id = fulfillment
    url = f"{API}/SALES_ORDER/{order_id}/notes"
    # looks like a status line, but a note never moves the order
    text = "SO-000001: DRAFT -> SHIPPED. โทรหาลูกค้าก่อนส่ง"
    assert client.post(url, headers=warehouse_headers, json={"text": f"  {text}  "}).status_code == 201

    event = _trail(client, admin_headers, "SALES_ORDER", order_id)["history"][0]
    assert (event["action"], event["detail"], event["username"]) == ("ADD_NOTE", text, warehouse_user.username)
    assert event["to_status"] is None
    row = db_session.query(AuditLog).filter_by(action="ADD_NOTE", record_id=order_id).one()
    assert row.table_name == "sales_orders" and row.description == text


@pytest.mark.parametrize("text", ["", "   ", "x" * 501])
def test_an_empty_or_endless_note_is_refused(client, admin_headers, fulfillment, text):  # noqa: F811
    assert client.post(f"{API}/SALES_ORDER/{fulfillment[1]}/notes", headers=admin_headers,
                       json={"text": text}).status_code == 422


def test_attached_files_are_in_the_history_of_an_admin_only(client, admin_headers, warehouse_headers, db_session,
                                                            fulfillment):  # noqa: F811
    _, order_id = fulfillment
    db_session.add(AuditLog(username="someone", action="ATTACH_FILE", table_name="sales_orders", record_id=order_id,
                            description=f"SO-{order_id:06d}: attached slip.jpg (10 bytes, sha256 abc)"))
    db_session.commit()
    first = _trail(client, admin_headers, "SALES_ORDER", order_id)["history"][0]
    assert (first["action"], first["detail"]) == ("ATTACH_FILE", "attached slip.jpg (10 bytes, sha256 abc)")
    assert "ATTACH_FILE" not in [e["action"] for e in
                                 _trail(client, warehouse_headers, "SALES_ORDER", order_id)["history"]]


def test_unknown_documents_and_visitors(client, admin_headers):
    for kind in ("SALES_ORDER", "PURCHASE_ORDER"):
        assert client.get(f"{API}/{kind}/999999999/trail", headers=admin_headers).status_code == 404
        assert client.post(f"{API}/{kind}/999999999/notes", headers=admin_headers,
                           json={"text": "x"}).status_code == 404
    assert client.get(f"{API}/INVOICE/1/trail", headers=admin_headers).status_code == 422
    assert client.get(f"{API}/SALES_ORDER/1/trail").status_code == 401


def test_a_draft_tells_who_made_it(client, admin_headers, admin_user):
    product = _create_product(client, admin_headers, initial_stock="5.000")
    order = sales._create_sales_order(client, admin_headers, sales._create_customer(client, admin_headers)["id"],
                                      product["id"], quantity="1.000", unit_price=1)
    trail = _trail(client, admin_headers, "SALES_ORDER", order["sales_order_id"])
    assert [(e["action"], e["username"]) for e in trail["history"]] == [("CREATE_SALES_ORDER", admin_user.username)]
