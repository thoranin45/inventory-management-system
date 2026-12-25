"""GL2: entries made by hand, opening balances, closing periods and posting on another date."""
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select, text

from app.models import AccountingPeriod, AuditLog, GlPosting, JournalEntry, User
from app.services import gl_document_lines
from app.services.gl_document_lines import SOURCES
from app.services.gl_opening_suggestion import _in_force
from app.services.gl_period_service import close_period_service
from app.services.gl_posting_service import Posting, post_entry
from tests import test_costing as costing
from tests import test_payables as payables
from tests import test_payments as payments
from tests.conftest import TestingSessionLocal
from tests.test_general_ledger import _chart, _year, empty_ledger  # noqa: F401
from tests.test_gl_document_posting import (  # noqa: F401
    SETUP,
    _act,
    _ok,
    _posted,
    _refused,
    _row,
    _run,
    _settings,
    _turn_off,
    _turn_on,
    ledger,
)
from tests.test_invoices import ADJ, URL, _issued, _note, customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401

GL = "/api/v1/gl"
ENTRIES = f"{GL}/journal-entries"
OPENING = f"{GL}/opening-balances"


@pytest.fixture
def books(client, admin_headers):
    """The template chart and 2027, with posting off: account code -> id."""
    _ok(client.post(f"{GL}/accounts/template", headers=admin_headers, json={"template": "thai_sme"}), 201)
    _year(client, admin_headers)
    return {a["code"]: a["id"] for a in _chart(client, admin_headers)}


def _lines(books, *lines):
    """(code, amount, extra...): above zero a debit, below zero a credit."""
    return [{"account_id": books[code], "debit" if Decimal(amount) > 0 else "credit": amount.lstrip("-"),
             **(extra[0] if extra else {})} for code, amount, *extra in lines]


def _manual(client, headers, books, *lines, day="2027-01-31", key=None, **extra):
    lines = lines or (("5203", "15000.00"), ("1103", "-15000.00"))
    return client.post(ENTRIES, headers={**headers, "Idempotency-Key": key or uuid4().hex}, json={
        "entry_date": day, "description": "ค่าเช่าเดือนมกราคม", "lines": _lines(books, *lines), **extra})


def _save_opening(client, headers, books, *lines, replaces=None):
    lines = lines or (("1103", "500000.00"), ("3001", "-500000.00"))
    return client.put(OPENING, headers=headers, json={"replaces_entry_id": replaces, "lines": _lines(books, *lines)})


def _balances() -> dict[str, str]:
    """Account code -> balance over every posted entry."""
    with TestingSessionLocal() as db:
        return {code: str(amount) for code, amount in db.execute(text(
            "SELECT a.code, sum(l.debit - l.credit) FROM journal_lines l JOIN gl_accounts a ON a.id = l.account_id "
            "GROUP BY a.code HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.code"))}


def _last_audit(action) -> str:
    with TestingSessionLocal() as db:
        return db.execute(select(AuditLog.description).where(AuditLog.action == action)
                          .order_by(AuditLog.id.desc())).scalars().first()


# ================================================================ manual entries


def test_a_manual_entry_is_posted_once_per_request(client, admin_headers, warehouse_headers, books, customer):  # noqa: F811
    lines = (("1110", "107.00", {"customer_id": customer.id, "description": "ลูกหนี้"}), ("4102", "-107.00"))
    assert _manual(client, warehouse_headers, books).status_code == 403
    entry = _ok(_manual(client, admin_headers, books, *lines, key="jv-key-1"), 201)
    assert (entry["source_type"], entry["source_id"], entry["total"]) == ("MANUAL", None, "107.00")
    assert entry["entry_number"].startswith("JV-2027-")
    assert [(li["account_code"], li["debit"], li["credit"], li["customer_name"]) for li in entry["lines"]] == [
        ("1110", "107.00", "0.00", customer.customer_name), ("4102", "0.00", "107.00", None)]
    assert _last_audit("POST_JOURNAL_ENTRY").startswith(f"{entry['entry_number']} dated 2027-01-31, total 107.00")

    assert _ok(_manual(client, admin_headers, books, *lines, key="jv-key-1"), 201)["id"] == entry["id"]
    assert _refused(_manual(client, admin_headers, books, key="jv-key-1"), 409)
    found = client.get(ENTRIES, headers=admin_headers, params={"source_type": "MANUAL"}).json()["data"]["items"]
    assert [e["id"] for e in found] == [entry["id"]]


def test_the_same_request_at_once_posts_one_entry(client, admin_headers, books):
    with ThreadPoolExecutor(4) as pool:
        ids = {_ok(r, 201)["id"] for r in pool.map(
            lambda _: _manual(client, admin_headers, books, key="jv-same"), range(4))}
    assert len(ids) == 1


def test_a_wrong_manual_entry_is_refused(client, admin_headers, books):
    def refused(*lines, code=422, **extra):
        return _refused(_manual(client, admin_headers, books, *lines, **extra), code)

    assert "does not balance" in refused(("5203", "10.00"), ("1103", "-9.99"))
    assert "is a group" in refused(("5200", "10.00"), ("1103", "-10.00"))
    assert refused(("5203", "10.00", {"supplier_id": 999999999}), ("1103", "-10.00")) == "Line 1: Supplier not found"
    assert refused(("5203", "10.00", {"supplier_id": 1, "customer_id": 1}), ("1103", "-10.00"))
    assert refused(("5203", "10.001"), ("1103", "-10.001"))
    assert refused(("5203", "10.00"))
    assert refused(description="   ")
    assert "No fiscal year" in refused(day="2028-01-01", code=409)
    assert client.post(ENTRIES, headers=admin_headers, json={}).status_code == 422
    assert _balances() == {}


def test_a_manual_entry_is_reversed_once(client, admin_headers, books, db_session, admin_user):
    entry = _ok(_manual(client, admin_headers, books), 201)

    def reverse(entry_id=entry["id"], day="2027-02-01", reason="ลงผิดบัญชี"):
        return client.post(f"{ENTRIES}/{entry_id}/reverse", headers=admin_headers,
                           json={"entry_date": day, "reason": reason})

    assert _refused(reverse(reason=" "), 422)
    assert "before the entry" in _refused(reverse(day="2027-01-30"), 422)
    reversal = _ok(reverse(), 201)
    assert (reversal["reverses_entry_number"], reversal["entry_date"]) == (entry["entry_number"], "2027-02-01")
    assert reversal["description"] == f"Reversal of {entry['entry_number']}: ลงผิดบัญชี"
    assert _balances() == {}
    assert "already reversed" in _refused(reverse(), 409)
    assert "itself a reversal" in _refused(reverse(reversal["id"]), 409)
    assert _refused(reverse(999999999), 404)

    document = post_entry(db_session, entry_date=date(2027, 1, 5), description="INV", source_type="INVOICE", source_id=1,
                          user=db_session.get(User, admin_user.id),
                          lines=[Posting(books["1110"], debit=Decimal(5)), Posting(books["4101"], credit=Decimal(5))])
    db_session.commit()
    assert "void the document" in _refused(reverse(document.id), 409)


# ================================================================ opening balances


def test_opening_balances_are_replaced_as_a_whole(client, admin_headers, warehouse_headers, books):
    assert client.get(OPENING, headers=warehouse_headers).status_code == 403
    assert "start date" in _refused(_save_opening(client, admin_headers, books), 422)
    _ok(_settings(client, admin_headers, False, date(2027, 1, 1)))
    assert _ok(client.get(OPENING, headers=admin_headers)) == {"start_date": "2027-01-01", "entry": None}

    first = _ok(_save_opening(client, admin_headers, books))["entry"]
    assert (first["source_type"], first["entry_date"], first["total"]) == ("OPENING_BALANCE", "2027-01-01", "500000.00")
    assert _ok(client.get(SETUP, headers=admin_headers))["start_date_lock"] == "OPENING_BALANCES"
    assert "opening balances" in _refused(_settings(client, admin_headers, False, date(2027, 2, 1)), 409)

    # Someone who has not seen the first ones can't replace them; neither can a repeated request.
    new = (("1103", "450000.00"), ("1101", "50000.00"), ("3001", "-500000.00"))
    assert "changed since" in _refused(_save_opening(client, admin_headers, books, *new), 409)
    second = _ok(_save_opening(client, admin_headers, books, *new, replaces=first["id"]))["entry"]
    assert "changed since" in _refused(_save_opening(client, admin_headers, books, *new, replaces=first["id"]), 409)
    assert _balances() == {"1101": "50000.00", "1103": "450000.00", "3001": "-500000.00"}
    assert _last_audit("SAVE_OPENING_BALANCES").endswith(f"3 lines, total 500000.00; replaces {first['entry_number']}")

    # A refused replacement leaves the ones in use as they were.
    assert _refused(_save_opening(client, admin_headers, books, ("1103", "1.00"), ("3001", "-2.00"),
                                  replaces=second["id"]), 422)
    assert _ok(client.get(OPENING, headers=admin_headers))["entry"]["id"] == second["id"]

    assert _refused(client.delete(f"{OPENING}/{first['id']}", headers=admin_headers), 409)
    # An id that never was one is "not found", also while there are opening balances.
    assert _refused(client.delete(f"{OPENING}/2147483647", headers=admin_headers), 404)
    assert _ok(client.delete(f"{OPENING}/{second['id']}", headers=admin_headers))["entry"] is None
    assert _refused(client.delete(f"{OPENING}/{second['id']}", headers=admin_headers), 404)
    assert _balances() == {}
    assert _ok(_settings(client, admin_headers, False, date(2027, 2, 1)))["start_date_lock"] is None


def test_nothing_in_effect_is_dated_before_the_opening_balances(client, admin_headers, books):
    _ok(_settings(client, admin_headers, False, date(2027, 3, 1)))
    early = _ok(_manual(client, admin_headers, books), 201)
    assert _refused(_save_opening(client, admin_headers, books), 409).startswith(f"{early['entry_number']} is dated")
    _ok(client.post(f"{ENTRIES}/{early['id']}/reverse", headers=admin_headers,
                    json={"entry_date": "2027-01-31", "reason": "รวมในยอดยกมา"}), 201)
    _ok(_save_opening(client, admin_headers, books))
    assert "before the opening balances" in _refused(_manual(client, admin_headers, books, day="2027-02-28"), 409)
    _ok(_manual(client, admin_headers, books, day="2027-03-01"), 201)


def _suggestion(client, headers) -> tuple[dict, dict]:
    """The answer, and its lines as {(role, party id): balance}."""
    data = _ok(client.get(f"{OPENING}/suggestion", headers=headers))
    return data, {(li["role"], li["customer_id"] or li["supplier_id"]): Decimal(li["debit"]) - Decimal(li["credit"])
                  for li in data["lines"]}


def _from_documents(start) -> dict:
    """The same balances, added up from what GL1 would have posted for each document before ``start``."""
    totals = defaultdict(Decimal)
    with TestingSessionLocal() as db:
        for source_type in ("INVOICE", "ADJUSTMENT_NOTE", "PAYMENT_RECEIPT", "GOODS_RECEIPT", "SUPPLIER_BILL",
                            "PAYMENT_VOUCHER", "COUNTER_REFUND"):
            for source_id in db.execute(select(SOURCES[source_type].model.id).where(
                    _in_force(source_type, start))).scalars():
                for line in gl_document_lines.build(db, source_type, source_id).lines.result():
                    if line["role"] in ("TRADE_RECEIVABLE", "TRADE_PAYABLE", "GOODS_NOT_INVOICED"):
                        key = line["role"], line["customer_id"] or line["supplier_id"]
                        totals[key] += Decimal(line["debit"]) - Decimal(line["credit"])
    return {key: amount for key, amount in totals.items() if amount}


def test_suggested_opening_balances_are_what_the_documents_left(client, admin_headers, ledger, db_session,  # noqa: F811
                                                                business_date, make_order, customer, supplier):  # noqa: F811
    assert "start date" in _refused(client.get(f"{OPENING}/suggestion", headers=admin_headers), 422)
    # Before the ledger starts: an invoice partly paid and reduced, another voided at once, one to void later.
    invoice = _issued(client, admin_headers, make_order())
    payments._paid(client, admin_headers, customer.id, [(invoice["id"], "100.00")])
    line = client.get(f"{URL}/{invoice['id']}", headers=admin_headers).json()["data"]["items"][1]
    note = _ok(client.post(ADJ, json=_note(invoice, [(line["id"], "1", "250.00")]), headers=admin_headers), 201)
    _ok(_act(client, admin_headers, ADJ, note["id"], "issue"))
    gone = _issued(client, admin_headers, make_order())
    _ok(_act(client, admin_headers, URL, gone["id"], "void", json={"reason": "ผิด"}))
    later = _issued(client, admin_headers, make_order())
    # 10 ordered at 12.50, 6 received, 4 billed at 13.00 plus freight, 20.00 of it paid.
    product = costing._product(client, admin_headers, batch=False)
    po = payables._po(client, admin_headers, supplier, [(product, "10", "12.50")], ["6"])
    po_line = payables._po_lines(client, admin_headers, po["id"])[0]["purchase_order_item_id"]
    bill = payables._bill(client, admin_headers, supplier, purchase_order_id=po["id"], items=[
        {"purchase_order_item_id": po_line, "quantity": "4", "unit_price": "13.00"},
        {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "30.00"}])
    _ok(payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "19.00", "wht_amount": "1.00"}]), 201)

    today = business_date.get()
    if (today + timedelta(days=1)).year != today.year:
        _year(client, admin_headers, start=f"{today.year + 1}-01-01")
    start = today + timedelta(days=1)
    _turn_on(db_session, start)
    data, before = _suggestion(client, admin_headers)
    assert (data["started"], data["inventory_exact"]) == (False, False)
    owed = Decimal("761.26") * 2 - 100 - Decimal(_ok(client.get(f"{ADJ}/{note['id']}", headers=admin_headers))["grand_total"])
    assert before["TRADE_RECEIVABLE", customer.id] == owed
    assert before["TRADE_PAYABLE", supplier["id"]] == Decimal("-62.00")
    assert before["GOODS_NOT_INVOICED", supplier["id"]] == Decimal("-25.00")
    parties = {key: amount for key, amount in before.items() if key[0] != "INVENTORY"}
    assert parties == _from_documents(start)
    named = {li["customer_name"] for li in data["lines"] if li["customer_id"] == customer.id}
    assert named == {customer.customer_name}

    # What happens from the start date on is posted, and does not change where the ledger started.
    business_date(start)
    payments._paid(client, admin_headers, customer.id, [(invoice["id"], "50.00")])
    _ok(_act(client, admin_headers, URL, later["id"], "void", json={"reason": "ผิด"}))
    # The database stamps the void with the real clock; the test's calendar is a day ahead.
    db_session.execute(text("UPDATE invoices SET voided_at = voided_at + interval '1 day' WHERE id = :id"),
                       {"id": later["id"]})
    db_session.commit()
    _issued(client, admin_headers, make_order())
    payables._bill(client, admin_headers, supplier, purchase_order_id=po["id"], items=[
        {"purchase_order_item_id": po_line, "quantity": "2", "unit_price": "12.50"}])
    data, after = _suggestion(client, admin_headers)
    assert {key: amount for key, amount in after.items() if key[0] != "INVENTORY"} == parties
    assert (data["started"], data["inventory_exact"]) == (True, True)


def test_suggested_inventory_leaves_out_what_was_posted_since(client, admin_headers, ledger, db_session,  # noqa: F811
                                                              business_date, customer):  # noqa: F811
    product = costing._product(client, admin_headers, batch=False)
    costing._receive(client, admin_headers, product, "10", "12.50")
    # Everything so far counts as before the start: mark it handled, then start today.
    receipt_id = db_session.execute(text("SELECT max(id) FROM purchase_order_receipts")).scalar()
    db_session.execute(text("INSERT INTO gl_postings (source_type, source_id, description, entry_date, lines, status) "
                            "VALUES ('GOODS_RECEIPT', :id, '-', :day, '[]', 'EMPTY')"),
                       {"id": receipt_id, "day": business_date.get()})
    db_session.commit()
    _turn_on(db_session, business_date.get())
    data, before = _suggestion(client, admin_headers)
    assert data["inventory_exact"] is True

    costing._receive(client, admin_headers, product, "4", "12.50")
    costing._ship(client, admin_headers, customer.id, product["id"], 3, 50.0)
    data, after = _suggestion(client, admin_headers)
    assert after.get(("INVENTORY", None)) == before.get(("INVENTORY", None))
    # A document the ledger has not caught up with makes it a guess.
    _turn_off(db_session)
    costing._receive(client, admin_headers, product, "1", "12.50")
    assert _suggestion(client, admin_headers)[0]["inventory_exact"] is False
    _turn_on(db_session, business_date.get())
    assert _suggestion(client, admin_headers)[0]["inventory_exact"] is False
    _run(client, admin_headers)
    data, after = _suggestion(client, admin_headers)
    assert data["inventory_exact"] is True
    assert after.get(("INVENTORY", None)) == before.get(("INVENTORY", None))


# ================================================================ closing


def _periods(client, headers) -> dict[str, dict]:
    """Month ('2027-01') -> its period."""
    years = _ok(client.get(f"{GL}/fiscal-years", headers=headers))
    return {p["start_date"][:7]: p for year in years for p in year["periods"]}


def _period_url(client, headers, month, action):
    return f"{GL}/periods/{_periods(client, headers)[month]['id']}/{action}"


def _close(client, headers, month):
    return client.post(_period_url(client, headers, month, "close"), headers=headers)


def _reopen(client, headers, month, reason="แก้รายการ"):
    return client.post(_period_url(client, headers, month, "reopen"), headers=headers, json={"reason": reason})


def _closed(client, headers) -> list[str]:
    return sorted(month for month, p in _periods(client, headers).items() if p["status"] == "CLOSED")


def _codes(findings) -> dict[str, int]:
    return {f["code"]: f["count"] for f in findings}


def test_periods_close_and_reopen_in_order(client, admin_headers, warehouse_headers, books, business_date):
    business_date(date(2027, 3, 31))
    assert client.post(_period_url(client, admin_headers, "2027-01", "close"), headers=warehouse_headers
                       ).status_code == 403
    check = _ok(client.get(_period_url(client, admin_headers, "2027-03", "close-check"), headers=admin_headers))
    assert [p["start_date"] for p in check["periods"]] == ["2027-01-01", "2027-02-01", "2027-03-01"]
    assert _codes(check["problems"]) == {"NOT_ENDED": 1}
    assert _codes(check["warnings"]) == {"POSTING_OFF": 1}
    assert "NOT_ENDED (1)" in _refused(_close(client, admin_headers, "2027-03"), 409)

    _ok(_manual(client, admin_headers, books), 201)
    closed = _ok(_close(client, admin_headers, "2027-02"))
    assert [p["end_date"] for p in closed["periods"]] == ["2027-01-31", "2027-02-28"]
    assert _closed(client, admin_headers) == ["2027-01", "2027-02"]
    assert _last_audit("CLOSE_PERIOD") == "2027-01-01 to 2027-02-28, 2 periods"
    assert "already closed" in _refused(_close(client, admin_headers, "2027-01"), 409)
    assert "is closed" in _refused(_manual(client, admin_headers, books), 409)
    _ok(_manual(client, admin_headers, books, day="2027-03-01"), 201)
    assert "before a closed period" in _year(client, admin_headers, start="2026-01-01", expected=409)

    assert "already open" in _refused(_reopen(client, admin_headers, "2027-03"), 409)
    assert _refused(_reopen(client, admin_headers, "2027-01", reason="  "), 422)
    reopened = _ok(_reopen(client, admin_headers, "2027-01"))
    assert len(reopened["periods"]) == 2 and _closed(client, admin_headers) == []
    assert _last_audit("REOPEN_PERIOD") == "2027-01-01 to 2027-02-28, 2 periods. Reason: แก้รายการ"
    _ok(_manual(client, admin_headers, books), 201)
    assert client.post(f"{GL}/periods/999999999/close", headers=admin_headers).status_code == 404


@pytest.fixture
def january(ledger, client, admin_headers, db_session, business_date):  # noqa: F811
    """Posting on from 1 January of next year; today is 5 January."""
    year = business_date.get().year + 1
    _year(client, admin_headers, start=f"{year}-01-01")
    business_date(date(year, 1, 5))
    _turn_on(db_session, date(year, 1, 1))
    return year


def test_a_period_waits_for_its_documents(client, admin_headers, january, db_session, business_date, make_order):  # noqa: F811
    first, last = f"{january}-01", f"{january}-02"
    posted = _issued(client, admin_headers, make_order())
    db_session.execute(text("UPDATE gl_accounts SET is_active = false WHERE code = '4101'"))
    db_session.commit()
    waiting = _issued(client, admin_headers, make_order())
    assert _row("INVOICE", waiting["id"]).problem == "ACCOUNT_OFF"
    _turn_off(db_session)
    missed = _issued(client, admin_headers, make_order())
    _turn_on(db_session, date(january, 1, 1))
    business_date(date(january, 2, 3))

    def check(month):
        return _ok(client.get(_period_url(client, admin_headers, month, "close-check"), headers=admin_headers))

    # Periods before the ledger starts have nothing waiting.
    old = check(f"{january - 1}-12")
    assert (old["problems"], len(old["periods"])) == ([], 12)
    found = check(first)
    assert _codes(found["problems"]) == {"WAITING": 1, "NOT_RECORDED": 1}
    assert _codes(found["warnings"]) == {"NO_OPENING_BALANCES": 1}
    assert _refused(_close(client, admin_headers, first), 409).endswith("WAITING (1), NOT_RECORDED (1)")
    assert _codes(check(last)["problems"]) == {"NOT_ENDED": 1, "WAITING": 1, "NOT_RECORDED": 1}

    db_session.execute(text("UPDATE gl_accounts SET is_active = true WHERE code = '4101'"))
    db_session.commit()
    assert _run(client, admin_headers) == 2
    assert _row("INVOICE", missed["id"]).status == "POSTED"
    assert len(_ok(_close(client, admin_headers, first))["periods"]) == 13

    # A void after the close is dated today, in the open period; the closed one keeps its figures.
    _ok(_act(client, admin_headers, URL, posted["id"], "void", json={"reason": "ผิด"}))
    row = _row("INVOICE", posted["id"])
    assert (row.status, row.void_date) == ("REVERSED", date(january, 2, 3))


def test_a_document_of_a_closed_period_is_posted_on_another_date(client, admin_headers, january, db_session,
                                                                 business_date, customer, make_order):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    business_date(date(january, 2, 10))
    _ok(_close(client, admin_headers, f"{january}-01"))
    # Recorded late, for money received in January.
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "100.00")],
                             received_date=f"{january}-01-20")
    row = _row("PAYMENT_RECEIPT", receipt["id"])
    assert (row.status, row.problem) == ("WAITING", "PERIOD_CLOSED")

    def move(posting_id, day):
        return client.post(f"{GL}/postings/{posting_id}/move", headers=admin_headers, json={"entry_date": day})

    for day in (f"{january}-01-20", f"{january}-02-11"):
        assert "Choose a date" in _refused(move(row.id, day), 422)
    assert "is closed" in _refused(move(row.id, f"{january}-01-31"), 409)
    assert _row("PAYMENT_RECEIPT", receipt["id"]).entry_date == date(january, 1, 20)  # nothing changed
    moved = _ok(move(row.id, f"{january}-02-01"))
    assert (moved["status"], moved["entry_date"], moved["problem"]) == ("POSTED", f"{january}-02-01", None)
    assert _posted("PAYMENT_RECEIPT", receipt["id"]) == {"1103": "100.00", "1110": "-100.00"}
    assert _last_audit("MOVE_DOCUMENT_POSTING").endswith(f"{january}-01-20 -> {january}-02-01")
    assert "Only a document" in _refused(move(row.id, f"{january}-02-02"), 409)
    assert _refused(move(999999999, f"{january}-02-02"), 404)

    # A void that waits because its day is in a closed period moves the same way; the entry stays.
    db_session.execute(text("UPDATE gl_postings SET status = 'REVERSE_WAITING', problem = 'PERIOD_CLOSED', "
                            "void_date = :day, void_reason = 'ผิด' WHERE id = :id"),
                       {"id": _row("INVOICE", invoice["id"]).id, "day": date(january, 1, 6)})
    db_session.commit()
    moved = _ok(move(_row("INVOICE", invoice["id"]).id, f"{january}-02-10"))
    assert (moved["status"], moved["entry_date"]) == ("REVERSED", f"{january}-01-05")
    assert _row("INVOICE", invoice["id"]).void_date == date(january, 2, 10)


def test_closing_waits_for_a_posting_in_progress(client, admin_headers, books, business_date, admin_user):
    """An entry being posted when the period closes is either in the closed period or refused, never lost."""
    business_date(date(2027, 2, 1))
    january_id = _periods(client, admin_headers)["2027-01"]["id"]
    closed = threading.Event()

    def close():
        with TestingSessionLocal() as db:
            close_period_service(db, january_id, db.get(User, admin_user.id))
        closed.set()

    with TestingSessionLocal() as db:
        post_entry(db, entry_date=date(2027, 1, 31), description="ค่าเช่า", source_type="MANUAL", source_id=None,
                   user=db.get(User, admin_user.id),
                   lines=[Posting(books["5203"], debit=Decimal(5)), Posting(books["1103"], credit=Decimal(5))])
        thread = threading.Thread(target=close)
        thread.start()
        assert not closed.wait(0.5)
        db.commit()
        thread.join(10)
    assert closed.is_set()
    with TestingSessionLocal() as db:
        assert db.get(AccountingPeriod, january_id).status == "CLOSED"
        assert db.execute(select(JournalEntry.period_id)).scalars().all() == [january_id]
        assert db.execute(select(GlPosting.id)).first() is None
