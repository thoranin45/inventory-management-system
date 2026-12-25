"""An order marked as paid before it ships: what is due, the slip, and that the books don't move."""
import uuid
from datetime import timedelta

import pytest
from alembic import command
from sqlalchemy import func, select, text

from app.core.batch_eligibility import business_today
from app.models import AuditLog, CompanyProfile, JournalEntry, PaymentReceipt, SalesOrder
from tests.test_attachments import URL as FILES, _attach, _attached, _files, _slip
from tests.test_general_ledger_migration import _move, _objects
from tests.test_invoices import _issued, customer, make_order  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_payments import RC, URL as INVOICES, _paid
from tests.test_product_units import API, _data, _refused
from tests.test_service_invoices import vat_company  # noqa: F401

ORDERS = f"{API}/sales-orders"
TODAY = business_today().isoformat()


def _mark(client, headers, order_id, amount="761.26", **extra):
    return client.put(f"{ORDERS}/{order_id}/paid", headers=headers,
                      json={"amount": amount, "paid_on": TODAY, "method": "TRANSFER", **extra})


def _payment(client, headers, order_id) -> dict:
    return _data(client.get(f"{ORDERS}/{order_id}", headers=headers))["payment"]


def _listed(client, headers, order) -> str | None:
    rows = client.get(f"{ORDERS}/", headers=headers, params={"search": order.so_number}).json()["data"]["items"]
    return next(r["payment_state"] for r in rows if r["id"] == order.id)


def test_the_mark_is_kept_corrected_and_taken_off_without_touching_the_books(client, admin_headers, admin_user,
                                                                            warehouse_headers, make_order, db_session):  # noqa: F811
    order = make_order("DRAFT")
    books = [select(func.count()).select_from(m) for m in (JournalEntry, PaymentReceipt)]
    before = [db_session.scalar(q) for q in books]
    assert _payment(client, warehouse_headers, order.id) == {
        "state": None, "amount_due": "761.26", "paid": None, "receipts": []}

    paid = _data(_mark(client, admin_headers, order.id, "700.00"))["payment"]
    assert paid["state"] == "PART" == _listed(client, warehouse_headers, order)  # not all of it
    assert {k: paid["paid"][k] for k in ("amount", "paid_on", "method", "marked_by")} == {
        "amount": "700.00", "paid_on": TODAY, "method": "TRANSFER", "marked_by": admin_user.username}
    _data(_mark(client, admin_headers, order.id, "700"))  # the same again says nothing new
    _data(_mark(client, admin_headers, order.id, "761.26", method="CASH"))
    assert _listed(client, warehouse_headers, order) == "MARKED"
    cleared = _data(client.delete(f"{ORDERS}/{order.id}/paid", headers=admin_headers))["payment"]
    assert (cleared["state"], cleared["paid"], _listed(client, admin_headers, order)) == (None, None, None)
    _data(client.delete(f"{ORDERS}/{order.id}/paid", headers=admin_headers))

    history = db_session.execute(select(AuditLog.action, AuditLog.description).where(
        AuditLog.table_name == "sales_orders", AuditLog.record_id == order.id).order_by(AuditLog.id)).all()
    one, two = f"700.00 on {TODAY}, TRANSFER", f"761.26 on {TODAY}, CASH"
    assert [(a, d.split(". ", 1)[1]) for a, d in history] == [
        ("MARK_ORDER_PAID", f"Paid: none -> {one}"), ("MARK_ORDER_PAID", f"Paid: {one} -> {two}"),
        ("CLEAR_ORDER_PAID", f"Paid: {two} -> none")]
    assert [db_session.scalar(q) for q in books] == before


@pytest.mark.parametrize("wrong", [{"amount": "0"}, {"amount": "-5"}, {"amount": "1.005"}, {"method": "BARTER"},
                                   {"paid_on": "tomorrow"}, {"note": "x"}])
def test_bad_marks_are_refused(client, admin_headers, make_order, wrong):  # noqa: F811
    order = make_order("DRAFT")
    if wrong.get("paid_on") == "tomorrow":  # counted now: a long run can pass midnight after it was collected
        wrong = {"paid_on": (business_today() + timedelta(days=1)).isoformat()}
    assert _mark(client, admin_headers, order.id, **wrong).status_code == 422
    assert _payment(client, admin_headers, order.id)["paid"] is None


def test_a_cancelled_order(client, admin_headers, warehouse_headers, make_order):  # noqa: F811
    order = make_order("DRAFT")
    _data(_mark(client, admin_headers, order.id))
    assert _mark(client, warehouse_headers, order.id).status_code == 403
    _data(client.put(f"{ORDERS}/{order.id}/cancel", headers=admin_headers))
    _refused(_mark(client, admin_headers, order.id, "1.00"), "The order is cancelled")
    _refused(_attach(client, admin_headers, "SALES_ORDER", order.id), "This sales order is cancelled")
    # the mark stays to say that money has to go back, until it has
    assert _payment(client, admin_headers, order.id)["state"] == "MARKED"
    assert _data(client.delete(f"{ORDERS}/{order.id}/paid", headers=admin_headers))["payment"]["paid"] is None
    assert client.delete(f"{ORDERS}/999999999/paid", headers=admin_headers).status_code == 404


def test_what_is_due_has_vat_in_it(client, admin_headers, make_order, vat_company, db_session):  # noqa: F811
    order_id = make_order("DRAFT").id
    _data(_mark(client, admin_headers, order_id))
    paid = _payment(client, admin_headers, order_id)
    assert (paid["amount_due"], paid["state"]) == ("761.26", "MARKED")  # the prices include it
    db_session.query(CompanyProfile).update({"prices_include_vat": False})
    db_session.commit()
    paid = _payment(client, admin_headers, order_id)
    assert (paid["amount_due"], paid["state"]) == ("814.55", "PART")


def test_the_receipt_on_the_invoice_is_what_counts(client, admin_headers, make_order, customer):  # noqa: F811
    order = make_order()
    _data(_mark(client, admin_headers, order.id))
    invoice = _issued(client, admin_headers, order)
    hint = {"amount": "761.26", "paid_on": TODAY, "method": "TRANSFER"}
    listed = client.get(INVOICES, headers=admin_headers, params={"sales_order_id": order.id}).json()["data"]["items"][0]
    assert invoice["order_paid"] == listed["order_paid"] == hint
    assert (invoice["payment_status"], invoice["balance"]) == ("UNPAID", "761.26")  # the mark settles nothing

    part = _paid(client, admin_headers, customer.id, [(invoice["id"], "61.26")])
    assert _payment(client, admin_headers, order.id)["state"] == "MARKED"
    rest = _paid(client, admin_headers, customer.id, [(invoice["id"], "700.00")])
    after = _payment(client, admin_headers, order.id)
    assert after["state"] == "RECORDED" == _listed(client, admin_headers, order)
    assert [r["receipt_number"] for r in after["receipts"]] == [part["receipt_number"], rest["receipt_number"]]
    # an order nobody marked is recorded just the same
    _data(client.delete(f"{ORDERS}/{order.id}/paid", headers=admin_headers))
    assert _listed(client, admin_headers, order) == "RECORDED"
    assert client.post(f"{RC}/{rest['id']}/void", headers=admin_headers, json={"reason": "x"}).status_code == 200
    assert _payment(client, admin_headers, order.id)["state"] is None


def test_one_slip_shown_for_two_orders(client, admin_headers, warehouse_headers, make_order, customer, db_session):  # noqa: F811
    first, second = make_order(), make_order("DRAFT")
    reference = f"SCB{uuid.uuid4().hex[:17].upper()}"
    slip = _slip(reference)
    kept = _attached(client, admin_headers, "SALES_ORDER", first.id, slip, name="slip.png")
    assert (kept["slip"]["reference"], kept["also_on"]) == (reference, [])
    assert client.get(FILES, headers=warehouse_headers,
                      params={"document_type": "SALES_ORDER", "document_id": first.id}).status_code == 403

    # the receipt for the same order holds the same slip: nothing odd, from either side
    invoice = _issued(client, admin_headers, first)
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "761.26")])
    assert _attached(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"], slip, name="slip.png")["also_on"] == []
    assert _files(client, admin_headers, "SALES_ORDER", first.id)["items"][0]["also_on"] == []

    # for another order it is odd, before and after it is kept there
    on_first = {"document_type": "SALES_ORDER", "id": first.id, "number": first.so_number}
    on_receipt = {"document_type": "PAYMENT_RECEIPT", "id": receipt["id"], "number": receipt["receipt_number"]}

    def read(**params):
        return _data(client.post(f"{FILES}/slip", headers=admin_headers, params=params,
                                 files={"file": ("s.png", slip, "image/png")}))["also_on"]

    assert read(sales_order_id=second.id) == [on_receipt, on_first]
    assert read(sales_order_id=first.id) == []
    assert read() == [on_receipt]
    again = _attached(client, admin_headers, "SALES_ORDER", second.id, _slip(reference, size=(720, 1500), fmt="JPEG"))
    assert again["also_on"] == [on_receipt, on_first]
    db_session.get(SalesOrder, first.id).status = "CANCELLED"
    db_session.commit()
    assert _files(client, admin_headers, "SALES_ORDER", second.id)["items"][0]["also_on"] == [on_receipt]


def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "y01a00000001")
    before = _objects(migration_engine)
    _move(migration_engine, "z01a00000001")
    with migration_engine.begin() as connection:
        user = connection.execute(text("INSERT INTO users (username, password_hash, role, is_active) "
                                       "VALUES ('u', 'x', 'ADMIN', true) RETURNING id")).scalar_one()
        connection.execute(text("INSERT INTO sales_orders (so_number, status, paid_amount, paid_on, paid_method, "
                                "paid_marked_at, paid_marked_by_user_id) "
                                "VALUES ('SO-1', 'DRAFT', 5, '2026-12-23', 'CASH', now(), :u)"), {"u": user})
    with pytest.raises(RuntimeError, match="1 sales order"):
        _move(migration_engine, "y01a00000001", command.downgrade)
    with pytest.raises(Exception, match="ck_sales_orders_paid_complete"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE sales_orders SET paid_on = NULL"))
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM sales_orders"))
    _move(migration_engine, "y01a00000001", command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, "z01a00000001")
