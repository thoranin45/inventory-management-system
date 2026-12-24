"""Goods that come back to the counter and the money for them, in one step."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.models import (
    AdjustmentNote,
    AuditLog,
    CounterRefund,
    CounterSale,
    GlPosting,
    Invoice,
    SalesReturnReceipt,
)
from app.services import accounting_pack_service, invoice_service, receipt_slip_pdf
from app.services.gl_opening_suggestion import _receivables
from tests.test_counter_sales import (  # noqa: F401
    API,
    SHIFTS,
    _bill,
    _cashier,
    _invoice,
    _line,
    _on_hand,
    _open_shift,
    _product,
    _sell,
    _unit,
    cashier,
    company,
    no_company,
)
from tests.test_counter_shifts import _close, approve, boss, till  # noqa: F401
from tests.test_general_ledger import empty_ledger  # noqa: F401 - runs by itself: the ledger starts empty
from tests.test_gl_document_posting import _amounts, ledger, posting  # noqa: F401


def _sale(client, headers, receipt, expected=200):
    answer = client.get(f"{API}/sale", headers=headers, params={"receipt": receipt})
    assert answer.status_code == expected, answer.text
    return answer.json().get("data")


def _back(sale, amount, *lines, method="CASH", **more):
    """``lines``: (position on the bill, quantity)."""
    return {"client_request_id": uuid4().hex, "expected_amount": amount, "method": method, "reason": "Does not fit",
            "items": [{"invoice_item_id": sale["lines"][n]["invoice_item_id"], "quantity": q} for n, q in lines], **more}


def _refund(client, headers, sale, body, expected=201):
    answer = client.post(f"{API}/{sale['id']}/refunds", json=body, headers=headers)
    assert answer.status_code == expected, answer.text
    return answer.json().get("data")


def _settled(db, sale):
    db.expire_all()
    invoice = db.get(Invoice, db.get(CounterSale, sale["id"]).invoice_id)
    balance = db.scalar(select(invoice_service.balance_expression()).where(Invoice.id == invoice.id))
    assert balance == invoice_service.invoice_balance(db, invoice)
    return invoice_service.paid_total(db, invoice.id), balance


def test_goods_and_money_come_back_in_one_step(client, admin_headers, cashier, boss, company, db_session, monkeypatch):  # noqa: F811
    printed = []
    monkeypatch.setattr(receipt_slip_pdf, "_fact", lambda label, value, s, real=receipt_slip_pdf._fact: (
        printed.append(f"{label} | {value}"), real(label, value, s))[1])
    tea, cup = _product(client, admin_headers, price=107), _product(client, admin_headers, price=30)
    sold = _sell(client, cashier, _bill(_line(tea, "3"), _line(cup), total="351.00"))
    sale = _sale(client, cashier, f" {sold['receipt_number'].lower()} ")
    assert (sale["id"], sale["voided"], sale["refunds"]) == (sold["id"], False, [])
    assert [(line["quantity"], line["left_quantity"], line["line_total"]) for line in sale["lines"]] == [
        ("3.000", "3.000", "321.00"), ("1.000", "1.000", "30.00")]
    assert not any("cost" in name for line in sale["lines"] for name in line)

    body = _back(sale, "214.00", (0, "2"))
    _refund(client, cashier, sale, body, 403)  # a cashier always asks
    yes = approve(client, cashier, boss, body, "214.00", purpose="REFUND", sale_id=sale["id"])
    done = _refund(client, cashier, sale, {**body, "approval": yes})
    assert (done["amount"], done["method"], done["repeated"]) == ("214.00", "CASH", False)
    assert _on_hand(db_session, tea) == 19
    assert _settled(db_session, sale) == (137, 0)

    record = db_session.get(CounterRefund, done["id"])
    note = db_session.get(AdjustmentNote, record.adjustment_note_id)
    assert (note.adjustment_number, note.status, note.vat_base, note.vat_amount, note.grand_total) == (
        done["number"], "ISSUED", 200, 14, 214)
    assert note.sales_return_receipt_id == record.sales_return_receipt_id
    said = db_session.scalar(select(AuditLog.description).where(AuditLog.action == "COUNTER_REFUND",
                                                               AuditLog.record_id == done["id"]))
    assert sold["receipt_number"] in said and f"approved by {boss}" in said and "Does not fit" in said

    # sent again after a lost answer: nothing happens twice
    again = _refund(client, cashier, sale, body, 200)
    assert (again["id"], again["repeated"], again["differs"]) == (done["id"], True, False)
    assert _on_hand(db_session, tea) == 19

    sale = _sale(client, cashier, sold["receipt_number"])
    assert (sale["lines"][0]["left_quantity"], sale["lines"][0]["taken_amount"]) == ("1.000", "214.00")
    assert [r["number"] for r in sale["refunds"]] == [done["number"]]
    recent = client.get(f"{API}/recent", headers=cashier).json()["data"]
    assert recent[0]["refunded"] == "214.00"

    paper = client.get(f"{API}/refunds/{done['id']}/slip", headers=cashier)
    assert paper.status_code == 200 and paper.content.startswith(b"%PDF")
    assert {f"เลขที่ | {done['number']}", f"ใบเสร็จเดิม | {sold['receipt_number']}", "คืนเงินโดย | เงินสด"} <= set(printed)
    assert client.get(f"{API}/refunds/{done['id']}/slip", headers=_cashier(client, db_session)).status_code == 404
    assert client.get(f"/api/v1/invoices/{note.invoice_id}", headers=admin_headers).json()["data"]["refunds"][0][
        "adjustment_number"] == done["number"]
    assert client.get(f"/api/v1/adjustment-notes/{note.id}/pdf", headers=admin_headers).status_code == 200


def test_the_drawer_knows_about_the_refund(client, admin_headers, till, boss, db_session):  # noqa: F811
    product = _product(client, admin_headers, price=30)
    shift = _open_shift(client, till, "100")
    sale = _sale(client, till, _sell(client, till, _bill(_line(product, "3"), total="90.00"))["receipt_number"])
    for amount, method in (("30.00", "CASH"), ("60.00", "TRANSFER")):
        body = _back(sale, amount, (0, "1" if method == "CASH" else "2"), method=method)
        yes = approve(client, till, boss, body, amount, purpose="REFUND", sale_id=sale["id"])
        _refund(client, till, sale, {**body, "approval": yes})
    closed = _close(client, till, shift, "160")
    assert (closed["cash_sales"], closed["cash_refunds"], closed["transfer_refunds"], closed["refund_count"]) == (
        "90.00", "30.00", "60.00", 2)
    assert (closed["expected_cash"], closed["difference"]) == ("160.00", "0.00")
    detail = client.get(f"{SHIFTS}/{shift['id']}", headers=admin_headers).json()["data"]
    assert [(r["amount"], r["approved_by"]) for r in detail["refunds"]] == [("30.00", boss), ("60.00", boss)]


def test_what_was_discounted_comes_back_at_what_was_paid(client, admin_headers, db_session):
    _open_shift(client, admin_headers)
    product, other = _product(client, admin_headers, price=100), _product(client, admin_headers, price=50)
    sold = _sell(client, admin_headers, _bill(_line(product, "3"), _line(other), bill_discount="35", total="315.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    assert [line["line_total"] for line in sale["lines"]] == ["270.00", "45.00"]
    first = _refund(client, admin_headers, sale, _back(sale, "90.00", (0, "1")))
    note = db_session.scalar(select(AdjustmentNote).where(AdjustmentNote.adjustment_number == first["number"]))
    (line,) = note.items
    assert (line.unit_price, line.discount_amount, line.line_total, note.subtotal) == (100, 10, 90, 90)
    _refund(client, admin_headers, sale, _back(sale, "225.00", (0, "2"), (1, "1")))
    assert _settled(db_session, sale) == (0, 0)
    _refund(client, admin_headers, sale, _back(sale, "90.00", (0, "1")), 409)


def test_the_last_piece_takes_the_satang_that_are_left(client, admin_headers, db_session):
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=100)
    sold = _sell(client, admin_headers, _bill({**_line(product, "3"), "discount_amount": "10"}, total="290.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    for amount in ("96.67", "96.67", "96.66"):
        _refund(client, admin_headers, sale, _back(sale, amount, (0, "1")))
    assert _settled(db_session, sale) == (0, 0)


def test_a_carton_that_comes_back_in_pieces(client, admin_headers, db_session):
    """3 for 10.00: a piece is never more than its price, so one satang stays with the shop."""
    _open_shift(client, admin_headers)
    carton = _unit(client, admin_headers, "ลัง")
    product = _product(client, admin_headers, price=5, units=[{"unit_id": carton, "factor": "3", "sale_price": "10"}])
    sold = _sell(client, admin_headers, _bill(_line(product, "3", unit_id=carton, unit_factor="3"), total="10.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    for _ in range(3):
        _refund(client, admin_headers, sale, _back(sale, "3.33", (0, "1")))
    assert _settled(db_session, sale) == (Decimal("0.01"), 0)


def test_the_same_goods_on_two_lines(client, admin_headers, db_session):
    _open_shift(client, admin_headers)
    carton = _unit(client, admin_headers, "ลัง")
    product = _product(client, admin_headers, price=10, stock="50.000",
                       units=[{"unit_id": carton, "factor": "12", "sale_price": "100"}])
    sold = _sell(client, admin_headers, _bill(_line(product, "12", unit_id=carton, unit_factor="12"), _line(product, "3"),
                                              total="130.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    _refund(client, admin_headers, sale, _back(sale, "120.00", (0, "12"), (1, "2")))
    assert _on_hand(db_session, product) == 49
    left = _sale(client, admin_headers, sold["receipt_number"])["lines"]
    assert [line["left_quantity"] for line in left] == ["0.000", "1.000"]


def test_what_cannot_come_back(client, admin_headers, cashier, boss, db_session):  # noqa: F811
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=30)
    sold = _sell(client, cashier, _bill(_line(product, "2"), total="60.00"))
    sale = _sale(client, cashier, sold["receipt_number"])
    elsewhere = _sale(client, cashier, _sell(client, cashier, _bill(_line(product), total="30.00"))["receipt_number"])
    _sale(client, cashier, "RC-1999-0001", 404)
    refunds = db_session.scalar(select(func.count()).select_from(CounterRefund))
    _refund(client, admin_headers, sale, _back(sale, "90.00", (0, "3")), 409)
    _refund(client, admin_headers, sale, _back(sale, "31.00", (0, "1")), 409)   # the screen has another amount
    _refund(client, admin_headers, sale, _back(elsewhere, "30.00", (0, "1")), 422)
    _refund(client, admin_headers, sale, _back(sale, "60.00", (0, "1"), (0, "1")), 422)
    _refund(client, admin_headers, sale, {**_back(sale, "30.00", (0, "1")), "reason": " "}, 422)
    _refund(client, admin_headers, {"id": 999999999}, _back(sale, "30.00", (0, "1")), 404)
    # an approval is for one sale and one amount
    body = _back(sale, "60.00", (0, "2"))
    for amount, sale_id in (("59.99", sale["id"]), ("60.00", elsewhere["id"])):
        yes = approve(client, cashier, boss, body, amount, purpose="REFUND", sale_id=sale_id)
        _refund(client, cashier, sale, {**body, "approval": yes}, 403)
    # goods that came back on the sales order page do not come back again
    order_id = db_session.get(CounterSale, sale["id"]).sales_order_id
    returned = client.post(f"/api/v1/sales-orders/{order_id}/return", headers={**admin_headers, "Idempotency-Key": uuid4().hex},
                           json={"items": [{"product_id": product["id"], "quantity": "1", "reason": "x"}]})
    assert returned.status_code == 200, returned.text
    _refund(client, admin_headers, sale, _back(sale, "60.00", (0, "2")), 409)
    assert _sale(client, cashier, sold["receipt_number"])["lines"][0]["left_quantity"] == "1.000"
    # a sale that was cancelled
    receipt_id = db_session.get(CounterSale, elsewhere["id"]).payment_receipt_id
    assert client.post(f"/api/v1/payment-receipts/{receipt_id}/void", json={"reason": "x"}, headers=admin_headers).status_code == 200
    assert _sale(client, cashier, elsewhere["receipt_number"])["voided"] is True
    _refund(client, admin_headers, elsewhere, _back(elsewhere, "30.00", (0, "1")), 409)
    db_session.expire_all()
    assert db_session.scalar(select(func.count()).select_from(CounterRefund)) == refunds


def test_the_papers_of_a_refund_stay(client, admin_headers, db_session):
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=30)
    sold = _sell(client, admin_headers, _bill(_line(product, "2"), total="60.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    done = _refund(client, admin_headers, sale, _back(sale, "30.00", (0, "1")))
    record = db_session.get(CounterSale, sale["id"])
    note_id = db_session.get(CounterRefund, done["id"]).adjustment_note_id
    for path in (f"payment-receipts/{record.payment_receipt_id}", f"adjustment-notes/{note_id}", f"invoices/{record.invoice_id}"):
        refused = client.post(f"/api/v1/{path}/void", json={"reason": "x"}, headers=admin_headers)
        assert refused.status_code == 409, (path, refused.text)
        detail = client.get(f"/api/v1/{path}", headers=admin_headers).json()["data"]
        assert detail.get("refunded") or detail.get("refunds"), path  # so the page does not offer it


def test_the_same_refund_twice_at_once(client, admin_headers, db_session):
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=30)
    sale = _sale(client, admin_headers, _sell(client, admin_headers, _bill(_line(product), total="30.00"))["receipt_number"])
    same, another = _back(sale, "30.00", (0, "1")), _back(sale, "30.00", (0, "1"))
    with ThreadPoolExecutor(3) as pool:
        answers = list(pool.map(lambda body: client.post(f"{API}/{sale['id']}/refunds", json=body, headers=admin_headers),
                                (same, same, another)))
    codes = sorted(a.status_code for a in answers)
    assert codes in ([200, 201, 409], [201, 409, 409]), codes
    assert _on_hand(db_session, product) == 20
    assert db_session.scalar(select(func.count()).select_from(SalesReturnReceipt).where(
        SalesReturnReceipt.sales_order_id == db_session.get(CounterSale, sale["id"]).sales_order_id)) == 1


def _owing(db, business_date):
    return {row[0]: row[2] for row in _receivables(db, business_date.get() + timedelta(days=1))}


def test_a_refund_in_the_books(client, admin_headers, posting, company, db_session, business_date):  # noqa: F811
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=107)
    sold = _sell(client, admin_headers, _bill(_line(product, "2"), total="214.00"))
    sale = _sale(client, admin_headers, sold["receipt_number"])
    summary = "/api/v1/invoices/revenue-summary"
    before, owing = client.get(summary, headers=admin_headers).json()["data"], _owing(db_session, business_date)
    done = _refund(client, admin_headers, sale, _back(sale, "107.00", (0, "1")))
    after = client.get(summary, headers=admin_headers).json()["data"]
    assert [Decimal(after[k]) - Decimal(before[k]) for k in ("net_revenue", "received_total", "cash_in_total", "net_cash")] == [
        -100, -107, -107, -107]

    record = db_session.get(CounterRefund, done["id"])
    rows = {source: db_session.scalars(select(GlPosting).where(GlPosting.source_type == source, GlPosting.source_id == i)).one()
            for source, i in (("COUNTER_REFUND", record.id), ("ADJUSTMENT_NOTE", record.adjustment_note_id),
                              ("SALES_RETURN", record.sales_return_receipt_id))}
    assert rows["COUNTER_REFUND"].status == "POSTED" and rows["ADJUSTMENT_NOTE"].status == "POSTED"
    money = {line["role"]: (line["debit"], line["credit"]) for line in rows["COUNTER_REFUND"].lines}
    assert money == {"TRADE_RECEIVABLE": ("107.00", "0.00"), "CASH": ("0.00", "107.00")}
    assert sorted(_amounts("COUNTER_REFUND", record.id).values()) == ["-107.00", "107.00"]
    page = client.get(f"/api/v1/gl/documents/COUNTER_REFUND/{record.id}", headers=admin_headers)
    assert page.status_code == 200 and page.json()["data"]["state"] == "RECORDED"

    # opening balances from before the ledger: what customers owe is the same as before the refund
    assert _owing(db_session, business_date) == owing
    notes = accounting_pack_service.collect(db_session, business_date.get(), business_date.get())["adjustments"]
    assert [n["cash"] for n in notes if n["number"] == done["number"]] == [Decimal("107.00")]


def test_a_refund_needs_a_shift(client, admin_headers, till, boss, cashier, db_session):  # noqa: F811
    product = _product(client, admin_headers, price=30)
    sale = _sale(client, till, _sell(client, cashier, _bill(_line(product), total="30.00"))["receipt_number"])
    body = _back(sale, "30.00", (0, "1"))
    yes = approve(client, till, boss, body, "30.00", purpose="REFUND", sale_id=sale["id"])
    refused = client.post(f"{API}/{sale['id']}/refunds", json={**body, "approval": yes}, headers=till)
    assert (refused.status_code, refused.json()["message"]) == (409, "Open a shift first")
    _open_shift(client, till)
    _refund(client, till, sale, {**body, "approval": yes})  # goods sold by another cashier


@pytest.mark.parametrize("quantity", ["0", "-1", "0.0001"])
def test_a_quantity_that_is_none(client, admin_headers, quantity):
    assert client.post(f"{API}/1/refunds", headers=admin_headers, json=_back(
        {"lines": [{"invoice_item_id": 1}]}, "1", (0, quantity))).status_code == 422
