"""I6: bank accounts, statement imports, and matching each transaction with its document."""
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from itertools import count
from uuid import uuid4

import pytest
from openpyxl import Workbook
from sqlalchemy import func, select, text

from app.core import batch_eligibility
from app.models import AuditLog, BankAccount, BankTransaction, PaymentReceipt
from app.services.gl_posting_service import Posting, post_entry
from tests import test_payables as payables
from tests import test_payments as payments
from tests.conftest import TestingSessionLocal
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_gl_document_posting import _ok
from tests.test_gl_manual_and_closing import ENTRIES, _manual, books  # noqa: F401
from tests.test_invoices import _issued, customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401

URL = "/api/v1/bank"
HEADER = "วันที่,เวลา,รายการ,ถอนเงิน,ฝากเงิน,คงเหลือ"
_amounts = count(1)


@pytest.fixture(autouse=True)
def clean_bank():
    yield
    with TestingSessionLocal() as db:
        db.execute(text("TRUNCATE bank_transactions, bank_statements, bank_accounts"))
        db.commit()


@pytest.fixture
def account(client, admin_headers) -> dict:
    return _account(client, admin_headers)


def _account(client, headers, **extra) -> dict:
    return _ok(client.post(f"{URL}/accounts", headers=headers, json={
        "name": f"กสิกร {uuid4().hex[:6]}", "number_tail": "1234", **extra}), 201)


def _amount() -> str:
    """An amount no other document in the test database has."""
    return f"{4000 + next(_amounts)}.37"


def _day(ago: int = 0):
    return batch_eligibility.business_today() - timedelta(days=ago)


def _file(*rows, start="100000.00", header=HEADER) -> bytes:
    """rows: (days ago, text, signed amount), oldest first, with a running balance."""
    balance, lines = Decimal(start), [header]
    for ago, words, amount in rows:
        value = Decimal(amount)
        balance += value
        lines.append(f"{_day(ago):%d/%m/%Y},09:15,{words},{-value if value < 0 else ''},{value if value > 0 else ''},"
                     f"{balance}")
    return "\n".join(lines).encode("utf-8-sig")


def _send(client, headers, account, content, preview=False, name="statement.csv", layout=None):
    return client.post(f"{URL}/accounts/{account['id']}/statements{'/preview' if preview else ''}", headers=headers,
                       files={"file": (name, content, "text/csv")}, data={"layout": layout} if layout else {})


def _imported(client, headers, account, *rows, **kwargs) -> dict:
    return _ok(_send(client, headers, account, _file(*rows, **kwargs)), 201)


def _transactions(client, headers, **params) -> dict:
    return _ok(client.get(f"{URL}/transactions", headers=headers, params={"page_size": 100, **params}))


def _one(client, headers, account, *row) -> dict:
    """Import one row and return it as the page sees it."""
    _imported(client, headers, account, row)
    return _transactions(client, headers, bank_account_id=account["id"])["items"][0]


def _get(client, headers, transaction) -> dict:
    return _ok(client.get(f"{URL}/transactions/{transaction['id']}", headers=headers))


def _act(client, headers, transaction, action, **body):
    return client.post(f"{URL}/transactions/{transaction['id']}/{action}", headers=headers, json=body)


def _refused(response, code: int, words: str):
    assert response.status_code == code, response.text
    assert words in response.json()["message"], response.text


def _bill(client, headers, supplier, amount: str, **extra) -> dict:  # noqa: F811
    return payables._bill(client, headers, supplier, [
        {"description": "ค่าขนส่ง", "quantity": "1", "unit_price": amount}], **extra)


def _voucher(client, headers, supplier, amount: str, **extra) -> dict:  # noqa: F811
    bill = _bill(client, headers, supplier, amount)
    return _ok(payables._pay(client, headers, supplier, [{"supplier_bill_id": bill["id"], "amount": amount}],
                             **extra), 201)


def _actions(db_session, transaction) -> list[str]:
    return list(db_session.execute(select(AuditLog.action).where(
        AuditLog.table_name == "bank_transactions", AuditLog.record_id == transaction["id"])
        .order_by(AuditLog.id)).scalars())


# ================================================================ accounts


def test_accounts_keep_only_the_last_digits(client, admin_headers, warehouse_headers, books):  # noqa: F811
    account = _account(client, admin_headers, gl_account_id=books["1103"])
    assert account["gl_account_code"] == "1103" and account["number_tail"] == "1234"
    assert (account["open_count"], account["has_layout"], account["last_day"]) == (0, False, None)
    url = f"{URL}/accounts/{account['id']}"
    changed = _ok(client.put(url, headers=admin_headers, json={"name": "SCB", "is_active": False}))
    assert (changed["name"], changed["number_tail"], changed["gl_account_id"], changed["is_active"]) == (
        "SCB", None, None, False)
    other = _account(client, admin_headers)
    _refused(client.put(f"{URL}/accounts/{other['id']}", headers=admin_headers, json={"name": "SCB"}), 409,
             "already has this name")
    for bad in ({"name": "x", "number_tail": "1234567890"}, {"name": " "}, {"name": "x", "secret": 1}):
        assert client.post(f"{URL}/accounts", headers=admin_headers, json=bad).status_code == 422
    _refused(client.post(f"{URL}/accounts", headers=admin_headers, json={
        "name": "x", "gl_account_id": books["4102"]}), 422, "cash or bank account")
    _refused(client.put(f"{URL}/accounts/999999", headers=admin_headers, json={"name": "x"}), 404, "not found")
    assert client.get(f"{URL}/accounts", headers=warehouse_headers).status_code == 403
    # An account that is turned off takes no more files.
    _refused(_send(client, admin_headers, account, _file((0, "x", "1.00"))), 409, "turned off")


# ================================================================ preview and import


def test_preview_says_what_an_import_would_do_and_saves_nothing(client, admin_headers, account, db_session):
    content = _file((3, "รับโอนเงิน", "1070.00"), (2, "โอนเงิน", "-500.50"), (2, "ค่าธรรมเนียม", "-10.00"))
    preview = _ok(_send(client, admin_headers, account, content, preview=True))
    assert preview["error"] is None and preview["layout_source"] == "GUESSED"
    assert preview["layout"] == {"header_row": 1, "date": 0, "time": 1, "money_out": 3, "money_in": 4, "amount": None,
                                 "side": None, "balance": 5, "description": [2]}
    assert [c["label"] for c in preview["columns"]] == HEADER.split(",")
    result = preview["result"]
    assert (result["rows_new"], result["rows_known"]) == (3, 0)
    assert (result["count_in"], result["total_in"], result["count_out"], result["total_out"]) == (
        1, "1070.00", 2, "510.50")
    assert (result["first_date"], result["last_date"]) == (_day(3).isoformat(), _day(2).isoformat())
    assert result["balance_check"] == {"checked": 2, "breaks": 0, "rows": [], "newest_first": False}
    assert result["sample"][0]["description"] == "รับโอนเงิน" and result["problem_count"] == 0
    assert db_session.scalar(select(func.count()).select_from(BankTransaction)) == 0
    assert _ok(client.get(f"{URL}/accounts/{account['id']}/statements", headers=admin_headers)) == []


def test_overlapping_files_add_only_what_is_new(client, admin_headers, admin_user, account, db_session):
    rows = [(5, "รับโอนเงิน", "100.00"), (5, "รับโอนเงิน", "100.00"), (4, "โอนเงิน", "-40.00")]
    assert _imported(client, admin_headers, account, *rows)["rows_new"] == 3
    again = _imported(client, admin_headers, account, *rows)
    assert again == {"statement_id": None, "rows_new": 0, "rows_known": 3, "matched": 0}
    more = _imported(client, admin_headers, account, *rows, (1, "รับโอนเงิน", "7.00"))
    assert (more["rows_new"], more["rows_known"]) == (1, 3)
    statements = _ok(client.get(f"{URL}/accounts/{account['id']}/statements", headers=admin_headers))
    assert [(s["rows_new"], s["rows_known"], s["created_by"]) for s in statements] == [
        (1, 3, admin_user.username), (3, 0, admin_user.username)]
    # Other text columns the next time don't bring the same rows in twice.
    layout = '{"header_row":1,"date":0,"money_out":3,"money_in":4,"balance":5,"description":[1]}'
    assert _ok(_send(client, admin_headers, account, _file(*rows), layout=layout), 201)["rows_known"] == 3
    saved = _ok(client.get(f"{URL}/accounts", headers=admin_headers))[0]
    assert (saved["transaction_count"], saved["open_count"], saved["last_day"]) == (4, 4, _day(1).isoformat())
    assert saved["has_layout"] is True
    # ... and that choice is now the remembered one.
    preview = _ok(_send(client, admin_headers, account, _file(*rows), preview=True))
    assert (preview["layout_source"], preview["layout"]["description"]) == ("REMEMBERED", [1])
    # Another account knows none of these rows.
    assert _imported(client, admin_headers, _account(client, admin_headers), *rows)["rows_new"] == 3
    assert db_session.scalar(select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "IMPORT_BANK_STATEMENT", AuditLog.username == admin_user.username)) == 3


def test_without_a_balance_equal_rows_are_counted(client, admin_headers, account):
    content = f"Date,Description,Amount\n{_day(1)},Transfer A,-5.00\n{_day(1)},Transfer A,-5.00\n".encode()
    assert _ok(_send(client, admin_headers, account, content), 201)["rows_new"] == 2
    longer = content + f"{_day(1)},Transfer A,-5.00\n{_day(1)},transfer  a,-6.00\n".encode()
    assert _ok(_send(client, admin_headers, account, longer), 201)["rows_new"] == 2


def test_an_excel_file(client, admin_headers, account):
    book = Workbook()
    book.active.append(["Date", "Detail", "Withdrawal", "Deposit"])
    book.active.append([_day(1), "Transfer", None, 12.5])
    out = io.BytesIO()
    book.save(out)
    assert _ok(_send(client, admin_headers, account, out.getvalue(), name="..\\..\\K BIZ.xlsx"), 201)["rows_new"] == 1
    row = _transactions(client, admin_headers)["items"][0]
    assert (row["amount"], row["direction"], row["balance"], row["clock"]) == ("12.50", "IN", None, None)
    statement = _ok(client.get(f"{URL}/accounts/{account['id']}/statements", headers=admin_headers))[0]
    assert statement["file_name"] == "K BIZ.xlsx"


@pytest.mark.parametrize("content, code, words", [
    (b"%PDF-1.4", "is_pdf", "This is a PDF"),
    (b"", "no_rows", "no rows"),
    (b"a,b\n1,2\n", None, "Choose which column"),
    (f"{HEADER}\n01/01/2020,,x,abc,,\n".encode(), None, "nothing was saved"),
    (f"{HEADER}\nรวม,,,1.00,,\n".encode(), None, "No transactions"),
])
def test_a_file_that_cannot_be_imported(client, admin_headers, account, content, code, words, db_session):
    preview = _ok(_send(client, admin_headers, account, content, preview=True))
    assert (preview["error"] or {}).get("code") == code
    _refused(_send(client, admin_headers, account, content), 422, words)
    assert db_session.scalar(select(func.count()).select_from(BankTransaction)) == 0
    # A file that was refused leaves no layout behind either.
    assert db_session.execute(select(BankAccount.file_layout).where(BankAccount.id == account["id"])).scalar() is None


def test_bad_layouts_and_accounts(client, admin_headers, account):
    content = _file((1, "x", "1.00"))
    for layout in ("{}", "not json", '{"header_row":1,"date":0,"money_in":39}', '{"header_row":60,"date":0,"money_in":4}'):
        assert _ok(_send(client, admin_headers, account, content, preview=True, layout=layout))["error"]["code"] == (
            "bad_layout")
        _refused(_send(client, admin_headers, account, content, layout=layout), 422, "don't fit")
    for preview in (True, False):
        _refused(_send(client, admin_headers, {"id": 999999}, content, preview=preview), 404, "not found")
    _refused(client.get(f"{URL}/accounts/999999/statements", headers=admin_headers), 404, "not found")


def test_the_same_file_twice_at_once(client, admin_headers, account, db_session):
    content = _file((3, "a", "1.00"), (2, "b", "2.00"))
    with ThreadPoolExecutor(3) as pool:
        added = sorted(pool.map(
            lambda _: _ok(_send(client, admin_headers, account, content), 201)["rows_new"], range(3)))
    assert added == [0, 0, 2]
    assert db_session.scalar(select(func.count()).select_from(BankTransaction)) == 2


def test_an_import_can_be_taken_back_until_a_row_is_used(client, admin_headers, account, db_session):
    first = _imported(client, admin_headers, account, (3, "a", "1.00"), (2, "b", "2.00"))
    row = _transactions(client, admin_headers)["items"][0]
    _ok(_act(client, admin_headers, row, "ignore", reason="ดอกเบี้ย"))
    url = f"{URL}/statements/{first['statement_id']}"
    _refused(client.delete(url, headers=admin_headers), 409, "1 of its transactions")
    _ok(_act(client, admin_headers, row, "reopen"))
    assert _ok(client.delete(url, headers=admin_headers)) == {"id": first["statement_id"], "removed": 2}
    _refused(client.delete(url, headers=admin_headers), 404, "not found")
    assert _imported(client, admin_headers, account, (3, "a", "1.00"), (2, "b", "2.00"))["rows_new"] == 2


# ================================================================ the list


def test_list_filters_and_counts(client, admin_headers, account):
    _imported(client, admin_headers, account, (9, "รับโอน กรีนลีฟ", "1234.50"), (5, "จ่าย 100%_a", "-20.00"),
              (1, "รับโอน", "30.00"))
    everything = _transactions(client, admin_headers)
    assert [t["amount"] for t in everything["items"]] == ["30.00", "20.00", "1234.50"]  # newest first
    assert everything["counts"] == {"OPEN": 3, "MATCHED": 0, "IGNORED": 0}
    _ok(_act(client, admin_headers, everything["items"][1], "ignore", reason="ถอนเงินสด"))

    def amounts(**params):
        return [t["amount"] for t in _transactions(client, admin_headers, **params)["items"]]

    assert amounts(status="OPEN") == ["30.00", "1234.50"] and amounts(status="IGNORED") == ["20.00"]
    assert amounts(direction="IN", date_from=_day(6)) == ["30.00"]
    assert amounts(date_to=_day(6)) == ["1234.50"]
    assert amounts(search="กรีนลีฟ") == ["1234.50"] and amounts(search="1,234.50") == ["1234.50"]
    assert amounts(search="%_") == ["20.00"] and amounts(search="ไม่มี") == []
    assert amounts(bank_account_id=999999) == []
    filtered = _transactions(client, admin_headers, status="OPEN", direction="OUT")
    assert filtered["counts"] == {"OPEN": 0, "MATCHED": 0, "IGNORED": 1} and filtered["items"] == []
    assert client.get(f"{URL}/transactions", headers=admin_headers, params={"status": "X"}).status_code == 422


# ================================================================ suggestions


def _owed(client, headers, make_order, customer, balance: str) -> dict:  # noqa: F811
    """An issued invoice with exactly this left to pay."""
    invoice = _issued(client, headers, make_order())
    payments._paid(client, headers, customer.id, [(invoice["id"], str(payments.TOTAL - Decimal(balance)))],
                   method="CASH")
    return invoice


def test_money_in_suggests_the_unpaid_invoices_it_adds_up_to(client, admin_headers, make_order, customer,  # noqa: F811
                                                             account):
    first = _owed(client, admin_headers, make_order, customer, "611.13")
    second = _owed(client, admin_headers, make_order, customer, "611.17")
    _imported(client, admin_headers, account, (0, "รับโอนเงิน", "611.13"),
              (0, f"โอน {second['invoice_number'].replace('-', ' ')}", "611.17"), (0, "รับโอน", "1222.30"),
              (0, "รับโอน", "611.14"))
    by_amount = {t["amount"]: t for t in _transactions(client, admin_headers)["items"]}

    one = by_amount["611.13"]["suggestions"]
    assert [(s["kind"], s["party_id"], s["amount"], s["reasons"]) for s in one] == [
        ("INVOICES", customer.id, "611.13", [])]
    assert [(d["id"], d["number"], d["balance"]) for d in one[0]["documents"]] == [
        (first["id"], first["invoice_number"], "611.13")]
    assert by_amount["611.17"]["suggestions"][0]["reasons"] == ["NUMBER"]
    both = by_amount["1222.30"]["suggestions"][0]
    assert [d["id"] for d in both["documents"]] == [first["id"], second["id"]] and both["number"] is None
    # One satang off is not a suggestion: a person decides what a difference is.
    assert by_amount["611.14"]["suggestions"] == [] and by_amount["611.14"]["suggestion_count"] == 0


def test_a_billing_note_and_the_customer_name(client, admin_headers, make_order, customer, account,  # noqa: F811
                                              db_session):
    customer.customer_name = f"บริษัท กรีนลีฟ{customer.id} จำกัด"
    db_session.commit()
    invoices = [_owed(client, admin_headers, make_order, customer, b) for b in ("612.01", "612.02", "612.03")]
    note = client.post(payments.BN, headers=admin_headers, json={
        "customer_id": customer.id, "invoice_ids": [i["id"] for i in invoices[:2]]})
    note_id = _ok(note, 201)["id"]
    number = _ok(client.post(f"{payments.BN}/{note_id}/issue", headers=admin_headers))["billing_number"]
    row = _one(client, admin_headers, account, 0, f"รับโอนจาก บจก. กรีนลีฟ{customer.id} จก.", "1224.03")
    assert [(s["kind"], s["number"], s["reasons"]) for s in row["suggestions"]] == [("INVOICES", number, ["NAME"])]
    assert [d["id"] for d in row["suggestions"][0]["documents"]] == [i["id"] for i in invoices[:2]]


def test_money_out_suggests_bills_and_vouchers(client, admin_headers, supplier, account):  # noqa: F811
    amount = _amount()
    bill = _bill(client, admin_headers, supplier, amount, supplier_invoice_no="TAX-778899")
    voucher = _voucher(client, admin_headers, supplier, amount, paid_date=_day(0).isoformat())
    cash = _voucher(client, admin_headers, supplier, amount, method="CASH")
    # Three days ago: too far for matching by itself, near enough to suggest.
    row = _one(client, admin_headers, account, 3, "โอนเงิน TAX778899", f"-{amount}")
    assert row["status"] == "OPEN" and row["suggestion_count"] == 2
    assert [(s["kind"], s.get("id"), s["reasons"]) for s in row["suggestions"]] == [
        ("BILLS", None, ["NUMBER"]), ("VOUCHER", voucher["id"], [])]
    assert row["suggestions"][0]["documents"][0]["id"] == bill["id"]
    _refused(_act(client, admin_headers, row, "match", kind="VOUCHER", id=cash["id"]), 422, "was in cash")


# ================================================================ matching


def test_one_document_and_one_transaction_match_by_themselves(client, admin_headers, supplier, account,  # noqa: F811
                                                              db_session):
    amount, twice = _amount(), _amount()
    voucher = _voucher(client, admin_headers, supplier, amount)
    for _ in range(2):
        _voucher(client, admin_headers, supplier, twice)
    result = _imported(client, admin_headers, account, (1, "โอนเงิน", f"-{amount}"), (0, "โอนเงิน", f"-{twice}"),
                       (0, "รับโอน", amount))
    assert result["matched"] == 1
    rows = {(t["direction"], t["amount"]): t for t in _transactions(client, admin_headers)["items"]}
    done = rows[("OUT", amount)]
    assert (done["status"], done["matched_automatically"]) == ("MATCHED", True)
    assert done["matched"] == {"kind": "VOUCHER", "id": voucher["id"], "number": voucher["voucher_number"]}
    assert done["suggestions"] == [] and _actions(db_session, done) == ["MATCH_BANK_TRANSACTION"]
    # Two vouchers of the same amount: a person picks. Money in never fits a voucher.
    assert rows[("OUT", twice)]["status"] == "OPEN" and rows[("OUT", twice)]["suggestion_count"] == 2
    assert rows[("IN", amount)]["status"] == "OPEN"


def test_two_equal_transactions_are_left_to_a_person_and_can_be_matched_later(
        client, admin_headers, supplier, account):  # noqa: F811
    amount = _amount()
    assert _imported(client, admin_headers, account, (1, "a", f"-{amount}"), (0, "b", f"-{amount}"))["matched"] == 0
    voucher = _voucher(client, admin_headers, supplier, amount)
    url = f"{URL}/accounts/{account['id']}/auto-match"
    assert _ok(client.post(url, headers=admin_headers)) == {"matched": 0}
    second, first = _transactions(client, admin_headers)["items"]
    _ok(_act(client, admin_headers, first, "ignore", reason="โอนระหว่างบัญชี"))
    assert _ok(client.post(url, headers=admin_headers)) == {"matched": 1}
    assert _get(client, admin_headers, second)["matched"]["id"] == voucher["id"]
    _refused(client.post(f"{URL}/accounts/999999/auto-match", headers=admin_headers), 404, "not found")


def test_two_accounts_imported_at_once_never_share_a_voucher(client, admin_headers, supplier, account,  # noqa: F811
                                                             db_session):
    amounts = [_amount() for _ in range(4)]
    for amount in amounts:
        _voucher(client, admin_headers, supplier, amount)
    files = [(account, amounts), (_account(client, admin_headers), amounts[::-1])]
    with ThreadPoolExecutor(2) as pool:
        matched = sum(pool.map(lambda f: _imported(client, admin_headers, f[0], *[
            (0, "โอน", f"-{amount}") for amount in f[1]])["matched"], files))
    # Each voucher at most once: by the first import, or by none when both saw both.
    assert matched <= 4
    assert db_session.scalar(select(func.count(BankTransaction.payment_voucher_id))) == matched


def test_match_by_hand_and_undo(client, admin_headers, make_order, customer, account, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "613.01")])
    other = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "13.02")])
    row = _one(client, admin_headers, account, 5, "รับโอน", "613.01")
    same = _one(client, admin_headers, _account(client, admin_headers), 5, "รับโอน", "613.01")
    assert row["status"] == "OPEN"  # five days apart: suggested, not matched
    _refused(_act(client, admin_headers, row, "match", kind="RECEIPT", id=other["id"]), 422, "the bank transaction is")
    _refused(_act(client, admin_headers, row, "match", kind="RECEIPT", id=999999), 404, "Document not found")
    _refused(_act(client, admin_headers, {"id": 999999}, "match", kind="RECEIPT", id=receipt["id"]), 404, "not found")
    done = _ok(_act(client, admin_headers, row, "match", kind="RECEIPT", id=receipt["id"]))
    assert (done["status"], done["matched"]["number"], done["matched_automatically"]) == (
        "MATCHED", receipt["receipt_number"], False)
    _refused(_act(client, admin_headers, row, "match", kind="RECEIPT", id=receipt["id"]), 409, "already MATCHED")
    _refused(_act(client, admin_headers, row, "ignore", reason="x"), 409, "already MATCHED")
    _refused(_act(client, admin_headers, same, "match", kind="RECEIPT", id=receipt["id"]), 409,
             "already matched with another")
    assert _get(client, admin_headers, same)["suggestions"] == []
    opened = _ok(_act(client, admin_headers, row, "reopen"))
    assert (opened["status"], opened["matched"], opened["resolved_by"]) == ("OPEN", None, None)
    _refused(_act(client, admin_headers, row, "reopen"), 409, "already OPEN")
    ignored = _ok(_act(client, admin_headers, row, "ignore", reason=" คืนเงินลูกค้า "))
    assert (ignored["status"], ignored["ignore_reason"]) == ("IGNORED", "คืนเงินลูกค้า")
    assert _actions(db_session, row) == ["MATCH_BANK_TRANSACTION", "REOPEN_BANK_TRANSACTION",
                                         "IGNORE_BANK_TRANSACTION"]


def test_one_document_cannot_be_taken_twice_at_once(client, admin_headers, supplier, account):  # noqa: F811
    amount = _amount()
    _imported(client, admin_headers, account, *[(5, f"n{i}", f"-{amount}") for i in range(3)])
    voucher = _voucher(client, admin_headers, supplier, amount)
    rows = _transactions(client, admin_headers)["items"]
    with ThreadPoolExecutor(3) as pool:
        codes = sorted(pool.map(lambda row: _act(client, admin_headers, row, "match", kind="VOUCHER",
                                                 id=voucher["id"]).status_code, rows))
    assert codes == [200, 409, 409]


# ================================================================ recording from the bank page


def test_a_receipt_recorded_for_a_transaction_is_matched_with_it(
        client, admin_headers, make_order, customer, account, db_session):  # noqa: F811
    invoice = _owed(client, admin_headers, make_order, customer, "614.01")
    row = _one(client, admin_headers, account, 0, "รับโอน", "614.01")
    before = db_session.scalar(select(func.count()).select_from(PaymentReceipt))
    # The wrong amount saves neither the receipt nor the match.
    _refused(payments._pay(client, admin_headers, customer.id, [(invoice["id"], "614.00")],
                           bank_transaction_id=row["id"]), 422, "the bank transaction is 614.01")
    _refused(payments._pay(client, admin_headers, customer.id, [(invoice["id"], "614.01")], bank_transaction_id=999999),
             404, "Bank transaction not found")
    assert db_session.scalar(select(func.count()).select_from(PaymentReceipt)) == before

    body = {"bank_transaction_id": row["id"], "client_request_id": uuid4().hex}
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "614.01")], **body)
    done = _get(client, admin_headers, row)
    assert (done["status"], done["matched"]["id"], done["matched_automatically"]) == ("MATCHED", receipt["id"], False)
    # Sending the same request again is the same receipt, not a refusal.
    assert payments._paid(client, admin_headers, customer.id, [(invoice["id"], "614.01")], **body)["id"] == receipt["id"]

    void = client.post(f"{payments.RC}/{receipt['id']}/void", headers=admin_headers, json={"reason": "คีย์ผิด"})
    assert void.status_code == 200, void.text
    opened = _get(client, admin_headers, row)
    assert opened["status"] == "OPEN" and [s["kind"] for s in opened["suggestions"]] == ["INVOICES"]
    _refused(_act(client, admin_headers, row, "match", kind="RECEIPT", id=receipt["id"]), 409, "is VOID")
    db_session.expire_all()
    assert _actions(db_session, row) == ["MATCH_BANK_TRANSACTION", "REOPEN_BANK_TRANSACTION"]


def test_withholding_tax_is_not_part_of_the_bank_amount(client, admin_headers, make_order, customer,  # noqa: F811
                                                       account):
    invoice = _owed(client, admin_headers, make_order, customer, "615.00")
    row = _one(client, admin_headers, account, 0, "รับโอน", "597.76")
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "597.76", {"wht_amount": "17.24"})],
                             bank_transaction_id=row["id"])
    assert receipt["settled_total"] == "615.00" and _get(client, admin_headers, row)["status"] == "MATCHED"


def test_a_voucher_recorded_for_a_transaction(client, admin_headers, supplier, account):  # noqa: F811
    amount = _amount()
    row = _one(client, admin_headers, account, 0, "โอน", f"-{amount}")
    into = _one(client, admin_headers, _account(client, admin_headers), 0, "รับ", amount)
    bill = _bill(client, admin_headers, supplier, amount)
    lines = [{"supplier_bill_id": bill["id"], "amount": amount}]
    _refused(payables._pay(client, admin_headers, supplier, lines, bank_transaction_id=into["id"]), 422,
             "a payment voucher for money out")
    voucher = _ok(payables._pay(client, admin_headers, supplier, lines, bank_transaction_id=row["id"]), 201)
    assert _get(client, admin_headers, row)["matched"]["number"] == voucher["voucher_number"]
    void = client.post(f"{payables.PV}/{voucher['id']}/void", headers=admin_headers, json={"reason": "ผิด"})
    assert void.status_code == 200, void.text
    assert _get(client, admin_headers, row)["status"] == "OPEN"


def test_entries_made_by_hand(client, admin_headers, books, business_date):  # noqa: F811
    business_date(date(2027, 2, 10))
    bank = _account(client, admin_headers, gl_account_id=books["1103"])
    other = _account(client, admin_headers, gl_account_id=books["1101"])
    amount = _amount()
    row = _one(client, admin_headers, bank, 5, "ค่าเช่า", f"-{amount}")
    lines = (("5203", amount), ("1103", f"-{amount}"))
    # The wrong amount, or money on another account, saves nothing.
    for wrong in ((("5203", "9.00"), ("1103", "-9.00")), (("5203", amount), ("1101", f"-{amount}")),
                  (("1103", amount), ("4102", f"-{amount}"))):
        _refused(_manual(client, admin_headers, books, *wrong, day="2027-02-05", bank_transaction_id=row["id"]), 422,
                 "doesn't move this amount")
    entry = _ok(_manual(client, admin_headers, books, *lines, day="2027-02-05", bank_transaction_id=row["id"]), 201)
    done = _get(client, admin_headers, row)
    assert done["matched"] == {"kind": "ENTRY", "id": entry["id"], "number": entry["entry_number"]}

    # A reversed entry no longer counts, and neither it nor its reversal is suggested.
    _ok(client.post(f"{ENTRIES}/{entry['id']}/reverse", headers=admin_headers, json={
        "entry_date": "2027-02-06", "reason": "ผิดเดือน"}), 201)
    opened = _get(client, admin_headers, row)
    assert opened["status"] == "OPEN" and opened["suggestions"] == []
    _refused(_act(client, admin_headers, row, "match", kind="ENTRY", id=entry["id"]), 422, "reversed")

    # Money moved between two of our accounts: one entry, a row on each statement.
    moved = _ok(_manual(client, admin_headers, books, ("1101", amount), ("1103", f"-{amount}"), day="2027-02-05"), 201)
    into = _one(client, admin_headers, other, 5, "รับโอน", amount)
    for transaction in (row, into):
        (suggestion,) = _get(client, admin_headers, transaction)["suggestions"]
        assert (suggestion["kind"], suggestion["id"], suggestion["reasons"]) == ("ENTRY", moved["id"], ["SAME_DAY"])
        assert _ok(_act(client, admin_headers, transaction, "match", kind="ENTRY", id=moved["id"]))["status"] == (
            "MATCHED")
    twin = _one(client, admin_headers, _account(client, admin_headers, gl_account_id=books["1103"]), 5, "x",
                f"-{amount}")
    assert _get(client, admin_headers, twin)["suggestions"] != []  # another account that posts to the same one


def test_an_entry_the_system_posted_is_not_for_matching(client, admin_headers, admin_user, books, account,  # noqa: F811
                                                        db_session, business_date):
    """Its document is: matching both would count the money twice."""
    business_date(date(2027, 2, 10))
    row = _one(client, admin_headers, account, 5, "x", "-9.13")
    entry = post_entry(db_session, entry_date=date(2027, 2, 5), description="PV", source_type="PAYMENT_VOUCHER",
                       source_id=1, user=admin_user, lines=[Posting(account_id=books["5203"], debit=Decimal("9.13")),
                                                            Posting(account_id=books["1103"], credit=Decimal("9.13"))])
    db_session.commit()
    assert _get(client, admin_headers, row)["suggestions"] == []
    _refused(_act(client, admin_headers, row, "match", kind="ENTRY", id=entry.id), 422, "doesn't move this amount")


def test_only_an_admin(client, warehouse_headers, account):
    assert _send(client, warehouse_headers, account, _file((0, "x", "1.00")), preview=True).status_code == 403
    assert client.get(f"{URL}/transactions", headers=warehouse_headers).status_code == 403
    assert client.get(f"{URL}/transactions").status_code == 401
