"""GET /api/v1/attention/bell: what the topbar bell lists, per role."""
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import (
    BankAccount,
    BankStatement,
    BankTransaction,
    GlPosting,
    Invoice,
    OutboxMessage,
    SalesOrder,
    Supplier,
    SupplierBill,
)
from tests.test_invoices import _issued, customer, make_order  # noqa: F401

BELL = "/api/v1/attention/bell"


def _counts(client, headers) -> dict[str, int]:
    response = client.get(BELL, headers=headers)
    assert response.status_code == 200, response.text
    items = response.json()["data"]["items"]
    assert all(item["count"] > 0 for item in items)
    return {item["code"]: item["count"] for item in items}


def _change(before: dict, after: dict) -> dict:
    """What the test added. LOW_STOCK is left out: every order here makes two products without stock."""
    return {code: after.get(code, 0) - before.get(code, 0) for code in (before.keys() | after.keys()) - {"LOW_STOCK"}
            if after.get(code, 0) != before.get(code, 0)}


def test_bell_needs_a_login(client):
    assert client.get(BELL).status_code == 401


@pytest.mark.parametrize("status,code", [("PICKING", "TO_PICK"), ("PACKING", "TO_PACK"), ("READY_TO_SHIP", "TO_SHIP")])
def test_warehouse_work_shows_for_both_roles_and_goes_away(client, admin_headers, warehouse_headers, make_order,  # noqa: F811
                                                           db_session, status, code):
    before = _counts(client, admin_headers), _counts(client, warehouse_headers)
    order = make_order(status)
    after = _counts(client, admin_headers), _counts(client, warehouse_headers)
    assert [_change(*pair) for pair in zip(before, after)] == [{code: 1}, {code: 1}]
    db_session.get(SalesOrder, order.id).status = "CANCELLED"
    db_session.commit()
    after = _counts(client, admin_headers), _counts(client, warehouse_headers)
    assert [_change(*pair) for pair in zip(before, after)] == [{}, {}]


def test_money_lines_are_for_admins_only(client, admin_headers, warehouse_headers, make_order, db_session,  # noqa: F811
                                         admin_user, business_date):
    invoice = _issued(client, admin_headers, make_order())
    fresh = _issued(client, admin_headers, make_order())  # not due yet: never counted
    before, before_warehouse = _counts(client, admin_headers), _counts(client, warehouse_headers)
    yesterday = business_date.get() - timedelta(days=1)

    row = db_session.get(Invoice, invoice["id"])
    row.issue_date = row.due_date = yesterday
    supplier = Supplier(supplier_name=f"Bell {uuid4().hex[:8]}")
    db_session.add(supplier)
    db_session.flush()
    db_session.add(SupplierBill(bill_number=f"BL-T{uuid4().hex[:6]}", status="ISSUED", supplier_id=supplier.id,
                                supplier_invoice_no="X-1", bill_date=yesterday, due_date=yesterday, credit_days=0,
                                supplier_snapshot={}, subtotal=10, grand_total=10, created_by_user_id=admin_user.id))
    db_session.commit()
    assert fresh["status"] == "ISSUED"
    assert _change(before, _counts(client, admin_headers)) == {"INVOICES_OVERDUE": 1, "BILLS_OVERDUE": 1}

    paid = client.post("/api/v1/payment-receipts", headers=admin_headers, json={
        "customer_id": invoice["customer_id"], "method": "CASH",
        "allocations": [{"invoice_id": invoice["id"], "amount": invoice["grand_total"]}]})
    assert paid.status_code == 201, paid.text
    assert _change(before, _counts(client, admin_headers)) == {"BILLS_OVERDUE": 1}
    assert _change(before_warehouse, _counts(client, warehouse_headers)) == {}


def test_failed_sends_waiting_entries_and_open_bank_money(client, admin_headers, warehouse_headers, db_session,
                                                          admin_user, business_date):
    before, before_warehouse = _counts(client, admin_headers), _counts(client, warehouse_headers)
    today, tag = business_date.get(), uuid4().int % 1_000_000_000
    account = BankAccount(name=f"Bell {tag}", created_by_user_id=admin_user.id)
    db_session.add(account)
    db_session.flush()
    statement = BankStatement(bank_account_id=account.id, file_name="x.csv", rows_new=1, rows_known=0, first_date=today,
                              last_date=today, created_by_user_id=admin_user.id)
    db_session.add(statement)
    db_session.flush()
    added = [
        OutboxMessage(channel="email", event_type="document.email", event_id=uuid4(), payload={}, status="DEAD"),
        GlPosting(source_type="INVOICE", source_id=tag, status="WAITING", problem="PERIOD_CLOSED", entry_date=today,
                  description="x", lines=[]),
        BankTransaction(bank_account_id=account.id, statement_id=statement.id, row_number=1, row_key=uuid4().hex,
                        day=today, direction="IN", amount=Decimal("1.00"), description="x"),
    ]
    db_session.add_all(added)
    db_session.commit()
    try:
        after = _counts(client, admin_headers)
        assert _change(before, after) == {"SENDS_FAILED": 1, "LEDGER_WAITING": 1, "BANK_OPEN": 1}
        order = ["EXPIRED", "ORDERS_BLOCKED", "APPROVALS", "INVOICES_OVERDUE", "BILLS_OVERDUE", "SENDS_FAILED",
                 "LEDGER_WAITING", "BANK_OPEN", "TO_PICK", "TO_PACK", "TO_SHIP", "TRANSFERS", "NEAR_EXPIRY", "LOW_STOCK"]
        assert list(after) == [code for code in order if code in after]  # most urgent first
        assert _change(before_warehouse, _counts(client, warehouse_headers)) == {}
    finally:
        for row in (*added, statement, account):
            db_session.delete(row)
            db_session.commit()
