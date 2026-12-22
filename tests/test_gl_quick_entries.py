"""Everyday money entries: accounts that hold money, the plain-language list, and what protects both."""
import pytest
from sqlalchemy import select

from app.models import AuditLog
from app.services.gl_chart_template import MONEY_ACCOUNTS, QUICK_ENTRIES, THAI_SME
from tests.test_general_ledger import _chart, _delete, _new, _put, empty_ledger  # noqa: F401
from tests.test_gl_document_posting import SETUP, _ok
from tests.test_gl_manual_and_closing import _balances, _manual, books  # noqa: F401

GL = "/api/v1/gl"
QUICK = f"{GL}/quick-entries"
SUGGESTED = f"{QUICK}/suggested"


def _list(client, headers):
    return _ok(client.get(QUICK, headers=headers))


def _refused(response, status_code):
    assert response.status_code == status_code, response.text
    return response.json()["message"]


def _by_code(client, headers):
    return {account["code"]: account for account in _chart(client, headers)}


def _money(client, headers):
    return {code for code, account in _by_code(client, headers).items() if account["is_money"]}


def test_suggestions_name_accounts_of_the_template():
    types = {code: kind for kind, accounts in THAI_SME for code, _, _ in accounts if not code.endswith("00")}
    assert {code for _, code, _, _ in QUICK_ENTRIES} <= set(types)
    assert all(types[code] == "ASSET" for code in MONEY_ACCOUNTS)
    assert not set(MONEY_ACCOUNTS) & {code for _, code, _, _ in QUICK_ENTRIES}
    names = [(direction, name) for direction, _, name, _ in QUICK_ENTRIES]
    assert len(names) == len(set(names))


def test_template_brings_its_everyday_entries(client, admin_headers, books):  # noqa: F811
    assert _money(client, admin_headers) == set(MONEY_ACCOUNTS)
    entries = _list(client, admin_headers)
    assert {(e["direction"], e["account_code"], e["name_th"], e["name_en"]) for e in entries} == set(QUICK_ENTRIES)
    rent = next(e for e in entries if e["name_th"] == "จ่ายค่าเช่า")
    assert (rent["account_id"], rent["account_type"]) == (books["5203"], "EXPENSE")


def test_only_admins_see_and_change_the_list(client, warehouse_headers, books):  # noqa: F811
    body = {"direction": "PAY", "name_th": "x", "account_id": books["5203"]}
    for call in (client.get(QUICK, headers=warehouse_headers), client.post(QUICK, headers=warehouse_headers, json=body),
                 client.post(SUGGESTED, headers=warehouse_headers),
                 client.put(f"{QUICK}/1", headers=warehouse_headers, json=body),
                 client.delete(f"{QUICK}/1", headers=warehouse_headers)):
        assert call.status_code == 403


def test_add_change_and_delete_are_audited(client, admin_headers, db_session, books):  # noqa: F811
    body = {"direction": "PAY", "name_th": " จ่ายค่าประกันภัย ", "name_en": " ", "account_id": books["5215"]}
    added = next(e for e in _ok(client.post(QUICK, headers=admin_headers, json=body), 201)
                 if e["name_th"] == "จ่ายค่าประกันภัย")
    assert (added["name_en"], added["account_code"]) == (None, "5215")
    path = f"{QUICK}/{added['id']}"
    changed = {"direction": "PAY", "name_th": "จ่ายค่าประกันภัย", "name_en": "Pay insurance", "account_id": books["5210"]}
    entry = next(e for e in _ok(client.put(path, headers=admin_headers, json=changed)) if e["id"] == added["id"])
    assert (entry["name_en"], entry["account_code"]) == ("Pay insurance", "5210")
    assert added["id"] not in {e["id"] for e in _ok(client.delete(path, headers=admin_headers))}
    for gone in (client.put(path, headers=admin_headers, json=changed), client.delete(path, headers=admin_headers)):
        assert _refused(gone, 404) == "Everyday entry not found"
    assert db_session.execute(select(AuditLog.action, AuditLog.description).where(
        AuditLog.table_name == "gl_quick_entries", AuditLog.record_id == added["id"]).order_by(AuditLog.id)).all() == [
        ("CREATE_QUICK_ENTRY", "PAY จ่ายค่าประกันภัย -> 5215 ค่าใช้จ่ายเบ็ดเตล็ด"),
        ("UPDATE_QUICK_ENTRY", "PAY จ่ายค่าประกันภัย -> 5215 ค่าใช้จ่ายเบ็ดเตล็ด; "
                               "now PAY จ่ายค่าประกันภัย -> 5210 ค่าซ่อมแซมและบำรุงรักษา"),
        ("DELETE_QUICK_ENTRY", "PAY จ่ายค่าประกันภัย -> 5210 ค่าซ่อมแซมและบำรุงรักษา")]


def test_the_account_must_fit(client, admin_headers, books):  # noqa: F811
    _ok(client.post(f"{SETUP}/default-rules", headers=admin_headers))

    def add(account_id, status_code, name="ใหม่", direction="PAY"):
        return _refused(client.post(QUICK, headers=admin_headers, json={
            "direction": direction, "name_th": name, "account_id": account_id}), status_code)

    assert add(999999, 422) == "Account not found"
    assert add(books["5200"], 422) == "Account 5200 is a group; choose an account inside it"
    assert add(books["1101"], 409) == "Account 1101 holds money; use a transfer between accounts instead"
    for code in ("1110", "2101", "2102", "1120"):
        assert add(books[code], 409) == f"Account {code} is kept by documents; record the document instead"
    assert add(books["5203"], 409, "จ่ายค่าเช่า") == "An everyday entry with this name already exists"
    _put(client, admin_headers, _by_code(client, admin_headers)["5213"], is_active=False)
    assert add(books["5213"], 409) == "Account 5213 is turned off"
    add(books["5203"], 422, name="  ")
    add(books["5203"], 422, direction="SIDEWAYS")
    # The same words may mean money out and money in.
    _ok(client.post(QUICK, headers=admin_headers, json={
        "direction": "RECEIVE", "name_th": "จ่ายค่าเช่า", "account_id": books["5203"]}), 201)


def test_an_account_in_the_list_is_protected(client, admin_headers, books):  # noqa: F811
    message = "An everyday entry uses this account; change or delete that entry first"
    account = _by_code(client, admin_headers)["1205"]
    for changes in ({"is_active": False}, {"is_group": True}, {"is_money": True}):
        assert _put(client, admin_headers, account, 409, **changes) == message
    assert _delete(client, admin_headers, f"accounts/{account['id']}", 409) == message
    _put(client, admin_headers, account, name_th="รถส่งของ")
    entry = next(e for e in _list(client, admin_headers) if e["account_code"] == "1205")
    assert entry["account_name_th"] == "รถส่งของ"
    _ok(client.delete(f"{QUICK}/{entry['id']}", headers=admin_headers))
    _delete(client, admin_headers, f"accounts/{account['id']}")


def test_only_a_posting_asset_account_holds_money(client, admin_headers):
    _new(client, admin_headers, "2", 422, account_type="LIABILITY", is_money=True)
    _new(client, admin_headers, "1", 422, is_group=True, is_money=True)
    till = _new(client, admin_headers, "11", is_money=True)
    assert till["is_money"] and not _put(client, admin_headers, till, is_money=False)["is_money"]
    body = {key: till[key] for key in ("code", "name_th", "account_type", "is_active")}
    assert client.put(f"{GL}/accounts/{till['id']}", headers=admin_headers, json=body).status_code == 422


def test_suggestions_fill_in_what_a_hand_made_chart_has(client, admin_headers):
    assert _ok(client.post(SUGGESTED, headers=admin_headers)) == []
    rent = _new(client, admin_headers, "5203", account_type="EXPENSE")
    _new(client, admin_headers, "1101")
    _new(client, admin_headers, "1103", account_type="LIABILITY")  # an overdraft: not one of ours
    assert [(e["name_th"], e["account_id"]) for e in _ok(client.post(SUGGESTED, headers=admin_headers))] == [
        ("จ่ายค่าเช่า", rent["id"])]
    assert _money(client, admin_headers) == {"1101"}
    assert len(_ok(client.post(SUGGESTED, headers=admin_headers))) == 1
    # A choice already made about money accounts is kept.
    accounts = _by_code(client, admin_headers)
    _new(client, admin_headers, "1999", is_money=True)
    _put(client, admin_headers, accounts["1101"], is_money=False)
    _ok(client.post(SUGGESTED, headers=admin_headers))
    assert _money(client, admin_headers) == {"1999"}


@pytest.mark.parametrize("direction,name,balances", [
    ("PAY", "จ่ายค่าเช่า", {"1101": "-15000.00", "5203": "15000.00"}),
    ("PAY", "คืนเงินที่ยืมเจ้าของ", {"1101": "-15000.00", "2121": "15000.00"}),
    ("RECEIVE", "ได้ดอกเบี้ย", {"1101": "15000.00", "4201": "-15000.00"}),
])
def test_an_everyday_entry_is_an_ordinary_manual_entry(client, admin_headers, books, direction, name, balances):  # noqa: F811
    """The page posts these two lines itself (quick-entry-model.ts)."""
    entry = next(e for e in _list(client, admin_headers) if (e["direction"], e["name_th"]) == (direction, name))
    sign = "" if direction == "PAY" else "-"
    _ok(_manual(client, admin_headers, books, (entry["account_code"], f"{sign}15000.00"),
                ("1101", f"{'-' if direction == 'PAY' else ''}15000.00")), 201)
    assert _balances() == balances
