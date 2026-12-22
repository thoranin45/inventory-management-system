"""GL3: trial balance, profit and loss, balance sheet, account ledger, VAT and withholding tax, and the workbook."""
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO

import pytest
from openpyxl import load_workbook
from sqlalchemy import text

from app.services import gl_report_workbook
from tests import test_payables as payables
from tests import test_payments as payments
from tests.conftest import TestingSessionLocal
from tests.test_general_ledger import _year, empty_ledger  # noqa: F401
from tests.test_gl_document_posting import (  # noqa: F401
    SETUP,
    _act,
    _ok,
    _refused,
    _row,
    _settings,
    _turn_off,
    _turn_on,
    _vat_registered,
    ledger,
    posting,
)
from tests.test_gl_manual_and_closing import ENTRIES, _manual, _save_opening, books  # noqa: F401
from tests.test_invoices import ADJ, URL, _issued, _note, customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401

REPORTS = "/api/v1/gl/reports"
D = Decimal
MARCH = {"date_from": "2027-03-01", "date_to": "2027-03-31"}
APRIL = {"date_from": "2027-04-01", "date_to": "2027-04-30"}


def _get(client, headers, name, code=200, **params):
    response = client.get(f"{REPORTS}/{name}", headers=headers, params=params)
    return _ok(response) if code == 200 else _refused(response, code)


def _balance(row, prefix) -> str:
    return str(D(row[f"{prefix}_debit"]) - D(row[f"{prefix}_credit"]))


def _by_code(report) -> dict:
    return {row["code"]: row for row in report["rows"]}


@pytest.fixture
def two_years(client, admin_headers, books):  # noqa: F811
    """The ledger starts on 1 March 2027, in the middle of a year, and goes on into 2028."""
    _ok(client.post(f"{SETUP}/default-rules", headers=admin_headers))
    _year(client, admin_headers, start="2028-01-01")
    _ok(_settings(client, admin_headers, False, date(2027, 3, 1)))
    _ok(_save_opening(client, admin_headers, books, ("1103", "900.00"), ("1120", "100.00"), ("5101", "300.00"),
                      ("4101", "-500.00"), ("3001", "-800.00")))
    _ok(_manual(client, admin_headers, books, ("1110", "107.00"), ("4101", "-100.00"), ("2110", "-7.00"),
                day="2027-03-05"), 201)
    _ok(_manual(client, admin_headers, books, ("5101", "60.00"), ("1120", "-60.00"), day="2027-03-05"), 201)
    rent = _ok(_manual(client, admin_headers, books, ("5203", "15.00"), ("1103", "-15.00"), day="2027-03-31"), 201)
    _ok(client.post(f"{ENTRIES}/{rent['id']}/reverse", headers=admin_headers,
                    json={"entry_date": "2027-04-01", "reason": "ผิดยอด"}), 201)
    _ok(_manual(client, admin_headers, books, ("5203", "25.00"), ("1103", "-25.00"), day="2027-04-01"), 201)
    _ok(_manual(client, admin_headers, books, ("1103", "50.00"), ("4102", "-50.00"), day="2028-01-10"), 201)
    return books


def test_reports_are_for_admins_and_check_the_period(client, admin_headers, warehouse_headers, two_years):
    for name in ("trial-balance", "profit-and-loss", "balance-sheet", "vat", "withholding-tax", "export"):
        assert client.get(f"{REPORTS}/{name}", headers=warehouse_headers).status_code == 403
        assert client.get(f"{REPORTS}/{name}", headers=admin_headers).status_code == 200
    for name in ("trial-balance", "profit-and-loss", "export"):
        assert _get(client, admin_headers, name, 422, date_from="2027-12-01", date_to="2028-01-31") \
            == "Choose a period inside one fiscal year"
    assert _get(client, admin_headers, "vat", date_from="2027-12-01", date_to="2028-01-31")
    for wrong in ({"date_from": "2027-03-01"}, {"date_from": "2027-03-02", "date_to": "2027-03-01"},
                  {"date_from": "2027-01-01", "date_to": "2028-01-02"}):
        assert _get(client, admin_headers, "vat", 422, **wrong)
        assert _get(client, admin_headers, "trial-balance", 422, **wrong)


def test_trial_balance(client, admin_headers, two_years):
    march = _get(client, admin_headers, "trial-balance", **MARCH)
    rows = _by_code(march)
    # Opening balances are brought forward although they are dated in the month itself.
    assert {code: (_balance(row, "brought"), row["debit"], row["credit"], _balance(row, "closing"))
            for code, row in rows.items()} == {
        "1103": ("900.00", "0.00", "15.00", "885.00"), "1110": ("0.00", "107.00", "0.00", "107.00"),
        "1120": ("100.00", "0.00", "60.00", "40.00"), "2110": ("0.00", "0.00", "7.00", "-7.00"),
        "3001": ("-800.00", "0.00", "0.00", "-800.00"), "4101": ("-500.00", "0.00", "100.00", "-600.00"),
        "5101": ("300.00", "60.00", "0.00", "360.00"), "5203": ("0.00", "15.00", "0.00", "15.00")}
    assert march["totals"] == {"brought_debit": "1300.00", "brought_credit": "1300.00", "debit": "182.00",
                               "credit": "182.00", "closing_debit": "1407.00", "closing_credit": "1407.00"}
    assert march["earlier_profit"] is None
    assert march["basis"] == {"posting_enabled": False, "opening_balances": True, "missing_documents": 0}

    april = _by_code(_get(client, admin_headers, "trial-balance", **APRIL))
    assert (_balance(april["5203"], "brought"), april["5203"]["debit"], april["5203"]["credit"],
            _balance(april["5203"], "closing")) == ("15.00", "25.00", "15.00", "25.00")

    # A new year: income and expenses start from zero and last year's profit is one line.
    january = _get(client, admin_headers, "trial-balance", date_from="2028-01-01", date_to="2028-01-31")
    assert set(_by_code(january)) == {"1103", "1110", "1120", "2110", "3001", "4102"}
    assert (january["earlier_profit"]["brought_credit"], january["earlier_profit"]["closing_credit"]) == (
        "215.00", "215.00")
    assert january["totals"]["closing_debit"] == january["totals"]["closing_credit"] == "1072.00"

    before = _get(client, admin_headers, "trial-balance", date_from="2026-05-01", date_to="2026-05-31")
    assert before["rows"] == [] and before["totals"]["closing_debit"] == "0.00"


def test_profit_and_loss(client, admin_headers, two_years):
    march = _get(client, admin_headers, "profit-and-loss", **MARCH)
    # The one group above all revenue (4000) is the total itself, so it is not listed.
    assert [(r["code"], r["level"], r["is_group"], r["period"], r["year"]) for r in march["revenue"]["rows"]] == [
        ("4100", 0, True, "100.00", "600.00"), ("4101", 1, False, "100.00", "600.00")]
    assert [(r["code"], r["period"], r["year"]) for r in march["expense"]["rows"]] == [
        ("5100", "60.00", "360.00"), ("5101", "60.00", "360.00"), ("5200", "15.00", "15.00"), ("5203", "15.00", "15.00")]
    assert march["expense"]["total"] == {"period": "75.00", "year": "375.00"}
    assert march["gross_profit"] == {"sales_code": "4100", "cost_code": "5100", "period": "40.00", "year": "240.00"}
    assert march["net_profit"] == {"period": "25.00", "year": "225.00"} and march["year_start"] == "2027-01-01"

    april = _get(client, admin_headers, "profit-and-loss", **APRIL)
    assert april["net_profit"] == {"period": "-10.00", "year": "215.00"}
    january = _get(client, admin_headers, "profit-and-loss", date_from="2028-01-01", date_to="2028-01-31")
    assert january["net_profit"] == {"period": "50.00", "year": "50.00"}


def test_gross_profit_needs_a_group_of_its_own(client, admin_headers, two_years, db_session):
    db_session.execute(text("UPDATE gl_accounts SET parent_id = (SELECT id FROM gl_accounts WHERE code = '5000') "
                            "WHERE code = '5101'"))
    db_session.commit()
    report = _get(client, admin_headers, "profit-and-loss", **MARCH)
    assert report["gross_profit"] is None and report["net_profit"]["period"] == "25.00"


def test_balance_sheet(client, admin_headers, two_years):
    def sheet(as_of):
        report = _get(client, admin_headers, "balance-sheet", as_of=as_of)
        assert report["asset"]["total"] == report["liabilities_and_equity"]
        return (report["asset"]["total"], report["liability"]["total"], report["equity"]["total"],
                report["earlier_profit"], report["current_profit"])

    assert sheet("2027-02-28") == ("0.00", "0.00", "0.00", "0.00", "0.00")
    assert sheet("2027-03-01") == ("1000.00", "0.00", "1000.00", "0.00", "200.00")
    assert sheet("2027-03-31") == ("1032.00", "7.00", "1025.00", "0.00", "225.00")
    assert sheet("2028-01-31") == ("1072.00", "7.00", "1065.00", "215.00", "50.00")
    # After the last fiscal year nothing carries into "this year".
    assert sheet("2029-01-01") == ("1072.00", "7.00", "1065.00", "265.00", "0.00")


def test_account_ledger(client, admin_headers, two_years):
    def read(code="1103", expected=200, **params):
        return _get(client, admin_headers, "ledger", expected, account_id=two_years[code], **params)

    march = read(**MARCH)
    assert (march["account"]["code"], march["brought"], march["debit"], march["credit"], march["closing"]) == (
        "1103", "900.00", "0.00", "15.00", "885.00")
    assert [(i["entry_date"], i["debit"], i["credit"], i["balance"]) for i in march["items"]] == [
        ("2027-03-31", "0.00", "15.00", "885.00")]
    year = {"date_from": "2027-01-01", "date_to": "2027-12-31"}
    assert [(i["debit"], i["credit"], i["balance"], i["reverses_entry_number"] is not None)
            for i in read(**year)["items"]] == [
        ("0.00", "15.00", "885.00", False), ("15.00", "0.00", "900.00", True), ("0.00", "25.00", "875.00", False)]
    # The balance goes on from page to page.
    page = read(**year, page=2, page_size=2)
    assert [i["balance"] for i in page["items"]] == ["875.00"]
    assert page["pagination"] == {"page": 2, "page_size": 2, "total_items": 3, "total_pages": 2}
    assert read("5101", date_from="2028-01-01", date_to="2028-01-31")["brought"] == "0.00"
    assert "not a group" in read("1100", 422)
    assert _get(client, admin_headers, "ledger", 404, account_id=999999999) == "Account not found"
    assert client.get(f"{REPORTS}/ledger", headers=admin_headers).status_code == 422


def test_reports_say_what_the_ledger_is_missing(client, admin_headers, posting, db_session, business_date,  # noqa: F811
                                                make_order):  # noqa: F811
    today = business_date.get().isoformat()

    def basis(as_of=today):
        return _get(client, admin_headers, "balance-sheet", as_of=as_of)["basis"]

    assert basis() == {"posting_enabled": True, "opening_balances": False, "missing_documents": 0}
    db_session.execute(text("UPDATE gl_accounts SET is_active = false WHERE code = '4101'"))
    db_session.commit()
    _issued(client, admin_headers, make_order())  # waits for its account
    _turn_off(db_session)
    _issued(client, admin_headers, make_order())  # never reached the ledger
    _turn_on(db_session, business_date.get())
    assert basis()["missing_documents"] == 2
    assert basis("2000-01-01")["missing_documents"] == 0


# ================================================================ tax


def _on(table, column, doc_id, day, voided=None):
    """Move a document to a month of its own, so documents of other tests stay out of the report."""
    with TestingSessionLocal() as db:
        db.execute(text(f"UPDATE {table} SET {column} = :day WHERE id = :id"), {"day": day, "id": doc_id})
        if voided:
            db.execute(text(f"UPDATE {table} SET voided_at = :at WHERE id = :id"),
                       {"at": f"{voided} 12:00+07", "id": doc_id})
        db.commit()


def _void(client, headers, base_url, doc_id):
    _ok(_act(client, headers, base_url, doc_id, "void", json={"reason": "ออกผิด"}))


def _month(client, headers, name, month):
    return _get(client, headers, name, date_from=f"2015-{month}-01", date_to=f"2015-{month}-28")


def test_vat_report(client, admin_headers, ledger, db_session, make_order, supplier):  # noqa: F811
    not_registered = _issued(client, admin_headers, make_order())
    _on("invoices", "issue_date", not_registered["id"], "2015-03-01")
    _vat_registered(db_session)
    kept, same_month, later = (_issued(client, admin_headers, make_order()) for _ in range(3))
    note = _ok(client.post(ADJ, headers=admin_headers, json=_note(kept, [(kept["items"][1]["id"], "1", "100.00")])), 201)
    note = _ok(_act(client, admin_headers, ADJ, note["id"], "issue"))
    for doc in (same_month, later):
        _void(client, admin_headers, URL, doc["id"])
    _on("invoices", "issue_date", kept["id"], "2015-03-02")
    _on("invoices", "issue_date", same_month["id"], "2015-03-03", voided="2015-03-20")
    _on("invoices", "issue_date", later["id"], "2015-03-04", voided="2015-04-02")
    _on("adjustment_notes", "issue_date", note["id"], "2015-03-05")

    items = [{"description": "ค่าบริการ", "quantity": "1", "unit_price": "100.00"}]
    bill = payables._bill(client, admin_headers, supplier, items, vat_amount="7.00", supplier_invoice_no="TX-9",
                          supplier_invoice_date="2026-01-31")
    no_vat = payables._bill(client, admin_headers, supplier, items)
    _on("supplier_bills", "bill_date", bill["id"], "2015-03-06")
    _on("supplier_bills", "bill_date", no_vat["id"], "2015-03-06")

    march = _month(client, admin_headers, "vat", "03")
    base, vat = D(kept["vat_base"]), D(kept["vat_amount"])
    assert vat > 0
    assert [(r["number"], r["status"], r["base"], r["vat"], r["refers_to"]) for r in march["sales"]["rows"]] == [
        (kept["invoice_number"], "ISSUED", str(base), str(vat), None),
        (same_month["invoice_number"], "VOID", "0.00", "0.00", None),
        (later["invoice_number"], "ISSUED", str(base), str(vat), None),
        (note["adjustment_number"], "ISSUED", f"-{note['vat_base']}", f"-{note['vat_amount']}", kept["invoice_number"])]
    output = 2 * vat - D(note["vat_amount"])
    assert march["sales"]["total"] == {"base": str(2 * base - D(note["vat_base"])), "vat": str(output)}
    (row,) = march["purchases"]["rows"]
    assert (row["number"], row["tax_invoice_number"], row["tax_invoice_date"], row["tax_id"], row["branch"],
            row["base"], row["vat"]) == (
        bill["bill_number"], "TX-9", "2026-01-31", "0105536092641", "00000", "100.00", "7.00")
    assert march["payable"] == str(output - 7) and march["not_claimable"] == {"count": 0, "vat": "0.00"}
    assert march["sales"]["in_ledger"] is None  # posting is off

    april = _month(client, admin_headers, "vat", "04")  # the void takes it back in its own month
    assert [(r["date"], r["number"], r["status"], r["vat"]) for r in april["sales"]["rows"]] == [
        ("2015-04-02", later["invoice_number"], "VOID_LATER", f"-{vat}")]
    assert april["payable"] == f"-{vat}"

    db_session.execute(text("UPDATE company_profile SET vat_registered = false"))
    db_session.commit()
    march = _month(client, admin_headers, "vat", "03")
    assert march["purchases"]["rows"] == [] and march["not_claimable"] == {"count": 1, "vat": "7.00"}


def test_vat_report_beside_the_ledger(client, admin_headers, posting, db_session, business_date, make_order,  # noqa: F811
                                      supplier):  # noqa: F811
    today = business_date.get()
    _turn_on(db_session, today.replace(day=1))
    period = {"date_from": today.replace(day=1).isoformat(), "date_to": today.isoformat()}
    before = _get(client, admin_headers, "vat", **period)
    assert before["sales"]["in_ledger"] == {"documents": "0.00", "other": "0.00"}
    _vat_registered(db_session)
    invoice, voided = (_issued(client, admin_headers, make_order()) for _ in range(2))
    _void(client, admin_headers, URL, voided["id"])
    bill = payables._bill(client, admin_headers, supplier, vat_amount="7.00", items=[
        {"description": "ค่าเช่า", "quantity": "1", "unit_price": "100.00"}])
    accounts = {a["code"]: a["id"] for a in _ok(client.get("/api/v1/gl/accounts", headers=admin_headers))}
    _ok(_manual(client, admin_headers, accounts, ("5215", "1.00"), ("2110", "-1.00"), day=today.isoformat()), 201)

    after = _get(client, admin_headers, "vat", **period)
    assert after["sales"]["in_ledger"] == {"documents": invoice["vat_amount"], "other": "1.00"}
    assert D(after["sales"]["total"]["vat"]) - D(before["sales"]["total"]["vat"]) == D(invoice["vat_amount"])
    assert after["purchases"]["in_ledger"] == {"documents": "7.00", "other": "0.00"}

    # What the bill was posted as wins over today's profile.
    db_session.execute(text("UPDATE company_profile SET vat_registered = false"))
    db_session.commit()
    rows = _get(client, admin_headers, "vat", **period)["purchases"]["rows"]
    assert bill["bill_number"] in [r["number"] for r in rows]
    # Part of a month, or a month from before the ledger, is not compared.
    last_month = today.replace(day=1) - timedelta(days=1)
    for wrong in ((last_month.replace(day=1), last_month), (today.replace(day=2), today.replace(day=28))):
        shown = _get(client, admin_headers, "vat", date_from=wrong[0].isoformat(), date_to=wrong[1].isoformat())
        assert shown["sales"]["in_ledger"] is None and shown["purchases"]["in_ledger"] is None


def test_withholding_tax_report(client, admin_headers, ledger, make_order, customer, supplier):  # noqa: F811
    items = [{"description": "ค่าบริการ", "quantity": "1", "unit_price": "100.00"}]
    person = payables._supplier(client, admin_headers, tax_id="1101700230708")
    nobody = payables._supplier(client, admin_headers)

    def pay(who, day, voided=None, certificate=None):
        bill = payables._bill(client, admin_headers, who, items, vat_amount="7.00")
        voucher = _ok(payables._pay(client, admin_headers, who, [
            {"supplier_bill_id": bill["id"], "amount": "104.00", "wht_amount": "3.00",
             "wht_certificate_no": certificate}]), 201)
        if voided:
            _void(client, admin_headers, payables.PV, voucher["id"])
        _on("payment_vouchers", "paid_date", voucher["id"], day, voided)
        return voucher["voucher_number"], bill["bill_number"]

    company = pay(supplier, "2015-05-02", certificate="PW-1")
    pay(supplier, "2015-05-03", voided="2015-05-04")
    later = pay(person, "2015-05-05", voided="2015-06-01")
    unknown = pay(nobody, "2015-05-06")
    invoice = _issued(client, admin_headers, make_order())
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "400.00", {"wht_amount": "12.00"})])
    _on("payment_receipts", "received_date", receipt["id"], "2015-05-07")

    may = _month(client, admin_headers, "withholding-tax", "05")
    assert [((r["number"], r["document"]), r["form"], r["base"], r["wht"], r["certificate"])
            for r in may["paid"]["rows"]] == [
        (company, "PND53", "100.00", "3.00", "PW-1"), (later, "PND3", "100.00", "3.00", None),
        (unknown, None, "100.00", "3.00", None)]
    assert may["paid"]["total"] == {"base": "300.00", "wht": "9.00"}
    one = {"base": "100.00", "wht": "3.00"}
    assert may["paid"]["forms"] == {"PND3": one, "PND53": one, "UNKNOWN": one}
    (row,) = may["received"]["rows"]
    assert (row["number"], row["party"], row["document"], row["base"], row["wht"]) == (
        receipt["receipt_number"], customer.customer_name, invoice["invoice_number"], "412.00", "12.00")
    june = _month(client, admin_headers, "withholding-tax", "06")
    assert [(r["number"], r["status"], r["wht"]) for r in june["paid"]["rows"]] == [(later[0], "VOID_LATER", "-3.00")]


# ================================================================ workbook


def _cells(ws) -> list[list]:
    return [list(row) for row in ws.iter_rows(values_only=True)]


def test_workbook_holds_every_report(client, admin_headers, two_years, monkeypatch):
    _ok(_manual(client, admin_headers, two_years, ("5203", "1.00"), ("1103", "-1.00"), day="2027-03-31",
                description="=1+1"), 201)

    def export(lang, **period):
        response = client.get(f"{REPORTS}/export", headers=admin_headers, params={**period, "lang": lang})
        assert response.status_code == 200, response.text
        return response.headers["content-disposition"], load_workbook(BytesIO(response.content))

    name, book = export("en", **MARCH)
    assert "accounting_reports_2027-03.xlsx" in name
    assert book.sheetnames == ["Cover", "Trial balance", "Profit and loss", "Balance sheet", "General ledger",
                               "Sales VAT", "Purchase VAT", "Withholding tax"]
    cover = [row[0] for row in _cells(book["Cover"])]
    assert "These figures have not been checked by an accountant." in cover
    assert any("posting is off" in (line or "") for line in cover)
    assert _cells(book["Trial balance"])[-1] == [None, "Total", 1300, 1300, 183, 183, 1407, 1407]
    profit = {row[1]: row[2:4] for row in _cells(book["Profit and loss"])}
    assert (profit["Total revenue"], profit["Gross profit"], profit["Net profit"]) == ([100, 600], [40, 240], [24, 224])
    sheet = {row[1]: row[2] for row in _cells(book["Balance sheet"])}
    assert (sheet["Total assets"], sheet["Liabilities and equity"], sheet["Profit of this year"]) == (1031, 1031, 224)
    lines = [row for row in _cells(book["General ledger"]) if row[0] == "1103"]
    assert [(row[5], row[8], row[9]) for row in lines] == [
        ("Brought forward", None, 900), ("ค่าเช่าเดือนมกราคม", 15, 885), ("=1+1", 1, 884)]
    formula_like = next(c for row in book["General ledger"].iter_rows() for c in row if c.value == "=1+1")
    assert formula_like.data_type == "s"

    _, book = export("th", date_from="2028-01-01", date_to="2028-01-31")
    assert book.sheetnames[1:4] == ["งบทดลอง", "งบกำไรขาดทุน", "งบดุล"]
    earlier = next(row for row in _cells(book["งบทดลอง"]) if row[1] == "กำไร(ขาดทุน)ของปีก่อน ๆ")
    assert (earlier[3], earlier[7]) == (214, 214)

    _, book = export("th", **APRIL)
    texts = [row[5] for row in _cells(book["บัญชีแยกประเภท"])]
    assert any(text.startswith("กลับรายการของ JV-") and text.endswith(": ผิดยอด") for text in texts)
    assert not any("Reversal of" in text for text in texts)

    monkeypatch.setattr(gl_report_workbook, "MAX_LINES", 3)
    assert _get(client, admin_headers, "export", 422, **MARCH) == "Export too large (4 rows > 3); narrow the filters and retry"
