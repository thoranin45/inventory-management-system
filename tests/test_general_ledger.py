"""GL0: chart of accounts, fiscal years and the journal posting service."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from app.core.exceptions import AppException
from app.models import AccountingPeriod, AuditLog, GlAccount, JournalEntry, User
from app.services.gl_chart_template import THAI_SME, parent_code
from app.services.gl_posting_service import Posting, post_entry, reverse_entry
from tests.conftest import TestingSessionLocal

GL = "/api/v1/gl"


@pytest.fixture(autouse=True)
def empty_ledger():
    # TRUNCATE does not fire the row triggers that protect posted entries.
    with TestingSessionLocal() as db:
        db.execute(text("TRUNCATE bank_transactions, bank_statements, bank_accounts, gl_quick_entries, gl_postings, "
                        "gl_posting_rules, gl_posting_settings, "
                        "document_attachments, journal_lines, journal_entries, accounting_periods, fiscal_years"))
        # Lines of supplier bills point at accounts, so this table can't be truncated on its own.
        db.execute(text("UPDATE supplier_bill_items SET expense_account_id = NULL"))
        db.execute(text("DELETE FROM gl_accounts"))
        db.commit()


def _new(client, headers, code, expected=201, **extra):
    response = client.post(f"{GL}/accounts", headers=headers, json={
        "code": code, "name_th": f"บัญชี {code}", "account_type": "ASSET", **extra})
    assert response.status_code == expected, response.text
    return response.json()["data"] if expected == 201 else response.json()["message"]


def _put(client, headers, account, expected=200, **changes):
    body = {key: account[key] for key in ("code", "name_th", "name_en", "account_type", "parent_id", "is_group",
                                          "description", "is_active", "is_money")}
    response = client.put(f"{GL}/accounts/{account['id']}", headers=headers, json={**body, **changes})
    assert response.status_code == expected, response.text
    return response.json()["data"] if expected == 200 else response.json()["message"]


def _delete(client, headers, path, expected=200):
    response = client.delete(f"{GL}/{path}", headers=headers)
    assert response.status_code == expected, response.text
    return response.json()["message"]


def _chart(client, headers):
    response = client.get(f"{GL}/accounts", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _year(client, headers, start="2027-01-01", expected=201, **extra):
    response = client.post(f"{GL}/fiscal-years", headers=headers, json={"start_date": start, **extra})
    assert response.status_code == expected, response.text
    return response.json()["data"] if expected == 201 else response.json()["message"]


# ---------------------------------------------------------------- chart of accounts


def test_template_fills_an_empty_chart_once(client, admin_headers):
    response = client.post(f"{GL}/accounts/template", headers=admin_headers, json={"template": "thai_sme"})
    assert response.status_code == 201, response.text
    chart = response.json()["data"]
    assert len(chart) == sum(len(accounts) for _, accounts in THAI_SME)
    by_id = {a["id"]: a for a in chart}
    by_code = {a["code"]: a for a in chart}
    assert [a["code"] for a in chart] == sorted(by_code)  # tree order equals code order for the template
    for account in chart:
        parent = by_id.get(account["parent_id"])
        assert account["is_group"] == account["code"].endswith("00")
        assert account["is_active"] and not account["has_entries"] and account["name_en"]
        if parent is None:
            assert account["code"].endswith("000") and account["level"] == 0
        else:
            assert parent["is_group"] and parent["account_type"] == account["account_type"]
            assert account["level"] == parent["level"] + 1
    assert by_id[by_code["1110"]["parent_id"]]["code"] == "1100"
    assert by_id[by_code["3003"]["parent_id"]]["code"] == "3000"
    again = client.post(f"{GL}/accounts/template", headers=admin_headers, json={"template": "thai_sme"})
    assert (again.status_code, again.json()["message"]) == (409, "The chart of accounts already has accounts")
    assert len(_chart(client, admin_headers)) == len(chart)


def test_template_codes_are_unique_and_sit_in_a_group_of_their_type():
    codes = [code for _, accounts in THAI_SME for code, _, _ in accounts]
    assert len(codes) == len(set(codes))
    assert parent_code("1000", set(codes)) is None
    first_digit = {"ASSET": "1", "LIABILITY": "2", "EQUITY": "3", "REVENUE": "4", "EXPENSE": "5"}
    assert all(code[0] == first_digit[kind] for kind, accounts in THAI_SME for code, _, _ in accounts)


def test_accounts_are_listed_as_a_tree(client, admin_headers):
    outside = _new(client, admin_headers, "150")
    group = _new(client, admin_headers, "900", is_group=True)
    inner = _new(client, admin_headers, "100", is_group=True, parent_id=group["id"])
    leaf = _new(client, admin_headers, "050-1", parent_id=inner["id"])
    assert (inner["level"], leaf["level"]) == (1, 2)
    assert [(a["id"], a["level"]) for a in _chart(client, admin_headers)] == [
        (outside["id"], 0), (group["id"], 0), (inner["id"], 1), (leaf["id"], 2)]


def test_account_input_is_checked(client, admin_headers):
    account = _new(client, admin_headers, " 1101 ", name_th="  เงินสด ", name_en=" ", description=" ")
    assert (account["code"], account["name_th"], account["name_en"], account["description"]) == (
        "1101", "เงินสด", None, None)
    assert _new(client, admin_headers, "1101", 409) == "Account code already exists"
    _new(client, admin_headers, "11A1", 422)
    _new(client, admin_headers, "1102", 422, name_th="   ")
    _new(client, admin_headers, "1102", 422, account_type="CASH")
    _new(client, admin_headers, "1102", 422, is_active=False)  # unknown field on create


def test_parent_must_be_an_active_group_of_the_same_type(client, admin_headers):
    leaf = _new(client, admin_headers, "1101")
    group = _new(client, admin_headers, "1100", is_group=True)
    assert _new(client, admin_headers, "1", 422, parent_id=999999999) == "Parent account not found"
    assert _new(client, admin_headers, "1", 422, parent_id=leaf["id"]) == "The parent account must be a group"
    assert _new(client, admin_headers, "1", 422, parent_id=group["id"], account_type="EXPENSE") == (
        "An account must have the same type as its group")
    group = _put(client, admin_headers, group, is_active=False)
    assert _new(client, admin_headers, "1", 409, parent_id=group["id"]) == (
        "The group is turned off; turn it on first")


def test_an_account_cannot_be_moved_inside_itself(client, admin_headers):
    top = _new(client, admin_headers, "1", is_group=True)
    middle = _new(client, admin_headers, "11", is_group=True, parent_id=top["id"])
    low = _new(client, admin_headers, "111", is_group=True, parent_id=middle["id"])
    for parent in (top, middle, low):
        assert _put(client, admin_headers, top, 422, parent_id=parent["id"]) == (
            "An account can't be placed inside itself")
    assert _put(client, admin_headers, low, parent_id=top["id"])["level"] == 1


def test_a_group_in_use_is_protected(client, admin_headers):
    group = _new(client, admin_headers, "1", is_group=True)
    leaf = _new(client, admin_headers, "11", parent_id=group["id"])
    inside = "Move or delete the accounts inside this group first"
    assert _put(client, admin_headers, group, 409, is_group=False) == inside
    assert _delete(client, admin_headers, f"accounts/{group['id']}", 409) == inside
    assert _put(client, admin_headers, group, 409, is_active=False) == (
        "Turn off the accounts inside this group first")
    assert "type can't change" in _put(client, admin_headers, group, 409, account_type="EXPENSE")
    leaf = _put(client, admin_headers, leaf, is_active=False)
    group = _put(client, admin_headers, group, is_active=False)
    assert _put(client, admin_headers, leaf, 409, is_active=True) == "The group is turned off; turn it on first"
    _delete(client, admin_headers, f"accounts/{leaf['id']}")
    _delete(client, admin_headers, f"accounts/{group['id']}")
    assert _chart(client, admin_headers) == []
    assert _delete(client, admin_headers, f"accounts/{group['id']}", 404) == "Account not found"
    assert _put(client, admin_headers, group, 404) == "Account not found"


def test_account_changes_are_audited_and_a_save_without_changes_is_not(client, admin_headers, db_session):
    account = _new(client, admin_headers, "1101")
    _put(client, admin_headers, account)
    _put(client, admin_headers, account, code="1109", name_en="Cash")
    _delete(client, admin_headers, f"accounts/{account['id']}")
    logs = db_session.execute(select(AuditLog.action, AuditLog.description).where(
        AuditLog.table_name == "gl_accounts", AuditLog.record_id == account["id"]).order_by(AuditLog.id)).all()
    assert [action for action, _ in logs] == ["CREATE_LEDGER_ACCOUNT", "UPDATE_LEDGER_ACCOUNT", "DELETE_LEDGER_ACCOUNT"]
    assert logs[1].description == "1101 บัญชี 1101 -> 1109 บัญชี 1101. Changed code, name_en"


# ---------------------------------------------------------------- fiscal years


def test_a_fiscal_year_is_cut_into_months(client, admin_headers):
    year = _year(client, admin_headers, "2027-04-01")
    assert (year["name"], year["start_date"], year["end_date"]) == ("2027/2028", "2027-04-01", "2028-03-31")
    periods = year["periods"]
    assert [p["period_no"] for p in periods] == list(range(1, 13))
    assert {p["status"] for p in periods} == {"OPEN"}
    assert (periods[8]["start_date"], periods[8]["end_date"]) == ("2027-12-01", "2027-12-31")
    assert (periods[10]["start_date"], periods[10]["end_date"]) == ("2028-02-01", "2028-02-29")  # leap year
    listed = client.get(f"{GL}/fiscal-years", headers=admin_headers).json()["data"]
    assert listed == [year]


def test_fiscal_years_follow_each_other(client, admin_headers):
    short = _year(client, admin_headers, "2027-10-01", months=3, name="ปีแรก")
    assert (short["end_date"], len(short["periods"])) == ("2027-12-31", 3)
    wrong = "Fiscal years must follow each other: the next one starts on 2028-01-01"
    for start in ("2027-10-01", "2027-12-01", "2028-02-01", "2026-01-01"):
        assert _year(client, admin_headers, start, 409) == wrong
    assert _year(client, admin_headers, "2028-01-01", 409, name="ปีแรก") == (
        "A fiscal year with this name already exists")
    later = _year(client, admin_headers, "2028-01-01")
    earlier = _year(client, admin_headers, "2026-10-01")
    listed = client.get(f"{GL}/fiscal-years", headers=admin_headers).json()["data"]
    assert [y["name"] for y in listed] == ["2028", "ปีแรก", "2026/2027"]
    assert _delete(client, admin_headers, f"fiscal-years/{short['id']}", 409) == (
        "Only the first or the last fiscal year can be deleted")
    for year in (later, earlier, short):
        _delete(client, admin_headers, f"fiscal-years/{year['id']}")
    assert _delete(client, admin_headers, f"fiscal-years/{short['id']}", 404) == "Fiscal year not found"


@pytest.mark.parametrize("body", [{"start_date": "2027-01-02"}, {"start_date": "1999-01-01"},
                                  {"start_date": "2027-01-01", "months": 13}, {"start_date": "2027-01-01", "months": 0}])
def test_fiscal_year_input_is_checked(client, admin_headers, body):
    assert client.post(f"{GL}/fiscal-years", headers=admin_headers, json=body).status_code == 422


# ---------------------------------------------------------------- posting


@pytest.fixture
def ledger(client, admin_headers, admin_user):
    """An open 2027 and three accounts: cash, sales, VAT."""
    _year(client, admin_headers)
    return {
        "cash": _new(client, admin_headers, "1101"),
        "sales": _new(client, admin_headers, "4101", account_type="REVENUE"),
        "vat": _new(client, admin_headers, "2110", account_type="LIABILITY"),
        "group": _new(client, admin_headers, "1000", is_group=True),
        "user_id": admin_user.id,
    }


def _sale(ledger, total="107.00", net="100.00", vat="7.00"):
    return [Posting(ledger["cash"]["id"], debit=Decimal(total), description="รับเงินสด"),
            Posting(ledger["sales"]["id"], credit=Decimal(net)), Posting(ledger["vat"]["id"], credit=Decimal(vat))]


def _post(db, ledger, lines=None, day=date(2027, 3, 15), source_id=None, source_type="MANUAL", description="ขายสด"):
    entry = post_entry(db, entry_date=day, lines=lines or _sale(ledger), description=description,
                       source_type=source_type, source_id=source_id, user=db.get(User, ledger["user_id"]))
    db.commit()
    return entry


def _refused(call, status_code, message):
    with pytest.raises(AppException) as caught:
        call()
    assert (caught.value.status_code, caught.value.message) == (status_code, message)


def test_an_entry_is_posted_and_read_back(client, admin_headers, db_session, ledger):
    entry = _post(db_session, ledger, source_type="INVOICE", source_id=5)
    assert entry.entry_number.startswith("JV-2027-") and entry.status == "POSTED" and entry.posted_at
    assert entry.total == Decimal("107.00")
    detail = client.get(f"{GL}/journal-entries/{entry.id}", headers=admin_headers).json()["data"]
    assert (detail["entry_date"], detail["total"], detail["source_type"], detail["source_id"]) == (
        "2027-03-15", "107.00", "INVOICE", 5)
    assert [(li["account_code"], li["debit"], li["credit"]) for li in detail["lines"]] == [
        ("1101", "107.00", "0.00"), ("4101", "0.00", "100.00"), ("2110", "0.00", "7.00")]
    used = {a["code"]: a["has_entries"] for a in _chart(client, admin_headers)}
    assert used == {"1000": False, "1101": True, "2110": True, "4101": True}
    year = client.get(f"{GL}/fiscal-years", headers=admin_headers).json()["data"][0]
    assert year["has_entries"] is True
    assert client.get(f"{GL}/journal-entries/999999999", headers=admin_headers).status_code == 404


def test_journal_list_filters(client, admin_headers, db_session, ledger):
    first = _post(db_session, ledger, description="ขายสด ร้าน A")
    second = _post(db_session, ledger, day=date(2027, 5, 1), description="ขายสด 100%", lines=[
        Posting(ledger["cash"]["id"], debit=Decimal("5")), Posting(ledger["sales"]["id"], credit=Decimal("5"))])

    def ids(**params):
        response = client.get(f"{GL}/journal-entries", headers=admin_headers, params=params)
        assert response.status_code == 200, response.text
        return [e["id"] for e in response.json()["data"]["items"]]

    assert ids() == [second.id, first.id]
    assert ids(date_from="2027-05-01") == [second.id]
    assert ids(date_to="2027-04-30") == [first.id]
    assert ids(account_id=ledger["vat"]["id"]) == [first.id]
    assert ids(search="%") == [second.id]
    assert ids(search=first.entry_number) == [first.id]
    assert client.get(f"{GL}/journal-entries", headers=admin_headers, params={"sort_by": "x"}).status_code == 422


def test_unbalanced_or_malformed_lines_are_refused(db_session, ledger):
    cash, sales = ledger["cash"]["id"], ledger["sales"]["id"]
    ok = Posting(sales, credit=Decimal("10"))
    cases = [
        ([Posting(cash, debit=Decimal("10"))], "A journal entry has between 2 and 1000 lines"),
        ([Posting(cash, debit=Decimal("10.01")), ok], "The entry does not balance: debit 10.01, credit 10.00"),
        ([Posting(cash, debit=Decimal("10"), credit=Decimal("1")), ok],
         "Line 1: enter a debit or a credit, not both"),
        ([Posting(cash), ok], "Line 1: enter a debit or a credit, not both"),
        ([Posting(cash, debit=Decimal("10.001")), ok], "Line 1: amount has more than 2 decimal places"),
        ([Posting(cash, debit=Decimal("-10")), ok], "Line 1: amount must not be negative"),
        ([Posting(cash, debit=10.0), ok], "Line 1: amount must be Decimal, int or str, not float"),
        ([Posting(cash, debit=Decimal("1000000000000")), Posting(sales, credit=Decimal("1000000000000"))],
         "The entry total is too large"),
        ([Posting(999999999, debit=Decimal("10")), ok], "Account 999999999 not found"),
        ([Posting(ledger["group"]["id"], debit=Decimal("10")), ok],
         "Account 1000 is a group; choose an account inside it"),
    ]
    for lines, message in cases:
        _refused(lambda: _post(db_session, ledger, lines=lines), 422, message)
    _refused(lambda: _post(db_session, ledger, description="  "), 422, "A journal entry needs a description")
    db_session.rollback()
    assert db_session.query(JournalEntry).count() == 0


def test_the_period_must_exist_and_be_open(db_session, ledger):
    _refused(lambda: _post(db_session, ledger, day=date(2026, 12, 31)), 409,
             "No fiscal year covers 2026-12-31; add it first")
    db_session.execute(update(AccountingPeriod).where(AccountingPeriod.period_no == 2).values(status="CLOSED"))
    db_session.commit()
    _refused(lambda: _post(db_session, ledger, day=date(2027, 2, 28)), 409,
             "The accounting period 2027-02-01 to 2027-02-28 is closed")
    db_session.rollback()
    assert _post(db_session, ledger, day=date(2027, 3, 1)).status == "POSTED"


def test_numbers_have_no_gap_after_a_rollback(db_session, ledger):
    first = _post(db_session, ledger)
    post_entry(db_session, entry_date=date(2027, 3, 1), lines=_sale(ledger), description="ยกเลิก",
               source_type="MANUAL", source_id=None, user=db_session.get(User, ledger["user_id"]))
    db_session.rollback()
    second = _post(db_session, ledger)
    assert int(second.entry_number[-4:]) == int(first.entry_number[-4:]) + 1


def test_the_same_event_is_posted_once(db_session, ledger):
    _post(db_session, ledger, source_type="INVOICE", source_id=1)
    _refused(lambda: _post(db_session, ledger, source_type="INVOICE", source_id=1), 409, "INVOICE 1 is already posted")
    _post(db_session, ledger, source_type="INVOICE_COST", source_id=1)


def test_concurrent_posts_of_one_event_leave_one_entry(db_session, ledger):
    def attempt(_):
        with TestingSessionLocal() as db:
            try:
                return _post(db, ledger, source_type="RECEIPT", source_id=9).entry_number
            except (AppException, IntegrityError):
                db.rollback()
                return None

    with ThreadPoolExecutor(4) as pool:
        numbers = list(pool.map(attempt, range(4)))
    assert len([n for n in numbers if n]) == 1
    assert db_session.query(JournalEntry).count() == 1


def test_a_reversal_swaps_the_sides_once(client, admin_headers, db_session, ledger):
    entry = _post(db_session, ledger, source_type="INVOICE", source_id=3)
    _put(client, admin_headers, ledger["vat"], is_active=False)
    _refused(lambda: _post(db_session, ledger), 409, "Account 2110 is turned off")
    user = db_session.get(User, ledger["user_id"])

    def reverse(entry_id=entry.id, day=date(2027, 4, 1)):
        result = reverse_entry(db_session, entry_id, entry_date=day, reason="ออกผิด", user=user)
        db_session.commit()
        return result

    _refused(lambda: reverse(day=date(2027, 3, 14)), 422, "A reversal can't be dated before the entry it reverses")
    reversal = reverse()  # still possible although the VAT account is off now
    assert reversal.description == f"Reversal of {entry.entry_number}: ออกผิด"
    assert [(li.debit, li.credit) for li in reversal.lines] == [
        (Decimal("0.00"), Decimal("107.00")), (Decimal("100.00"), Decimal("0.00")), (Decimal("7.00"), Decimal("0.00"))]
    _refused(reverse, 409, f"{entry.entry_number} is already reversed")
    _refused(lambda: reverse(reversal.id), 409, f"{reversal.entry_number} is itself a reversal")
    _refused(lambda: reverse(999999999), 404, "Journal entry not found")
    listed = client.get(f"{GL}/journal-entries", headers=admin_headers).json()["data"]["items"]
    assert [(e["reverses_entry_number"], e["reversed_by_entry_number"]) for e in listed] == [
        (entry.entry_number, None), (None, reversal.entry_number)]
    balance = db_session.execute(text("SELECT account_id, sum(debit - credit) FROM journal_lines GROUP BY 1")).all()
    assert {total for _, total in balance} == {Decimal("0.00")}


def test_an_account_with_entries_is_protected(client, admin_headers, db_session, ledger):
    _post(db_session, ledger)
    cash = {**ledger["cash"], "has_entries": True}
    assert _delete(client, admin_headers, f"accounts/{cash['id']}", 409) == (
        "An account with journal entries can't be deleted; turn it off instead")
    assert _put(client, admin_headers, cash, 409, is_group=True) == (
        "An account with journal entries can't become a group")
    assert "type can't change" in _put(client, admin_headers, cash, 409, account_type="EXPENSE")
    assert _put(client, admin_headers, cash, code="1199", name_th="เงินสดหน้าร้าน")["code"] == "1199"
    year = client.get(f"{GL}/fiscal-years", headers=admin_headers).json()["data"][0]
    assert _delete(client, admin_headers, f"fiscal-years/{year['id']}", 409) == (
        "A fiscal year with journal entries can't be deleted")


# ---------------------------------------------------------------- what the database itself refuses


@pytest.mark.parametrize("statement", [
    "UPDATE journal_entries SET description = 'x' WHERE id = :id",
    "UPDATE journal_entries SET status = 'DRAFT', entry_number = NULL, posted_at = NULL WHERE id = :id",
    "DELETE FROM journal_entries WHERE id = :id",
    "UPDATE journal_lines SET debit = debit + 1 WHERE journal_entry_id = :id AND debit > 0",
    "DELETE FROM journal_lines WHERE journal_entry_id = :id",
    "INSERT INTO journal_lines (journal_entry_id, line_no, account_id, debit) "
    "SELECT journal_entry_id, 99, account_id, 1 FROM journal_lines WHERE journal_entry_id = :id LIMIT 1",
])
def test_database_refuses_to_change_a_posted_entry(db_session, ledger, statement):
    entry = _post(db_session, ledger)
    with pytest.raises(IntegrityError, match="posted"):
        db_session.execute(text(statement), {"id": entry.id})
    db_session.rollback()


def _insert_entry(db, ledger, *, total="10", debit="10", credit="10", day="2027-03-01", period_no=3, status="POSTED"):
    """Write an entry with plain SQL, as a bug (or a person with psql) would."""
    db.execute(text(
        "INSERT INTO journal_entries (id, entry_date, period_id, source_type, description, total, created_by_user_id) "
        "SELECT 900000001, :day, id, 'MANUAL', 'sql', :total, :user FROM accounting_periods WHERE period_no = :no"),
        {"day": day, "total": total, "user": ledger["user_id"], "no": period_no})
    db.execute(text("INSERT INTO journal_lines (journal_entry_id, line_no, account_id, debit, credit) "
                    "VALUES (900000001, 1, :cash, :debit, 0), (900000001, 2, :sales, 0, :credit)"),
               {"cash": ledger["cash"]["id"], "sales": ledger["sales"]["id"], "debit": debit, "credit": credit})
    if status == "POSTED":
        db.execute(text("UPDATE journal_entries SET status = 'POSTED', entry_number = 'JV-SQL', posted_at = now() "
                        "WHERE id = 900000001"))


@pytest.mark.parametrize("wrong,message", [
    ({"credit": "9.99"}, "does not balance"),
    ({"total": "11"}, "does not balance"),
    ({"day": "2027-04-01"}, "outside its accounting period"),
])
def test_database_refuses_to_commit_a_wrong_entry(db_session, ledger, wrong, message):
    _insert_entry(db_session, ledger, **wrong)
    with pytest.raises(IntegrityError, match=message):
        db_session.commit()
    db_session.rollback()
    assert db_session.query(JournalEntry).count() == 0


def test_database_accepts_a_right_entry_and_lets_a_draft_go(db_session, ledger):
    _insert_entry(db_session, ledger, credit="9.99", status="DRAFT")
    db_session.commit()  # a draft may be unfinished
    db_session.execute(text("DELETE FROM journal_entries WHERE id = 900000001"))
    db_session.commit()
    _insert_entry(db_session, ledger)
    db_session.commit()
    assert db_session.query(JournalEntry).one().entry_number == "JV-SQL"


def test_database_refuses_a_closed_period(db_session, ledger):
    db_session.execute(update(AccountingPeriod).where(AccountingPeriod.period_no == 3).values(status="CLOSED"))
    with pytest.raises(IntegrityError, match="period is not open"):
        _insert_entry(db_session, ledger)
    db_session.rollback()


def test_turning_an_account_off_waits_for_a_posting_in_progress(client, admin_headers, db_session, ledger):
    post_entry(db_session, entry_date=date(2027, 3, 1), lines=_sale(ledger), description="กำลังลง",
               source_type="MANUAL", source_id=None, user=db_session.get(User, ledger["user_id"]))
    with ThreadPoolExecutor(1) as pool:
        blocked = pool.submit(client.delete, f"{GL}/accounts/{ledger['cash']['id']}", headers=admin_headers)
        with pytest.raises(TimeoutError):
            blocked.result(timeout=0.5)
        db_session.commit()
        response = blocked.result(timeout=10)
    assert response.status_code == 409
    assert db_session.get(GlAccount, ledger["cash"]["id"]) is not None
