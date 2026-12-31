"""The history of a document, the ones it is linked to, and notes for the team (/api/v1/documents)."""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import AuditLog
from tests import test_gl_document_posting as ledger_posting
from tests import test_gl_manual_and_closing as manual
from tests import test_inventory_transfer as transfers
from tests import test_invoices as invoices
from tests import test_payables as payables
from tests import test_payments as payments
from tests import test_quotations as quotations
from tests import test_sales_order as sales
from tests import test_stock_adjustment_requests as adjustments
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_gl_document_posting import ledger, posting  # noqa: F401
from tests.test_gl_manual_and_closing import books  # noqa: F401
from tests.test_inventory_transfer import transfer_storage  # noqa: F401
from tests.test_invoices import customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401
from tests.test_quotations import products  # noqa: F401
from tests.test_sales_order_fulfillment import action, advance, fulfillment  # noqa: F401
from tests.test_stock import _create_product

API = "/api/v1/documents"
FINANCE = ("QUOTATION", "INVOICE", "ADJUSTMENT_NOTE", "BILLING_NOTE", "PAYMENT_RECEIPT", "SUPPLIER_BILL", "PAYMENT_VOUCHER",
           "JOURNAL_ENTRY")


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


def test_a_supplier_bill_leads_to_its_order_and_to_what_paid_it(client, admin_headers, supplier):  # noqa: F811
    product = _create_product(client, admin_headers)
    po = payables._po(client, admin_headers, supplier, [(product, "10.000", "20.00")], ["4.000"])
    [line] = payables._po_lines(client, admin_headers, po["id"])
    bill = payables._bill(client, admin_headers, supplier, [
        {"purchase_order_item_id": line["purchase_order_item_id"], "quantity": "4.000", "unit_price": "20.00"}],
        purchase_order_id=po["id"])
    voucher = payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "30.00"}]).json()["data"]

    trail = _trail(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    assert [(link["kind"], link["number"], link["status"], link["amount"]) for link in trail["links"]] == [
        ("PURCHASE_ORDER", bill["po_number"], "PARTIALLY_RECEIVED", "200.00"),
        ("PAYMENT_VOUCHER", voucher["voucher_number"], "ISSUED", "30.00")]
    assert _steps(trail) == [("ISSUE_SUPPLIER_BILL", "DRAFT", "ISSUED")]
    # the payment is in the bill's history; receiving the goods is in the order's
    assert [(e["action"], e["document"] and e["document"]["kind"]) for e in trail["history"]] == [
        ("CREATE_PAYMENT_VOUCHER", "PAYMENT_VOUCHER"), ("ISSUE_SUPPLIER_BILL", None), ("CREATE_SUPPLIER_BILL", None)]


def test_a_payment_voucher_was_never_a_draft(client, admin_headers, supplier):  # noqa: F811
    first, second = (payables._bill(client, admin_headers, supplier, [
        {"description": "Rent", "quantity": "1", "unit_price": "100.00"}]) for _ in range(2))
    voucher = payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": first["id"], "amount": "40.00"},
        {"supplier_bill_id": second["id"], "amount": second["grand_total"]}]).json()["data"]
    trail = _trail(client, admin_headers, "PAYMENT_VOUCHER", voucher["id"])
    assert _links(trail) == [("SUPPLIER_BILL", first["bill_number"]), ("SUPPLIER_BILL", second["bill_number"])]
    assert [link["payment_status"] for link in trail["links"]] == ["PARTIAL", "PAID"]
    assert [(e["action"], e["to_status"]) for e in trail["history"]] == [("CREATE_PAYMENT_VOUCHER", None)]

    voided = client.post(f"/api/v1/payment-vouchers/{voucher['id']}/void", headers=admin_headers, json={"reason": "ผิดใบ"})
    assert voided.status_code == 200, voided.text
    trail = _trail(client, admin_headers, "PAYMENT_VOUCHER", voucher["id"])
    assert _steps(trail) == [("VOID_PAYMENT_VOUCHER", "ISSUED", "VOID")]
    assert trail["history"][0]["detail"] == "Reason: ผิดใบ"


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
    for kind in ("SALES_ORDER", "PURCHASE_ORDER", "TRANSFER", "STOCK_ADJUSTMENT", *FINANCE):
        assert client.get(f"{API}/{kind}/999999999/trail", headers=admin_headers).status_code == 404
        assert client.post(f"{API}/{kind}/999999999/notes", headers=admin_headers,
                           json={"text": "x"}).status_code == 404
    assert client.get(f"{API}/COUNTER_SALE/1/trail", headers=admin_headers).status_code == 422
    assert client.get(f"{API}/SALES_ORDER/1/trail").status_code == 401


def test_a_draft_tells_who_made_it(client, admin_headers, admin_user):
    product = _create_product(client, admin_headers, initial_stock="5.000")
    order = sales._create_sales_order(client, admin_headers, sales._create_customer(client, admin_headers)["id"],
                                      product["id"], quantity="1.000", unit_price=1)
    trail = _trail(client, admin_headers, "SALES_ORDER", order["sales_order_id"])
    assert [(e["action"], e["username"]) for e in trail["history"]] == [("CREATE_SALES_ORDER", admin_user.username)]


# ================================================================ the finance documents


def _links(trail) -> list[tuple]:
    return [(link["kind"], link["number"]) for link in trail["links"]]


def test_a_quotation_leads_to_its_order_and_to_the_one_that_replaced_it(client, admin_headers, admin_user, customer,  # noqa: F811
                                                                       products):  # noqa: F811
    first = quotations._issued(client, admin_headers, customer, products)
    draft = quotations._act(client, admin_headers, first["id"], "revise").json()["data"]
    # the first one was voided by it, and each names the other
    trail = _trail(client, admin_headers, "QUOTATION", first["id"])
    assert _steps(trail) == [("ISSUE_QUOTATION", "DRAFT", "ISSUED"), ("VOID_QUOTATION", "ISSUED", "VOID")]
    assert [(link["id"], link["number"], link["status"]) for link in trail["links"]] == [(draft["id"], None, "DRAFT")]

    for step in ("issue", "accept", "convert"):
        moved = quotations._act(client, admin_headers, draft["id"], step)
        assert moved.status_code in (200, 201), moved.text
    second = moved.json()["data"]
    trail = _trail(client, admin_headers, "QUOTATION", second["id"])
    assert _links(trail) == [("QUOTATION", first["quotation_number"]), ("SALES_ORDER", second["sales_order_number"])]
    assert _steps(trail) == [("ISSUE_QUOTATION", "DRAFT", "ISSUED"), ("ACCEPT_QUOTATION", "ISSUED", "ACCEPTED"),
                             ("CONVERT_QUOTATION", "ACCEPTED", "CONVERTED")]
    assert {e["username"] for e in trail["history"]} == {admin_user.username}
    # the steps of the order and of the first quotation are told on their own pages
    assert all(e["document"] is None for e in trail["history"])


def test_an_invoice_with_everything_that_came_out_of_it(client, admin_headers, make_order, customer):  # noqa: F811
    order = make_order()
    invoice = invoices._issued(client, admin_headers, order)
    assert _links(_trail(client, admin_headers, "INVOICE", invoice["id"])) == [("SALES_ORDER", order.so_number)]

    note = client.post(invoices.ADJ, headers=admin_headers,
                       json=invoices._note(invoice, [(invoice["items"][1]["id"], "3", "20.00")])).json()["data"]
    note = invoices._act(client, admin_headers, invoices.ADJ, note["id"], "issue").json()["data"]
    billing = client.post(payments.BN, headers=admin_headers,
                          json={"customer_id": customer.id, "invoice_ids": [invoice["id"]]}).json()["data"]
    billing = client.post(f"{payments.BN}/{billing['id']}/issue", headers=admin_headers).json()["data"]
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "701.26")])

    trail = _trail(client, admin_headers, "INVOICE", invoice["id"])
    assert _links(trail) == [("SALES_ORDER", order.so_number), ("ADJUSTMENT_NOTE", note["adjustment_number"]),
                             ("BILLING_NOTE", billing["billing_number"]), ("PAYMENT_RECEIPT", receipt["receipt_number"])]
    assert _steps(trail) == [("ISSUE_INVOICE", "DRAFT", "ISSUED")]
    told = [(e["action"], e["document"] and e["document"]["number"]) for e in reversed(trail["history"])]
    assert told == [("CREATE_INVOICE", None), ("ISSUE_INVOICE", None),
                    ("CREATE_ADJUSTMENT_NOTE", note["adjustment_number"]),
                    ("ISSUE_ADJUSTMENT_NOTE", note["adjustment_number"]),
                    ("CREATE_BILLING_NOTE", billing["billing_number"]),
                    ("ISSUE_BILLING_NOTE", billing["billing_number"]), ("CREATE_RECEIPT", receipt["receipt_number"])]

    # each of the others leads back, with what the invoice still owes
    trail = _trail(client, admin_headers, "ADJUSTMENT_NOTE", note["id"])
    assert _links(trail) == [("SALES_ORDER", order.so_number), ("INVOICE", invoice["invoice_number"])]
    assert (trail["links"][1]["payment_status"], trail["links"][1]["balance"]) == ("PAID", "0.00")
    assert _steps(trail) == [("ISSUE_ADJUSTMENT_NOTE", "DRAFT", "ISSUED")]
    assert all(e["document"] is None for e in trail["history"])


def test_a_receipt_was_never_a_draft(client, admin_headers, make_order, customer):  # noqa: F811
    first, second = (invoices._issued(client, admin_headers, make_order()) for _ in range(2))
    receipt = payments._paid(client, admin_headers, customer.id, [(first["id"], "61.26"), (second["id"], "761.26")])
    trail = _trail(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"])
    assert _links(trail) == [("INVOICE", first["invoice_number"]), ("INVOICE", second["invoice_number"])]
    assert [link["payment_status"] for link in trail["links"]] == ["PARTIAL", "PAID"]
    assert [(e["action"], e["from_status"], e["to_status"]) for e in trail["history"]] == [("CREATE_RECEIPT", None, None)]

    voided = client.post(f"{payments.RC}/{receipt['id']}/void", headers=admin_headers, json={"reason": "ผิดใบ"})
    assert voided.status_code == 200, voided.text
    assert _steps(_trail(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"])) == [("VOID_RECEIPT", "ISSUED", "VOID")]


def test_a_billing_note_shows_what_was_received_since(client, admin_headers, make_order, customer):  # noqa: F811
    invoice = invoices._issued(client, admin_headers, make_order())
    payments._paid(client, admin_headers, customer.id, [(invoice["id"], "61.26")])  # before the note: not collected by it
    note = client.post(payments.BN, headers=admin_headers,
                       json={"customer_id": customer.id, "invoice_ids": [invoice["id"]]}).json()["data"]
    assert client.post(f"{payments.BN}/{note['id']}/issue", headers=admin_headers).status_code == 200
    assert _trail(client, admin_headers, "BILLING_NOTE", note["id"])["links"] == []

    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "700.00")])
    trail = _trail(client, admin_headers, "BILLING_NOTE", note["id"])
    assert _links(trail) == [("PAYMENT_RECEIPT", receipt["receipt_number"])]
    assert _steps(trail) == [("ISSUE_BILLING_NOTE", "DRAFT", "ISSUED")]
    assert trail["history"][0]["document"]["number"] == receipt["receipt_number"]


def test_finance_documents_are_for_an_admin_only(client, admin_headers, warehouse_headers, make_order):  # noqa: F811
    invoice = invoices._issued(client, admin_headers, make_order())
    for kind in FINANCE:  # the same answer whether it exists or not
        for method, tail, body in (("get", "trail", {}), ("post", "notes", {"json": {"text": "x"}})):
            for document_id in (invoice["id"], 999999999):
                refused = getattr(client, method)(f"{API}/{kind}/{document_id}/{tail}", headers=warehouse_headers, **body)
                assert refused.status_code == 403, (kind, method)

    url = f"{API}/INVOICE/{invoice['id']}/notes"
    assert client.post(url, headers=admin_headers, json={"text": "ลูกค้าขอเลื่อนจ่าย"}).status_code == 201
    note = _trail(client, admin_headers, "INVOICE", invoice["id"])["history"][0]
    assert (note["action"], note["detail"], note["to_status"]) == ("ADD_NOTE", "ลูกค้าขอเลื่อนจ่าย", None)
    # and it is on the order's page as well, under the invoice's number
    on_order = _trail(client, admin_headers, "SALES_ORDER", invoice["sales_order_id"])["history"][0]
    assert (on_order["action"], on_order["document"]["number"]) == ("ADD_NOTE", invoice["invoice_number"])


# ================================================================ stock moved, stock corrected


def test_every_step_of_a_transfer_and_what_arrived_each_time(client, admin_headers, warehouse_headers, warehouse_user,
                                                             transfer_storage):  # noqa: F811
    product = transfers._create_product(client, admin_headers)
    transfers._stock_in(client, admin_headers, product["id"], "20.000")
    transfer = transfers._create_draft_transfer(client, admin_headers, product["id"], transfer_storage)
    transfers._dispatch(client, admin_headers, transfer["id"])
    for quantity in ("2.500", "1.500", "6.000"):
        transfers._receive(client, warehouse_headers, transfer["id"],
                           [{"transfer_item_id": transfer["items"][0]["id"], "quantity": quantity}])

    trail = _trail(client, warehouse_headers, "TRANSFER", transfer["id"])
    assert _steps(trail) == [("DISPATCH_TRANSFER", "DRAFT", "IN_TRANSIT"),
                             ("RECEIVE_TRANSFER", "IN_TRANSIT", "PARTIALLY_RECEIVED"),
                             ("RECEIVE_TRANSFER", "PARTIALLY_RECEIVED", "COMPLETED")]
    received = [e for e in reversed(trail["history"]) if e["action"] == "RECEIVE_TRANSFER"]
    assert [[(g["product_name"], Decimal(g["quantity"])) for g in e["goods"]] for e in received] == [
        [(product["product_name"], Decimal(quantity))] for quantity in ("2.5", "1.5", "6")]
    assert all(e["receipt_number"].startswith("TRR-") for e in received)
    assert {e["username"] for e in received} == {warehouse_user.username}
    assert trail["history"][-1]["action"] == "CREATE_TRANSFER" and trail["links"] == []


def test_a_cancelled_transfer(client, admin_headers, transfer_storage):  # noqa: F811
    product = transfers._create_product(client, admin_headers)
    transfer = transfers._create_draft_transfer(client, admin_headers, product["id"], transfer_storage)
    assert client.post(f"/api/v1/inventory-transfers/{transfer['id']}/cancel", headers=admin_headers).status_code == 200
    assert _steps(_trail(client, admin_headers, "TRANSFER", transfer["id"])) == [("CANCEL_TRANSFER", "DRAFT", "CANCELLED")]


def test_a_request_to_adjust_stock_is_for_who_made_it_and_an_admin(client, admin_headers, warehouse_headers,
                                                                   warehouse_user, db_session):
    product = _create_product(client, admin_headers, initial_stock="10.000")
    request = adjustments._create_request(client, warehouse_headers, product_id=product["id"]).json()["data"]
    db_session.add(AuditLog(username=warehouse_user.username, action="ATTACH_FILE", table_name="stock_adjustment_requests",
                            record_id=request["id"], description="attached count.jpg (10 bytes, sha256 abc)"))
    db_session.commit()
    assert adjustments._approve(client, admin_headers, request["id"]).status_code == 200

    trail = _trail(client, warehouse_headers, "STOCK_ADJUSTMENT", request["id"])
    assert _steps(trail) == [("APPROVE_ADJUSTMENT_REQUEST", "PENDING", "APPROVED")]
    # the photo of the count is theirs to see
    assert [e["action"] for e in reversed(trail["history"])] == [
        "CREATE_ADJUSTMENT_REQUEST", "ATTACH_FILE", "APPROVE_ADJUSTMENT_REQUEST"]
    assert _trail(client, admin_headers, "STOCK_ADJUSTMENT", request["id"]) == trail

    somebody = adjustments._mint_db_user(db_session, "somebody")
    other = {"Authorization": "Bearer " + adjustments.create_access_token({"sub": str(somebody.id)})}
    url = f"{API}/STOCK_ADJUSTMENT/{request['id']}"
    assert client.get(f"{url}/trail", headers=other).status_code == 403
    assert client.post(f"{url}/notes", headers=other, json={"text": "x"}).status_code == 403


def test_a_refused_request_tells_why(client, admin_headers, warehouse_headers):
    product = _create_product(client, admin_headers, initial_stock="10.000")
    refused, cancelled = (adjustments._create_request(client, warehouse_headers, product_id=product["id"]).json()["data"]
                          for _ in range(2))
    assert adjustments._reject(client, admin_headers, refused["id"], "นับใหม่แล้วครบ").status_code == 200
    assert adjustments._cancel(client, warehouse_headers, cancelled["id"]).status_code == 200

    newest = _trail(client, warehouse_headers, "STOCK_ADJUSTMENT", refused["id"])["history"][0]
    assert (newest["from_status"], newest["to_status"], newest["detail"]) == ("PENDING", "REJECTED", "นับใหม่แล้วครบ")
    assert _steps(_trail(client, warehouse_headers, "STOCK_ADJUSTMENT", cancelled["id"])) == [
        ("CANCEL_ADJUSTMENT_REQUEST", "PENDING", "CANCELLED")]


# ================================================================ the journal


def test_an_entry_made_by_hand_and_the_one_that_takes_it_back(client, admin_headers, admin_user, books):  # noqa: F811
    entry = manual._manual(client, admin_headers, books).json()["data"]
    trail = _trail(client, admin_headers, "JOURNAL_ENTRY", entry["id"])
    assert trail["links"] == []
    assert [(e["action"], e["username"]) for e in trail["history"]] == [("POST_JOURNAL_ENTRY", admin_user.username)]

    reversal = client.post(f"{manual.ENTRIES}/{entry['id']}/reverse", headers={**admin_headers, "Idempotency-Key": uuid4().hex},
                           json={"entry_date": "2027-02-01", "reason": "ลงผิดบัญชี"}).json()["data"]
    trail = _trail(client, admin_headers, "JOURNAL_ENTRY", entry["id"])
    assert _links(trail) == [("JOURNAL_ENTRY", reversal["entry_number"])]
    assert trail["history"][0]["document"]["number"] == reversal["entry_number"]  # taking it back is news here
    trail = _trail(client, admin_headers, "JOURNAL_ENTRY", reversal["id"])
    assert _links(trail) == [("JOURNAL_ENTRY", entry["entry_number"])]
    assert [e["action"] for e in trail["history"]] == ["REVERSE_JOURNAL_ENTRY"]


def test_an_entry_leads_to_the_document_it_was_posted_from(client, admin_headers, warehouse_headers, admin_user, posting,
                                                           supplier, customer, make_order):  # noqa: F811
    def entry_of(source_type, source_id):
        return _trail(client, admin_headers, "JOURNAL_ENTRY", ledger_posting._row(source_type, source_id).journal_entry_id)

    product = ledger_posting.costing._product(client, admin_headers, batch=False)
    po = payables._po(client, admin_headers, supplier, [(product, "10", "12.50")], ["6"])
    (receipt_id,) = ledger_posting._receipt_ids(po["id"])
    assert [kind for kind, _ in _links(entry_of("GOODS_RECEIPT", receipt_id))] == ["PURCHASE_ORDER"]
    bill = payables._bill(client, admin_headers, supplier, items=[
        {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "30.00"}])
    assert _links(entry_of("SUPPLIER_BILL", bill["id"])) == [("SUPPLIER_BILL", bill["bill_number"])]
    voucher = payables._pay(client, admin_headers, supplier,
                            [{"supplier_bill_id": bill["id"], "amount": "30.00", "wht_amount": "0"}]).json()["data"]
    assert _links(entry_of("PAYMENT_VOUCHER", voucher["id"])) == [("PAYMENT_VOUCHER", voucher["voucher_number"])]

    sold, order_id = ledger_posting._ship_two_lots(client, admin_headers, customer.id)
    returned = ledger_posting._return(client, admin_headers, order_id, sold["id"], "1")
    for source in (("SHIPMENT", order_id), ("SALES_RETURN", returned)):
        assert [kind for kind, _ in _links(entry_of(*source))] == ["SALES_ORDER"]

    invoice = invoices._issued(client, admin_headers, make_order())
    trail = entry_of("INVOICE", invoice["id"])
    assert _links(trail) == [("INVOICE", invoice["invoice_number"])]
    # nobody typed the entry: whoever issued the invoice posted it, and that is all its history starts with
    oldest = trail["history"][-1]
    assert (oldest["action"], oldest["username"], oldest["document"]) == ("POSTED_FROM_DOCUMENT", admin_user.username, None)
    receipt = payments._paid(client, admin_headers, invoice["customer_id"], [(invoice["id"], "61.26")])
    assert _links(entry_of("PAYMENT_RECEIPT", receipt["id"])) == [("PAYMENT_RECEIPT", receipt["receipt_number"])]
    note = client.post(invoices.ADJ, headers=admin_headers,
                       json=invoices._note(invoice, [(invoice["items"][1]["id"], "1", "100.00")])).json()["data"]
    note = client.post(f"{invoices.ADJ}/{note['id']}/issue", headers=admin_headers).json()["data"]
    assert _links(entry_of("ADJUSTMENT_NOTE", note["id"])) == [("ADJUSTMENT_NOTE", note["adjustment_number"])]

    counted = ledger_posting._costed_product(client, admin_headers, batch=False, cost="4.00")
    transfers._stock_in(client, admin_headers, counted["id"], "10")
    request = adjustments._create_request(client, warehouse_headers, product_id=counted["id"], requested="7.000").json()["data"]
    assert adjustments._approve(client, admin_headers, request["id"]).status_code == 200
    assert _links(entry_of("STOCK_ADJUSTMENT", request["id"])) == [("STOCK_ADJUSTMENT", request["reference_number"])]
