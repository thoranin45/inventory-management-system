"""GL1: posting rules, automatic posting of every document, voids, waiting rows and catching up."""
import threading
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from typing import get_args

import pytest
from sqlalchemy import delete, insert, literal, select, text

from app.core import batch_eligibility
from app.models import (
    AuditLog,
    CompanyProfile,
    GlAccount,
    GlPosting,
    GlPostingRule,
    JournalEntry,
    JournalLine,
    Product,
    SalesOrder,
    StockOperationReceipt,
    User,
)
from app.schemas.gl_schema import GlSourceType
from app.services import gl_document_posting, gl_rules
from app.services.gl_document_lines import SOURCES
from tests import test_costing as costing
from tests import test_payables as payables
from tests import test_payments as payments
from tests.conftest import TestingSessionLocal
from tests.test_data_import import STOCK_HEADERS, _commit, _import_products, _uid, _xlsx
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_invoices import ADJ, URL, _act, _issued, _note, customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401
from tests.test_stock_adjustment_requests import _approve, _create_request

GL = "/api/v1/gl"
SETUP = f"{GL}/posting-setup"


def _ok(response, code=200):
    assert response.status_code == code, response.text
    return response.json()["data"]


def _refused(response, code):
    assert response.status_code == code, response.text
    return response.json()["message"]


def _settings(client, headers, enabled, start):
    return client.put(f"{SETUP}/settings", headers=headers,
                      json={"enabled": enabled, "start_date": start.isoformat() if start else None})


def _fiscal_year(client, headers, year):
    _ok(client.post(f"{GL}/fiscal-years", headers=headers, json={"start_date": f"{year}-01-01"}), 201)


@pytest.fixture
def ledger(client, admin_headers, db_session, business_date):
    """A ready chart, this year's periods and every rule filled. Posting is still off.

    Documents of earlier tests share the database: they are marked as handled
    so catching up only sees the documents of the running test.
    """
    db_session.execute(text("DELETE FROM company_profile"))
    for source_type, source in SOURCES.items():
        for name in (source_type, source_type + "_VOID"):
            db_session.execute(insert(GlPosting).from_select(
                ["source_type", "source_id", "description", "entry_date", "lines", "status"],
                select(literal(name), source.model.id, literal("-"), literal(business_date.get()),
                       text("'[]'::jsonb"), literal("EMPTY"))))
    db_session.commit()
    _ok(client.post(f"{GL}/accounts/template", headers=admin_headers, json={"template": "thai_sme"}), 201)
    _fiscal_year(client, admin_headers, business_date.get().year)
    _ok(client.post(f"{SETUP}/default-rules", headers=admin_headers))
    yield
    db_session.rollback()
    db_session.execute(text("DELETE FROM company_profile"))
    db_session.commit()


def _turn_on(db, start):
    """Straight to the table: the marked rows above would lock the start date."""
    user_id = db.execute(select(User.id).order_by(User.id)).scalars().first()
    db.execute(text("INSERT INTO gl_posting_settings (id, enabled, start_date, updated_by_user_id) "
                    "VALUES (1, true, :start, :user) ON CONFLICT (id) DO UPDATE SET enabled = true, start_date = :start"),
               {"start": start, "user": user_id})
    db.commit()


def _turn_off(db):
    db.execute(text("UPDATE gl_posting_settings SET enabled = false"))
    db.commit()


@pytest.fixture
def posting(ledger, db_session, business_date):
    _turn_on(db_session, business_date.get())


def _vat_registered(db):
    db.add(CompanyProfile(id=1, legal_name_th="บริษัท ทดสอบ จำกัด", address_th="กรุงเทพฯ", tax_id="0105536092641",
                          branch_code="00000", vat_registered=True, vat_rate=Decimal("7.00")))
    db.commit()


def _row(source_type, source_id) -> GlPosting | None:
    with TestingSessionLocal() as db:
        return db.execute(select(GlPosting).where(GlPosting.source_type == source_type,
                                                  GlPosting.source_id == source_id)).scalar_one_or_none()


def _amounts(source_type, source_id) -> dict[str, str]:
    """Account code -> amount of the document's entries together: above zero debit, below zero credit."""
    totals = defaultdict(Decimal)
    with TestingSessionLocal() as db:
        for code, debit, credit in db.execute(
            select(GlAccount.code, JournalLine.debit, JournalLine.credit)
            .join(JournalLine, JournalLine.account_id == GlAccount.id)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .where(JournalEntry.source_type == source_type, JournalEntry.source_id == source_id)
        ):
            totals[code] += debit - credit
    return {code: str(amount) for code, amount in sorted(totals.items()) if amount}


def _costed_product(client, headers, *, batch, cost) -> dict:
    """A product with a standard cost (the products API doesn't take one)."""
    product = costing._product(client, headers, batch=batch)
    with TestingSessionLocal() as db:
        db.get(Product, product["id"]).standard_cost = Decimal(cost)
        db.commit()
    return product


def _posted(source_type, source_id) -> dict[str, str]:
    row = _row(source_type, source_id)
    assert row is not None and row.status == "POSTED", row and (row.status, row.problem, row.problem_detail)
    return _amounts(source_type, source_id)


def _run(client, headers) -> int:
    """Catch up the way the page does; returns how many documents were handled."""
    body, processed = {"started_at": None}, 0
    for _ in range(50):
        step = _ok(client.post(f"{GL}/postings/run", headers=headers, json=body))
        processed += step["processed"]
        if step["remaining"] == 0:
            return processed
        body = {"started_at": step["started_at"]}
    raise AssertionError("catching up never finished")


# ================================================================ rules and the switch


def test_every_source_and_role_is_known():
    assert set(get_args(GlSourceType)) == set(SOURCES)
    assert len(gl_rules.ROLES) == len(gl_rules.ROLE_BY_KEY)


def test_rules_accept_only_usable_accounts(client, admin_headers, warehouse_headers, ledger, db_session):
    assert client.get(SETUP, headers=warehouse_headers).status_code == 403
    setup = _ok(client.get(SETUP, headers=admin_headers))
    assert setup["enabled"] is False and all(rule["account_id"] for rule in setup["rules"])
    accounts = {a["code"]: a for a in _ok(client.get(f"{GL}/accounts", headers=admin_headers))}
    rule = f"{SETUP}/rules/SALES"

    def choose(code):
        return client.put(rule, headers=admin_headers, json={"account_id": accounts[code]["id"]})

    assert "type" in _refused(choose("1101"), 422)
    group = next(a["code"] for a in accounts.values() if a["is_group"] and a["account_type"] == "REVENUE")
    assert "group" in _refused(choose(group), 422)
    assert _refused(client.put(f"{SETUP}/rules/NOPE", headers=admin_headers, json={"account_id": 1}), 404)
    assert _refused(client.put(rule, headers=admin_headers, json={"account_id": 999999999}), 422)

    changed = _ok(choose("4102"))
    assert next(r for r in changed["rules"] if r["role"] == "SALES")["account_id"] == accounts["4102"]["id"]
    audit = db_session.query(AuditLog).filter(AuditLog.action == "UPDATE_POSTING_RULE").order_by(
        AuditLog.id.desc()).first()
    assert audit.description.startswith("SALES: 4101 ") and "-> 4102 " in audit.description

    # An account a rule uses can't be deleted, turned off, made a group or given a type the rule refuses.
    used = accounts["4102"]
    body = {key: used[key] for key in ("code", "name_th", "name_en", "account_type", "parent_id", "is_group",
                                       "description", "is_active", "is_money")}
    assert _refused(client.delete(f"{GL}/accounts/{used['id']}", headers=admin_headers), 409)
    for change in ({"is_active": False}, {"is_group": True}, {"account_type": "EXPENSE", "parent_id": None}):
        assert _refused(client.put(f"{GL}/accounts/{used['id']}", headers=admin_headers, json={**body, **change}), 409)
    _ok(client.put(f"{GL}/accounts/{used['id']}", headers=admin_headers, json={**body, "name_th": "รายได้อื่น"}))


def test_posting_turns_on_only_when_the_ledger_is_ready(client, admin_headers, ledger, db_session, business_date,
                                                        make_order):  # noqa: F811
    db_session.execute(text("TRUNCATE gl_postings"))
    db_session.commit()
    today = business_date.get()
    assert _refused(_settings(client, admin_headers, True, None), 422)
    assert "fiscal year" in _refused(_settings(client, admin_headers, True, today.replace(year=today.year + 1)), 409)
    account_id = db_session.execute(select(GlPostingRule.account_id).where(GlPostingRule.role == "SALES")).scalar_one()
    db_session.execute(delete(GlPostingRule).where(GlPostingRule.role == "SALES"))
    db_session.commit()
    assert "1 left" in _refused(_settings(client, admin_headers, True, today), 409)
    _ok(client.put(f"{SETUP}/rules/SALES", headers=admin_headers, json={"account_id": account_id}))
    setup = _ok(_settings(client, admin_headers, True, today))
    assert (setup["enabled"], setup["start_date"], setup["start_date_lock"]) == (True, today.isoformat(), None)
    _ok(_settings(client, admin_headers, True, today - timedelta(days=1)))

    _issued(client, admin_headers, make_order())
    assert "can't change" in _refused(_settings(client, admin_headers, True, today), 409)
    off = _ok(_settings(client, admin_headers, False, today - timedelta(days=1)))
    assert off["enabled"] is False and off["start_date_lock"] == "DOCUMENTS"


def test_nothing_is_posted_while_posting_is_off(client, admin_headers, ledger, make_order):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    _ok(_act(client, admin_headers, URL, invoice["id"], "void", json={"reason": "ผิด"}))
    assert _row("INVOICE", invoice["id"]) is None
    view = _ok(client.get(f"{GL}/documents/INVOICE/{invoice['id']}", headers=admin_headers))
    assert view == {"state": "OFF", "postings": []}
    assert _refused(client.post(f"{GL}/postings/run", headers=admin_headers, json={"started_at": None}), 409)
    assert _ok(client.get(f"{GL}/postings/status", headers=admin_headers))["enabled"] is False


# ================================================================ sales


def test_sales_documents_and_their_voids(client, admin_headers, posting, db_session, make_order, customer):  # noqa: F811
    _vat_registered(db_session)
    invoice = _issued(client, admin_headers, make_order())
    base, vat, total = (Decimal(invoice[key]) for key in ("vat_base", "vat_amount", "grand_total"))
    assert vat > 0 and _posted("INVOICE", invoice["id"]) == {
        "1110": str(total), "2110": str(-vat), "4101": str(-base)}

    line = invoice["items"][1]
    note = _ok(client.post(ADJ, headers=admin_headers, json=_note(invoice, [(line["id"], "1", "100.00")])), 201)
    note = _ok(_act(client, admin_headers, ADJ, note["id"], "issue"))
    assert _posted("ADJUSTMENT_NOTE", note["id"]) == {
        "1110": f"-{note['grand_total']}", "2110": note["vat_amount"], "4103": note["vat_base"]}

    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "400.00", {"wht_amount": "12.00"})],
                             method="CASH", reference="R-1")
    assert _posted("PAYMENT_RECEIPT", receipt["id"]) == {"1101": "400.00", "1110": "-412.00", "1132": "12.00"}
    cheque = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "50.00")], method="CHEQUE")
    assert _posted("PAYMENT_RECEIPT", cheque["id"]) == {"1105": "50.00", "1110": "-50.00"}

    with TestingSessionLocal() as db:  # the customer's balance in the ledger is the invoice's open balance
        owed = db.execute(text(
            "SELECT sum(debit - credit) FROM journal_lines WHERE customer_id = :c AND account_id = "
            "(SELECT account_id FROM gl_posting_rules WHERE role = 'TRADE_RECEIVABLE')"), {"c": customer.id}).scalar()
    assert owed == Decimal(client.get(f"{URL}/{invoice['id']}", headers=admin_headers).json()["data"]["balance"])

    for base_url, doc, source in ((payments.RC, receipt, "PAYMENT_RECEIPT"), (payments.RC, cheque, "PAYMENT_RECEIPT"),
                                  (ADJ, note, "ADJUSTMENT_NOTE"), (URL, invoice, "INVOICE")):
        _ok(_act(client, admin_headers, base_url, doc["id"], "void", json={"reason": "ออกผิด"}))
        assert _row(source, doc["id"]).status == "REVERSED"
        assert _amounts(source, doc["id"]) == {}

    view = _ok(client.get(f"{GL}/documents/INVOICE/{invoice['id']}", headers=admin_headers))
    (shown,) = view["postings"]
    assert view["state"] == "RECORDED" and shown["total"] == invoice["grand_total"]
    assert shown["entry_number"] and shown["reversal_entry_number"]
    journal = client.get(f"{GL}/journal-entries", headers=admin_headers, params={"source_type": "INVOICE"}).json()["data"]["items"]
    assert [(e["document_number"], e["reverses_entry_number"]) for e in journal] == [
        (invoice["invoice_number"], shown["entry_number"]), (invoice["invoice_number"], None)]
    assert journal[0]["description"].endswith("ออกผิด")
    assert journal[1]["description"] == f"{invoice['invoice_number']} · {customer.customer_name}"


def test_invoice_without_vat_has_no_vat_line(client, admin_headers, posting, make_order):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    assert _posted("INVOICE", invoice["id"]) == {"1110": "761.26", "4101": "-761.26"}


# ================================================================ purchases


def _receipt_ids(po_id) -> list[int]:
    with TestingSessionLocal() as db:
        return list(db.execute(text("SELECT id FROM purchase_order_receipts WHERE po_id = :p ORDER BY id"),
                               {"p": po_id}).scalars())


def test_purchase_documents_and_their_voids(client, admin_headers, posting, supplier):  # noqa: F811
    product = costing._product(client, admin_headers, batch=False)
    po = payables._po(client, admin_headers, supplier, [(product, "10", "12.50")], ["6"])
    (receipt_id,) = _receipt_ids(po["id"])
    assert _posted("GOODS_RECEIPT", receipt_id) == {"1120": "75.00", "2102": "-75.00"}

    line = payables._po_lines(client, admin_headers, po["id"])[0]["purchase_order_item_id"]
    draft = payables._bill(client, admin_headers, supplier, purchase_order_id=po["id"], vat_amount="7.00",
                           discount_amount="2.00", issue=False, items=[
                               {"purchase_order_item_id": line, "quantity": "6", "unit_price": "13.00"},
                               {"product_id": product["id"], "description": "ของแถม", "quantity": "1", "unit_price": "5.00"},
                               {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "30.00"}])
    assert _row("SUPPLIER_BILL", draft["id"]) is None
    bill = _ok(client.post(f"{payables.BILLS}/{draft['id']}/issue", headers=admin_headers))
    # 6 x (13.00 - 12.50) dearer than the PO, less the 2.00 discount; VAT not claimable without registration.
    assert _posted("SUPPLIER_BILL", bill["id"]) == {
        "2101": "-118.00", "2102": "75.00", "5103": "5.00", "5104": "1.00", "5105": "7.00", "5215": "30.00"}

    voucher = _ok(payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "100.00", "wht_amount": "3.00"}], method="CHEQUE"), 201)
    assert _posted("PAYMENT_VOUCHER", voucher["id"]) == {"1103": "-100.00", "2101": "103.00", "2113": "-3.00"}

    _ok(_act(client, admin_headers, payables.PV, voucher["id"], "void", json={"reason": "จ่ายผิด"}))
    _ok(_act(client, admin_headers, payables.BILLS, bill["id"], "void", json={"reason": "บิลผิด"}))
    assert _amounts("PAYMENT_VOUCHER", voucher["id"]) == {} == _amounts("SUPPLIER_BILL", bill["id"])


def test_vat_registered_company_claims_input_vat(client, admin_headers, posting, db_session, supplier):  # noqa: F811
    _vat_registered(db_session)
    bill = payables._bill(client, admin_headers, supplier, vat_amount="7.00", items=[
        {"description": "ค่าเช่า", "quantity": "1", "unit_price": "100.00"}])
    assert _posted("SUPPLIER_BILL", bill["id"]) == {"1130": "7.00", "2101": "-107.00", "5215": "100.00"}


def _choices(client, headers, **query):
    data = _ok(client.get(f"{payables.BILLS}/expense-accounts", headers=headers, params=query))
    return {account["code"]: account["id"] for account in data["items"]}, data


def test_each_free_line_of_a_bill_names_its_own_expense(client, admin_headers, posting, supplier):  # noqa: F811
    codes, data = _choices(client, admin_headers, supplier_id=supplier["id"])
    assert data["default_account"]["code"] == "5215" and data["last_used_id"] is None
    # Costs first, then things that last for years; never money, groups or what other documents keep.
    assert {"5203", "5204", "5215", "1201"} <= set(codes)
    assert not {"1101", "1103", "1110", "1120", "1130", "2101", "4101", "5101", "5103", "5200"} & set(codes)
    assert list(codes)[0].startswith("5") and list(codes)[-1].startswith("1")

    bill = payables._bill(client, admin_headers, supplier, items=[
        {"description": "ค่าเช่า", "quantity": "1", "unit_price": "1000.00", "expense_account_id": codes["5203"]},
        {"description": "ค่าไฟ", "quantity": "1", "unit_price": "200.00", "expense_account_id": codes["5204"]},
        {"description": "ของจุกจิก", "quantity": "1", "unit_price": "30.00"}])
    assert _posted("SUPPLIER_BILL", bill["id"]) == {
        "2101": "-1230.00", "5203": "1000.00", "5204": "200.00", "5215": "30.00"}
    assert [(i["expense_account"] or {}).get("code") for i in bill["items"]] == ["5203", "5204", None]
    assert _choices(client, admin_headers, supplier_id=supplier["id"])[1]["last_used_id"] == codes["5203"]
    assert _choices(client, admin_headers)[1]["last_used_id"] is None

    _ok(_act(client, admin_headers, payables.BILLS, bill["id"], "void", json={"reason": "บิลผิด"}))
    assert _amounts("SUPPLIER_BILL", bill["id"]) == {}
    assert _choices(client, admin_headers, supplier_id=supplier["id"])[1]["last_used_id"] is None


def test_an_expense_account_has_to_be_usable(client, admin_headers, posting, supplier):  # noqa: F811
    codes, _ = _choices(client, admin_headers)
    accounts = {a["code"]: a for a in _ok(client.get(f"{GL}/accounts", headers=admin_headers))}
    product = costing._product(client, admin_headers, batch=False)

    def bill(**line):
        return client.post(payables.BILLS, headers=admin_headers, json={"supplier_id": supplier["id"], "items": [
            {"description": "x", "quantity": "1", "unit_price": "1.00", **line}]})

    for code in ("1101", "1120", "2101", "4101", "5200"):
        assert "Line 1" in _refused(bill(expense_account_id=accounts[code]["id"]), 422)
    assert "Line 1" in _refused(bill(expense_account_id=999_999_999), 422)
    assert bill(expense_account_id=codes["5203"], product_id=product["id"]).status_code == 422

    # A bill keeps its account: it can be turned off, not deleted. A draft must then name another one.
    draft = _ok(bill(expense_account_id=codes["5203"]), 201)
    url = f"{GL}/accounts/{codes['5203']}"
    entry = next(e for e in _ok(client.get(f"{GL}/quick-entries", headers=admin_headers))
                 if e["account_code"] == "5203")
    _ok(client.delete(f"{GL}/quick-entries/{entry['id']}", headers=admin_headers))
    assert "supplier bill" in _refused(client.delete(url, headers=admin_headers), 409)
    body = {key: accounts["5203"][key] for key in ("code", "name_th", "name_en", "account_type", "parent_id",
                                                   "description", "is_money")}
    assert "supplier bill" in _refused(client.put(url, headers=admin_headers, json={
        **body, "is_group": True, "is_active": True}), 409)
    _ok(client.put(url, headers=admin_headers, json={**body, "is_group": False, "is_active": False}))
    assert "Line 1" in _refused(client.post(f"{payables.BILLS}/{draft['id']}/issue", headers=admin_headers), 422)
    line = {"description": "x", "quantity": "1", "unit_price": "1.00", "expense_account_id": codes["5204"]}
    _ok(client.put(f"{payables.BILLS}/{draft['id']}", headers=admin_headers,
                   json={"supplier_id": supplier["id"], "items": [line]}))
    _ok(client.post(f"{payables.BILLS}/{draft['id']}/issue", headers=admin_headers))
    assert _posted("SUPPLIER_BILL", draft["id"]) == {"2101": "-1.00", "5204": "1.00"}


# ================================================================ stock


def _ship_two_lots(client, headers, customer_id):
    """5 shipped: 3 at 10.00 and 2 at 20.00."""
    product = costing._product(client, headers, batch=True)
    costing._receive(client, headers, product, "3", "10.00", lot="A")
    costing._receive(client, headers, product, "4", "20.00", lot="B")
    return product, costing._ship(client, headers, customer_id, product["id"], 5, 50.0)["sales_order_id"]


def _return(client, headers, order_id, product_id, quantity) -> int:
    _ok(client.post(f"/api/v1/sales-orders/{order_id}/return", headers=costing._key(headers), json={
        "items": [{"product_id": product_id, "quantity": quantity}], "reason": "ลูกค้าคืน"}))
    with TestingSessionLocal() as db:
        return db.execute(text("SELECT max(id) FROM sales_return_receipts WHERE sales_order_id = :o"),
                          {"o": order_id}).scalar()


def test_shipment_and_returns_use_the_frozen_cost(client, admin_headers, posting, customer):  # noqa: F811
    product, order_id = _ship_two_lots(client, admin_headers, customer.id)
    assert _posted("SHIPMENT", order_id) == {"1120": "-70.00", "5101": "70.00"}
    costs = [_posted("SALES_RETURN", _return(client, admin_headers, order_id, product["id"], q))["1120"]
             for q in ("2", "2", "1")]
    assert costs == ["20.00", "30.00", "20.00"]  # A+A, A+B, B


def test_manual_stock_and_adjustments(client, admin_headers, warehouse_headers, posting, db_session):
    product = _costed_product(client, admin_headers, batch=False, cost="4.00")
    _ok(client.post("/api/v1/stock/in", headers=costing._key(admin_headers),
                    json={"product_id": product["id"], "quantity": "10"}))
    batched = _costed_product(client, admin_headers, batch=True, cost="2.50")
    _ok(client.post("/api/v1/batches", headers=costing._key(admin_headers), json={
        "product_id": batched["id"], "lot_no": "L1", "quantity": "4", **costing._dates()}), 201)
    _ok(client.post("/api/v1/stock/out-fifo", headers=costing._key(admin_headers),
                    json={"product_id": batched["id"], "quantity": "1"}))
    plain = _costed_product(client, admin_headers, batch=False, cost="3.00")
    _ok(client.post("/api/v1/stock/in", headers=costing._key(admin_headers),
                    json={"product_id": plain["id"], "quantity": "5"}))
    _ok(client.post("/api/v1/stock/out-fifo", headers=costing._key(admin_headers),
                    json={"product_id": plain["id"], "quantity": "2"}))

    def last(product_id):
        return db_session.execute(text("SELECT max(id) FROM stock_transactions WHERE product_id = :p"),
                                  {"p": product_id}).scalar()

    assert _posted("STOCK_IN", last(product["id"])) == {"1120": "40.00", "5103": "-40.00"}
    assert _posted("STOCK_IN", last(batched["id"]) - 1) == {"1120": "10.00", "5103": "-10.00"}
    assert _posted("STOCK_OUT", last(batched["id"])) == {"1120": "-2.50", "5103": "2.50"}
    assert _posted("STOCK_OUT", last(plain["id"])) == {"1120": "-6.00", "5103": "6.00"}

    created = _ok(_create_request(client, warehouse_headers, product_id=product["id"], observed="10.000",
                                  requested="7.000", notes="ความลับ"), 201)
    _ok(_approve(client, admin_headers, created["id"]))
    assert _posted("STOCK_ADJUSTMENT", created["id"]) == {"1120": "-12.00", "5103": "12.00"}
    row = _row("STOCK_ADJUSTMENT", created["id"])
    assert "ความลับ" not in row.description and row.description.endswith(product["product_name"])

    unknown = costing._product(client, admin_headers, batch=False)
    _ok(client.post("/api/v1/stock/in", headers=costing._key(admin_headers),
                    json={"product_id": unknown["id"], "quantity": "1"}))
    row = _row("STOCK_IN", last(unknown["id"]))
    assert (row.status, row.cost_note, row.lines) == ("EMPTY", "MISSING", [])
    listed = client.get(f"{GL}/postings", headers=admin_headers, params={"show": "cost_missing"}).json()["data"]["items"]
    assert [p["source_id"] for p in listed] == [last(unknown["id"])]


def test_opening_stock_is_one_entry(client, admin_headers, posting, db_session):
    uid = _uid()
    _import_products(client, admin_headers, [[f"GL-{uid}-A", "A", 10], [f"GL-{uid}-B", "B", 20]])
    imported = _ok(_commit(client, admin_headers, "opening_stock", _xlsx(STOCK_HEADERS, [
        [f"GL-{uid}-A", 10, None, None, None, 5], [f"GL-{uid}-B", 4, None, None, None, 7.25]])))
    receipt_id = db_session.execute(select(StockOperationReceipt.id).where(
        StockOperationReceipt.response_snapshot["import_ref"].astext == imported["import_ref"])).scalar_one()
    assert _posted("OPENING_STOCK", receipt_id) == {"1120": "79.00", "3009": "-79.00"}
    assert _row("OPENING_STOCK", receipt_id).document_number == imported["import_ref"]
    assert _run(client, admin_headers) == 0  # its rows are not posted again as stock received by hand


# ================================================================ waiting


def test_documents_wait_when_the_ledger_is_not_ready(client, admin_headers, posting, db_session, business_date,
                                                     make_order):  # noqa: F811
    posted = _issued(client, admin_headers, make_order())
    next_year = business_date.get().year + 1
    business_date(business_date.get().replace(year=next_year, month=1, day=5))
    invoice = _issued(client, admin_headers, make_order())  # the invoice itself is fine
    cancelled = _issued(client, admin_headers, make_order())
    _ok(_act(client, admin_headers, URL, posted["id"], "void", json={"reason": "ผิด"}))
    _ok(_act(client, admin_headers, URL, cancelled["id"], "void", json={"reason": "ผิด"}))
    assert _row("INVOICE", cancelled["id"]).status == "CANCELLED"

    waiting = client.get(f"{GL}/postings", headers=admin_headers).json()["data"]["items"]
    assert [(p["source_id"], p["status"], p["problem"]) for p in waiting] == [
        (invoice["id"], "WAITING", "NO_FISCAL_YEAR"), (posted["id"], "REVERSE_WAITING", "NO_FISCAL_YEAR")]
    assert waiting[0]["problem_detail"] == f"{next_year}-01-05"
    assert _ok(client.get(f"{GL}/postings/status", headers=admin_headers))["waiting"] == 2
    assert _run(client, admin_headers) == 2  # tried once each, still waiting
    assert _row("INVOICE", invoice["id"]).problem == "NO_FISCAL_YEAR"

    _fiscal_year(client, admin_headers, next_year)
    rule = db_session.get(GlPostingRule, "SALES")
    account_id = rule.account_id
    db_session.delete(rule)
    db_session.commit()
    _run(client, admin_headers)
    row = _row("INVOICE", invoice["id"])
    assert (row.problem, row.problem_detail) == ("RULE_MISSING", "SALES")
    assert _row("INVOICE", posted["id"]).status == "REVERSED"  # a reversal needs no rule
    _ok(client.put(f"{SETUP}/rules/SALES", headers=admin_headers, json={"account_id": account_id}))
    assert _run(client, admin_headers) == 1
    assert _posted("INVOICE", invoice["id"]) == {"1110": "761.26", "4101": "-761.26"}


def test_a_failed_document_leaves_no_posting(client, admin_headers, posting, make_order, monkeypatch):  # noqa: F811
    """The posting is part of the document's transaction: an unexpected error undoes both."""
    order = make_order()
    draft = _ok(client.post(URL, json={"sales_order_id": order.id}, headers=admin_headers), 201)

    def broken(*args, **kwargs):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(gl_document_posting, "post_entry", broken)
    with pytest.raises(RuntimeError):
        _act(client, admin_headers, URL, draft["id"], "issue")
    assert _row("INVOICE", draft["id"]) is None
    assert client.get(f"{URL}/{draft['id']}", headers=admin_headers).json()["data"]["status"] == "DRAFT"


# ================================================================ start date and catching up


def test_documents_from_before_the_start_date(client, admin_headers, ledger, db_session, business_date,
                                              make_order, customer):  # noqa: F811
    old = _issued(client, admin_headers, make_order())
    kept = _issued(client, admin_headers, make_order())
    if business_date.get().month == 12 and business_date.get().day == 31:
        _fiscal_year(client, admin_headers, business_date.get().year + 1)
    start = business_date(business_date.get() + timedelta(days=1))
    _turn_on(db_session, start)
    receipt = payments._paid(client, admin_headers, customer.id, [(kept["id"], "100.00")])
    assert _posted("PAYMENT_RECEIPT", receipt["id"]) == {"1103": "100.00", "1110": "-100.00"}

    view = _ok(client.get(f"{GL}/documents/INVOICE/{old['id']}", headers=admin_headers))
    assert view["state"] == "BEFORE_START"
    _ok(_act(client, admin_headers, URL, old["id"], "void", json={"reason": "ผิด"}))
    assert _row("INVOICE", old["id"]) is None
    assert _posted("INVOICE_VOID", old["id"]) == {"1110": "-761.26", "4101": "761.26"}
    view = _ok(client.get(f"{GL}/documents/INVOICE/{old['id']}", headers=admin_headers))
    assert view["postings"][0]["entry_date"] == start.isoformat()
    assert _run(client, admin_headers) == 0


def test_catching_up_posts_what_was_missed(client, admin_headers, ledger, db_session, business_date, make_order,
                                           customer, supplier):  # noqa: F811
    today = business_date.get()
    # Made before posting was turned on.
    product, order_id = _ship_two_lots(client, admin_headers, customer.id)
    return_id = _return(client, admin_headers, order_id, product["id"], "4")
    invoice = _issued(client, admin_headers, make_order())
    voided = _issued(client, admin_headers, make_order())
    _ok(_act(client, admin_headers, URL, voided["id"], "void", json={"reason": "ผิด"}))
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "100.00")])
    bill = payables._bill(client, admin_headers, supplier, items=[
        {"description": "ค่าเช่า", "quantity": "1", "unit_price": "100.00"}])
    manual = _costed_product(client, admin_headers, batch=False, cost="4.00")
    _ok(client.post("/api/v1/stock/in", headers=costing._key(admin_headers),
                    json={"product_id": manual["id"], "quantity": "10"}))
    _turn_on(db_session, today)
    # 2 goods receipts, shipment, return, invoice, receipt, bill, stock in; the voided invoice has nothing to post.
    status = _ok(client.get(f"{GL}/postings/status", headers=admin_headers))
    assert (status["not_recorded"], status["waiting"]) == (8, 0)
    assert _ok(client.get(f"{GL}/documents/INVOICE/{invoice['id']}", headers=admin_headers))["state"] == "NOT_RECORDED"
    assert _ok(client.get(f"{GL}/documents/INVOICE/{voided['id']}", headers=admin_headers))["state"] == "NOT_DUE"

    assert _run(client, admin_headers) == 8
    assert _run(client, admin_headers) == 0
    assert _posted("SHIPMENT", order_id) == {"1120": "-70.00", "5101": "70.00"}
    assert _posted("SALES_RETURN", return_id) == {"1120": "50.00", "5101": "-50.00"}
    assert _posted("INVOICE", invoice["id"]) == {"1110": "761.26", "4101": "-761.26"}
    assert _posted("PAYMENT_RECEIPT", receipt["id"]) == {"1103": "100.00", "1110": "-100.00"}
    assert _row("INVOICE", voided["id"]) is None
    row = db_session.execute(select(GlPosting).where(
        GlPosting.source_type == "STOCK_IN", GlPosting.status == "POSTED")).scalar_one()
    assert row.cost_note == "ESTIMATED"  # valued at today's cost, not the cost of that day

    # Voided while posting was off: the reversal is caught up too, dated the day of the void.
    _turn_off(db_session)
    _ok(_act(client, admin_headers, payables.BILLS, bill["id"], "void", json={"reason": "บิลผิด"}))
    assert _row("SUPPLIER_BILL", bill["id"]).status == "POSTED"
    _turn_on(db_session, today)
    assert _run(client, admin_headers) == 1
    row = _row("SUPPLIER_BILL", bill["id"])
    assert (row.status, row.void_date, row.void_reason) == ("REVERSED", batch_eligibility.business_today(), "บิลผิด")


def test_catching_up_in_steps_and_old_voids(client, admin_headers, ledger, db_session, business_date, make_order,
                                            admin_user):  # noqa: F811
    today = business_date.get()
    # Dated yesterday, voided today: only its void belongs to a ledger that starts today.
    business_date(today - timedelta(days=1))
    old = _issued(client, admin_headers, make_order())
    business_date(today)
    invoices = [_issued(client, admin_headers, make_order()) for _ in range(3)]
    _ok(_act(client, admin_headers, URL, old["id"], "void", json={"reason": "ผิด"}))
    _turn_on(db_session, today)
    started, seen = None, []
    for _ in range(4):
        step = gl_document_posting.run_backlog(db_session, admin_user, started, limit=1)
        started = gl_document_posting.datetime.fromisoformat(step["started_at"])
        seen.append((step["processed"], step["remaining"]))
    assert seen == [(1, 3), (1, 2), (1, 1), (1, 0)]
    assert _posted("INVOICE_VOID", old["id"]) == {"1110": "-761.26", "4101": "761.26"}
    numbers = [db_session.get(JournalEntry, _row("INVOICE", i["id"]).journal_entry_id).entry_number for i in invoices]
    assert numbers == sorted(numbers)


def test_catching_up_twice_at_once_posts_each_document_once(client, admin_headers, ledger, db_session, business_date,
                                                            make_order, admin_user):  # noqa: F811
    invoices = [_issued(client, admin_headers, make_order()) for _ in range(6)]
    _turn_on(db_session, business_date.get())
    user_id, barrier, errors = admin_user.id, threading.Barrier(3), []

    def work(action):
        try:
            with TestingSessionLocal() as db:
                user = db.get(User, user_id)
                barrier.wait()
                action(db, user)
        except Exception as error:  # reported below
            errors.append(error)

    def void_last(db, user):
        response = _act(client, admin_headers, URL, invoices[-1]["id"], "void", json={"reason": "ผิด"})
        assert response.status_code == 200, response.text

    threads = [threading.Thread(target=work, args=(action,)) for action in (
        gl_document_posting.run_backlog, gl_document_posting.run_backlog, void_last)]
    [t.start() for t in threads]
    [t.join(60) for t in threads]
    assert errors == []
    assert _run(client, admin_headers) == 0
    for invoice in invoices[:-1]:
        assert _posted("INVOICE", invoice["id"]) == {"1110": "761.26", "4101": "-761.26"}
    # Voided first: nothing to post. Posted first: reversed.
    assert _amounts("INVOICE", invoices[-1]["id"]) == {}
    last = _row("INVOICE", invoices[-1]["id"])
    assert last is None or last.status == "REVERSED"


def test_orders_shipped_before_costs_existed_are_flagged(client, admin_headers, posting, customer, db_session):  # noqa: F811
    product = costing._product(client, admin_headers, batch=False)
    _ok(client.post("/api/v1/stock/in", headers=costing._key(admin_headers),
                    json={"product_id": product["id"], "quantity": "5"}))
    order_id = costing._ship(client, admin_headers, customer.id, product["id"], 2, 10.0)["sales_order_id"]
    row = _row("SHIPMENT", order_id)
    assert (row.status, row.cost_note) == ("EMPTY", "MISSING")
    assert row.document_number == db_session.get(SalesOrder, order_id).so_number
