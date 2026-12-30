"""A customer says they paid, with a slip: what they can see and send, and what a person makes of it."""
import base64
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from itertools import count

import pytest
import zxingcpp
from alembic import command
from PIL import Image
from sqlalchemy import select, text

from app.core import batch_eligibility
from app.core.config import settings
from app.models import AuditLog, Customer, DocumentAttachment, DocumentLink, OutboxMessage
from app.services import payment_notice_service, shop_payment_service
from tests.conftest import TestingSessionLocal
from tests.test_attachments import PDF, _attached, _photo, _slip
from tests.test_bank_statements import _day, _one, account, clean_bank  # noqa: F401
from tests.test_bank_statements import _transactions
from tests.test_general_ledger_migration import _move, _objects
from tests.test_counter_sales import company, no_company  # noqa: F401
from tests.test_invoices import _draft, _issued, customer, make_order  # noqa: F401
from tests.test_line_oa import OTHER_USER, USER, Transport, _code, _dispatch, clean_outbox, line, live  # noqa: F401
from tests.test_line_orders import _confirmed, _drafted, _sent, _session, goods, line_login, nobody_is_linked  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_payments import RC, _paid
from tests.test_product_units import API, _data, _refused
from tests.test_shop import ORDERS

NOTICES = f"{API}/payment-notices"
BILLS = f"{API}/public/shop-bills"
PAY = f"{API}/public/shop-payments"
TOTAL = "761.26"  # tests.test_invoices.make_order
_references = count(1)
_cents = count(1)


@pytest.fixture(autouse=True)
def no_notices():
    yield
    with TestingSessionLocal() as db:
        db.execute(text("TRUNCATE payment_notices, payment_notice_invoices"))
        db.commit()


@pytest.fixture
def linked(customer, line, line_login):  # noqa: F811
    """The customer of ``make_order``, linked to the LINE account that signs in."""
    with TestingSessionLocal() as db:
        db.get(Customer, customer.id).line_user_id = USER
        db.commit()
    return customer


@pytest.fixture
def bill(client, admin_headers, make_order, linked) -> dict:  # noqa: F811
    return _issued(client, admin_headers, make_order())


@pytest.fixture
def order(client, admin_headers, goods, line, line_login) -> dict:  # noqa: F811
    """An order from the page, confirmed: 2 cartons at 100 and 50 for the delivery. Not invoiced yet."""
    chat = _sent(client, goods)
    return {**chat, "order_id": _confirmed(client, admin_headers, goods, chat, delivery_fee="50.00")}


def _new_slip(**kwargs) -> bytes:
    return _slip(f"0153561{next(_references):06d}BPP0", **kwargs)


def _own_amount() -> str:
    """No other receipt has it: an imported row is matched at once with a receipt of its amount."""
    return f"3{next(_cents):02d}.83"


def _pay(client, *, user=USER, content=None, amount=TOTAL, paid_on=None, name="slip.png", **about):
    return client.post(PAY, headers=_session(user) if user else {}, files={"file": (name, content or _new_slip(), "image/png")},
                       data={"amount": amount, "paid_on": str(paid_on or _day()), **about})


def _noticed(client, **kwargs) -> int:
    return _data(_pay(client, **kwargs), 201)["id"]


def _seen(client, headers, notice_id) -> dict:
    return _data(client.get(f"{NOTICES}/{notice_id}", headers=headers))


def _do(client, headers, notice_id, action, **body):
    return client.post(f"{NOTICES}/{notice_id}/{action}", headers=headers, json=body)


def _record(client, headers, bill, notice_id, transaction=None, amount=TOTAL, **more):  # noqa: F811
    return client.post(RC, headers=headers, json={
        "customer_id": bill["customer_id"], "method": "TRANSFER", "payment_notice_id": notice_id,
        "allocations": [{"invoice_id": bill["id"], "amount": amount}],
        **({"bank_transaction_id": transaction["id"], "received_date": transaction["day"]} if transaction else {}), **more})


def _told(*kinds) -> list[OutboxMessage]:
    """What came of the slips, unless other kinds are asked for."""
    with TestingSessionLocal() as db:
        rows = db.scalars(select(OutboxMessage).where(
            OutboxMessage.event_type == payment_notice_service.PAYMENT_EVENT).order_by(OutboxMessage.id)).all()
    return [r for r in rows if r.payload["kind"] in (kinds or ("received", "refused"))]


# --- who sees which bills -----------------------------------------------------------------

def test_bills_are_shown_only_to_the_linked_account(client, admin_headers, bill, make_order):  # noqa: F811
    _draft(client, admin_headers, make_order())
    found = _data(client.get(BILLS, headers=_session()))
    assert found["signed_in"] and found["linked"]
    (shown,) = found["bills"]
    assert shown["id"] == bill["id"] and shown["number"] == bill["invoice_number"] and shown["overdue"] is False
    assert (shown["left"], shown["state"], shown["refused"]) == (TOTAL, "DUE", None)
    pdf = client.get(f"{BILLS}/{bill['id']}/pdf", headers=_session())
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")

    nobody = {"signed_in": False, "linked": False, "orders": [], "bills": []}
    assert _data(client.get(BILLS)) == nobody
    assert _data(client.get(BILLS, headers={"X-Shop-Session": "made.up"})) == nobody
    for headers in ({}, _session(OTHER_USER)):
        assert _data(client.get(BILLS, headers=headers))["bills"] == []
        _refused(client.get(f"{BILLS}/{bill['id']}/pdf", headers=headers), "not found", 404)
        _refused(client.get(PAY, headers=headers, params={"bills": bill["id"]}), "not found", 404)
    for user in (None, OTHER_USER):
        _refused(_pay(client, user=user, bills=str(bill["id"])), "not found", 404)


def test_an_order_alone_never_opens_the_bills(client, order):
    """The LINE account that ordered is not the customer until the shop's code says so."""
    found = _data(client.get(BILLS, headers=_session()))
    assert found["linked"] is False and found["bills"] == []
    (shown,) = (o for o in found["orders"] if o["id"] == order["id"])
    assert (shown["left"], shown["state"]) == ("250.00", "DUE")


def test_the_code_of_the_shop_links_from_the_page(client, admin_headers, customer, make_order, line, line_login, db_session):  # noqa: F811
    bill = _issued(client, admin_headers, make_order())
    code = _code(client, admin_headers, customer.id)
    link = f"{BILLS}/link"
    _refused(client.post(link, json={"code": code}), "Sign in", 401)
    for wrong in ("IMS-2222-2222", "hello"):
        _refused(client.post(link, json={"code": wrong}, headers=_session()), "no longer works", 422)
    for _ in range(2):  # pressed twice
        found = _data(client.post(link, json={"code": code.lower()}, headers=_session()))
        assert found["linked"] and [b["id"] for b in found["bills"]] == [bill["id"]]
    _refused(client.post(link, json={"code": code}, headers=_session(OTHER_USER)), "no longer works", 422)
    audit = db_session.scalar(select(AuditLog).where(AuditLog.action == "LINE_LINKED", AuditLog.record_id == customer.id))
    assert audit.username == "line-page"


# --- how much, and to where ---------------------------------------------------------------

def test_the_qr_asks_for_what_is_left(client, admin_headers, bill, make_order, db_session, request):  # noqa: F811
    second = _issued(client, admin_headers, make_order())
    _paid(client, admin_headers, bill["customer_id"], [(bill["id"], "61.26")])
    asked = _data(client.get(PAY, headers=_session(), params={"bills": f"{second['id']},{bill['id']}"}))
    assert (asked["left"], asked["state"], asked["promptpay"]) == ("1461.26", "DUE", None)
    assert asked["numbers"] == [bill["invoice_number"], second["invoice_number"]] and asked["order_id"] is None

    request.getfixturevalue("company").promptpay_id = "0812345678"  # from here on: the bills above are without VAT
    db_session.commit()
    pay = _data(client.get(PAY, headers=_session(), params={"bills": bill["id"]}))["promptpay"]
    picture = Image.open(io.BytesIO(base64.b64decode(pay["qr"].removeprefix("data:image/png;base64,"))))
    (code,) = zxingcpp.read_barcodes(picture.convert("L"))
    assert "5406700.00" in code.text and (pay["id"], pay["payee"]) == ("081-234-5678", "ร้านตัวอย่าง")


def test_an_order_is_paid_by_its_link_once_it_is_confirmed(client, admin_headers, goods, line_login):  # noqa: F811
    chat = _sent(client, goods, user=None)
    _refused(client.get(PAY, params={"order": chat["token"]}), "not confirmed", 409)
    order_id = _drafted(client, admin_headers, goods, chat)
    _refused(_pay(client, user=None, order=chat["token"]), "not confirmed", 409)
    assert _data(client.get(f"{ORDERS}/{chat['token']}"))["payment"] is None
    _data(client.post(f"{API}/sales-orders/{order_id}/confirm", headers=admin_headers))
    asked = _data(client.get(PAY, params={"order": chat["token"]}))
    assert (asked["left"], asked["state"], asked["order_id"]) == ("200.00", "DUE", chat["id"])
    assert _data(client.get(f"{ORDERS}/{chat['token']}"))["payment"] == {"state": "DUE", "left": "200.00", "refused": None}
    _refused(client.get(PAY, params={"order": chat["token"][:-1] + "x"}), "not found", 404)
    for wrong in ({}, {"order": chat["token"], "bills": "1"}):
        _refused(client.get(PAY, params=wrong), "Choose", 422)
    for wrong in ("0", "1,", "1;2", "x"):
        _refused(client.get(PAY, params={"bills": wrong}, headers=_session()), "not found", 404)


# --- a slip -------------------------------------------------------------------------------

def test_a_slip_only_waits_for_a_person(client, admin_headers, warehouse_headers, order, db_session):
    slip = _new_slip()
    notice_id = _noticed(client, order=order["token"], amount="250.00", content=slip, name="../../สลิป.png")
    again = _pay(client, order=order["token"], amount="250.00", content=slip)
    assert _data(again, 200) == {"id": notice_id, "repeated": True}, "a retry after a lost answer"
    status = _data(client.get(f"{ORDERS}/{order['token']}"))
    assert status["payment"] == {"state": "CHECKING", "left": "250.00", "refused": None}
    assert _data(client.get(f"{API}/sales-orders/{order['order_id']}", headers=admin_headers))["payment"]["state"] is None

    (row,) = _data(client.get(NOTICES, headers=admin_headers, params={"status": "WAITING"}))["items"]
    assert (row["id"], row["amount"], row["paid_on"], row["money_in_count"]) == (notice_id, "250.00", str(_day()), 0)
    assert row["sales_order"]["id"] == order["order_id"] and row["slip"]["bank"] == "014" and row["customer_name"]
    seen = _seen(client, admin_headers, notice_id)
    assert (seen["makes"], seen["left"], seen["recipient"], seen["file_name"]) == ("PAID_MARK", "250.00", "LINKED", "สลิป.jpg")
    picture = client.get(f"{NOTICES}/{notice_id}/slip", headers=admin_headers)
    assert picture.headers["content-type"] == "image/jpeg" and picture.headers["cache-control"] == "private, no-store"
    for path in ("", f"/{notice_id}", f"/{notice_id}/slip"):
        assert client.get(NOTICES + path, headers=warehouse_headers).status_code == 403
        assert client.get(NOTICES + path).status_code == 401
    bell = _data(client.get(f"{API}/attention/bell", headers=admin_headers))["items"]
    assert {"code": "PAYMENT_NOTICES", "count": 1} in bell


def test_the_customer_is_told_that_the_slip_is_in(client, bill, order):
    slips = [(_new_slip(), {"bills": str(bill["id"])}), (_new_slip(), {"order": order["token"]})]
    for content, about in slips:
        _data(_pay(client, content=content, amount="1234.50", **about), 201)
        _data(_pay(client, content=content, amount="1234.50", **about))
    for_bill, for_order = (m.payload["text"] for m in _told("slip"))
    assert for_bill == (f"ได้รับสลิปแล้วครับ 1,234.50 บาท\nใบแจ้งหนี้ {bill['invoice_number']}\n\n"
                        "ร้านกำลังตรวจว่าเงินเข้าแล้ว เสร็จแล้วจะแจ้งในแชตนี้ครับ")
    assert for_order.splitlines()[1].startswith("ออเดอร์ SO-") and _told() == []


def test_one_slip_pays_one_thing(client, admin_headers, bill, make_order, order, customer):  # noqa: F811
    slip = _new_slip()
    _noticed(client, bills=str(bill["id"]), content=slip)
    other = _issued(client, admin_headers, make_order())
    # the same transfer on another photo of the slip, for another bill or an order
    with Image.open(io.BytesIO(slip)) as photo:
        out = io.BytesIO()
        photo.resize((900, 1948)).save(out, "JPEG", quality=80)
    for content in (slip, out.getvalue()):
        _refused(_pay(client, bills=str(other["id"]), content=content), "already has this slip", 409)
        _refused(_pay(client, order=order["token"], content=content), "already has this slip", 409)
    # one the shop recorded itself, from the chat
    known = _new_slip()
    receipt = _paid(client, admin_headers, customer.id, [(other["id"], "10.00")])
    _attached(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"], known, name="a.png", content_type="image/png")
    _refused(_pay(client, bills=str(bill["id"]), content=known), "already has this slip", 409)
    # a file without a QR is known by its bytes
    _noticed(client, bills=str(bill["id"]), content=_photo(color=(1, 2, 3)))
    _refused(_pay(client, bills=str(other["id"]), content=_photo(color=(1, 2, 3))), "already has this slip", 409)


def test_the_same_slip_twice_at_once_is_one_notice(client, bill):
    slip = _new_slip()
    with ThreadPoolExecutor(2) as pool:
        codes = sorted(r.status_code for r in pool.map(lambda _: _pay(client, bills=str(bill["id"]), content=slip), range(2)))
    assert codes == [200, 201]


def test_two_links_with_one_slip_at_once(client, bill, order, db_session, monkeypatch):
    """Different things are locked, so only the index is left to refuse the second."""
    slip = _new_slip()
    real = shop_payment_service.attachment_service.slip_is_on

    def another_got_in_first(*args):
        monkeypatch.setattr(shop_payment_service.attachment_service, "slip_is_on", real)
        _noticed(client, order=order["token"], content=slip)
        return []

    monkeypatch.setattr(shop_payment_service.attachment_service, "slip_is_on", another_got_in_first)
    _refused(_pay(client, bills=str(bill["id"]), content=slip), "already has this slip", 409)


@pytest.mark.parametrize("fields, words", [
    ({"amount": "0"}, ""), ({"amount": "1.234"}, ""), ({"amount": "NaN"}, ""), ({"paid_on": "soon"}, ""),
    ({"paid_on": "tomorrow"}, "future"), ({"content": b"not a picture"}, "readable"),
])
def test_what_is_sent_is_checked(client, bill, fields, words):
    if fields.get("paid_on") == "tomorrow":
        fields = {"paid_on": batch_eligibility.business_today() + timedelta(days=1)}
    _refused(_pay(client, bills=str(bill["id"]), **fields), words, 422)


def test_a_few_slips_can_wait_not_any_number(client, bill, monkeypatch):
    monkeypatch.setattr(shop_payment_service, "MAX_WAITING", 2)
    _noticed(client, bills=str(bill["id"]))
    _noticed(client, bills=str(bill["id"]), content=PDF, name="slip.pdf")
    _refused(_pay(client, bills=str(bill["id"])), "several slips", 409)


# --- the money is in the bank: a receipt --------------------------------------------------

def test_a_slip_alone_makes_no_receipt(client, admin_headers, bill, account):  # noqa: F811
    notice_id = _noticed(client, bills=str(bill["id"]))
    refused = _record(client, admin_headers, bill, notice_id)
    assert refused.status_code == 422 and "A slip is not enough" in refused.text
    _refused(_do(client, admin_headers, notice_id, "paid", amount=TOTAL, paid_on=str(_day())), "needs a receipt", 409)
    other = _own_amount()
    wrong = _one(client, admin_headers, account, 0, "โอนเงิน", other)
    _refused(_record(client, admin_headers, bill, notice_id, wrong), f"the bank transaction is {other}", 422)
    assert _seen(client, admin_headers, notice_id)["status"] == "WAITING"
    assert _data(client.get(BILLS, headers=_session()))["bills"][0]["left"] == TOTAL


def test_the_money_in_the_bank_makes_the_receipt(client, admin_headers, bill, account, db_session):  # noqa: F811
    slip = _new_slip()
    amount = _own_amount()
    _paid(client, admin_headers, bill["customer_id"], [(bill["id"], str(Decimal(TOTAL) - Decimal(amount)))])
    notice_id = _noticed(client, bills=str(bill["id"]), content=slip, amount=amount, paid_on=_day(1))
    money = _one(client, admin_headers, account, 0, "โอนเงิน", amount)
    seen = _seen(client, admin_headers, notice_id)
    assert seen["makes"] == "RECEIPT" and [m["id"] for m in seen["money_in"]] == [money["id"]]
    assert [(b["id"], b["balance"]) for b in seen["bills"]] == [(bill["id"], amount)]
    key = {"client_request_id": "one-press-only"}
    receipt = _data(_record(client, admin_headers, bill, notice_id, money, amount, **key), 201)
    assert _data(_record(client, admin_headers, bill, notice_id, money, amount, **key), 201)["id"] == receipt["id"]

    seen = _seen(client, admin_headers, notice_id)
    assert (seen["status"], seen["receipt"]) == ("DONE", {"id": receipt["id"], "number": receipt["receipt_number"]})
    assert _transactions(client, admin_headers)["items"][0]["matched"]["id"] == receipt["id"]
    kept = db_session.scalar(select(DocumentAttachment).where(DocumentAttachment.payment_receipt_id == receipt["id"]))
    assert kept.slip_reference == seen["slip"]["reference"], "the slip is kept with the receipt"
    assert _data(client.get(BILLS, headers=_session()))["bills"] == []
    _refused(_pay(client, bills=str(bill["id"]), content=slip), "already has this slip", 409)
    _refused(_do(client, admin_headers, notice_id, "refuse", reason="x"), "already handled", 409)

    (message,) = _told()
    link = db_session.scalar(select(DocumentLink).where(DocumentLink.doc_id == receipt["id"]))
    assert message.payload["text"].startswith(
        f"ได้รับเงินแล้วครับ {amount} บาท\nใบแจ้งหนี้ {bill['invoice_number']}\nใบเสร็จ {receipt['receipt_number']}\n")
    assert f"/d/{link.id}-" in message.payload["text"] and USER not in str(message.payload)


def test_a_receipt_for_something_else_does_not_answer(client, admin_headers, bill, make_order, account):  # noqa: F811
    other = _issued(client, admin_headers, make_order())
    notice_id = _noticed(client, bills=str(bill["id"]))
    amount = _own_amount()
    money = _one(client, admin_headers, account, 0, "โอนเงิน", amount)
    _refused(_record(client, admin_headers, other, notice_id, money, amount), "not for the bills", 422)
    assert _transactions(client, admin_headers)["items"][0]["status"] == "OPEN", "nothing of it is saved"
    assert _record(client, admin_headers, bill, 999999, money, amount).status_code == 404


def test_money_someone_recorded_before(client, admin_headers, bill, make_order):  # noqa: F811
    notice_id = _noticed(client, bills=str(bill["id"]))
    cash = _paid(client, admin_headers, bill["customer_id"], [(bill["id"], "1.00")], method="CASH")
    receipt = _paid(client, admin_headers, bill["customer_id"], [(bill["id"], "760.26")])
    assert [r["id"] for r in _seen(client, admin_headers, notice_id)["receipts"]] == [receipt["id"]]
    _refused(_do(client, admin_headers, notice_id, "receipt", payment_receipt_id=cash["id"]), "not in cash", 422)
    _refused(_do(client, admin_headers, notice_id, "receipt", payment_receipt_id=999999), "not found", 404)
    done = _data(_do(client, admin_headers, notice_id, "receipt", payment_receipt_id=receipt["id"]))
    assert done["status"] == "DONE" and done["receipt"]["id"] == receipt["id"]

    other = _issued(client, admin_headers, make_order())
    second = _noticed(client, bills=str(other["id"]))
    _refused(_do(client, admin_headers, second, "receipt", payment_receipt_id=receipt["id"]), "another payment notice", 409)


def test_bank_money_is_offered_only_when_it_fits(client, admin_headers, bill, account):  # noqa: F811
    amount = _own_amount()
    notice_id = _noticed(client, bills=str(bill["id"]), amount=amount, paid_on=_day(10))
    for ago, moved in ((0, amount), (10, "299.83"), (4, amount), (9, amount), (10, "-" + amount)):
        _one(client, admin_headers, account, ago, f"รายการ {ago}", moved)
    assert [m["day"] for m in _seen(client, admin_headers, notice_id)["money_in"]] == [str(_day(9)), str(_day(4))]
    (row,) = _data(client.get(NOTICES, headers=admin_headers))["items"]
    assert row["money_in_count"] == 2


# --- an order that has no invoice yet -----------------------------------------------------

def test_an_order_gets_its_paid_mark(client, admin_headers, order, db_session):
    first = _noticed(client, order=order["token"], amount="100.00")
    done = _data(_do(client, admin_headers, first, "paid", amount="100.00", paid_on=str(_day())))
    assert done["status"] == "DONE" and done["receipt"] is None and done["left"] == "150.00"
    assert _data(client.get(f"{ORDERS}/{order['token']}"))["payment"] == {"state": "DUE", "left": "150.00", "refused": None}
    second = _noticed(client, order=order["token"], amount="150.00")
    _data(_do(client, admin_headers, second, "paid", amount="150.00", paid_on=str(_day())))
    payment = _data(client.get(f"{API}/sales-orders/{order['order_id']}", headers=admin_headers))["payment"]
    assert (payment["state"], payment["paid"]["amount"], payment["receipts"]) == ("MARKED", "250.00", [])
    assert _data(client.get(f"{ORDERS}/{order['token']}"))["payment"]["state"] == "PAID"
    assert order["id"] not in [o["id"] for o in _data(client.get(BILLS, headers=_session()))["orders"]]
    assert len(db_session.scalars(select(DocumentAttachment.id).where(
        DocumentAttachment.sales_order_id == order["order_id"])).all()) == 2
    texts = [m.payload["text"] for m in _told()]
    assert len(texts) == 2 and texts[0].startswith("ได้รับเงินแล้วครับ 100.00 บาท\nออเดอร์ SO-") and "ใบเสร็จ" not in texts[0]
    _refused(_do(client, admin_headers, first, "paid", amount="1", paid_on=str(_day())), "already handled", 409)


def test_an_order_with_an_invoice_needs_a_receipt(client, admin_headers, goods, customer, order, linked, account):  # noqa: F811
    """Paid by the order's link after the goods were sent and invoiced."""
    _data(client.post(f"{API}/sales-orders/{order['order_id']}/ship-in-one-step", headers=admin_headers))
    invoice = _issued(client, admin_headers, type("Order", (), {"id": order["order_id"]}))
    amount = _own_amount().replace("3", "1", 1)
    notice_id = _noticed(client, order=order["token"], amount=amount)
    seen = _seen(client, admin_headers, notice_id)
    assert seen["makes"] == "RECEIPT" and seen["bills"][0]["id"] == invoice["id"] and seen["left"] == "250.00"
    _refused(_do(client, admin_headers, notice_id, "paid", amount="250", paid_on=str(_day())), "needs a receipt", 409)
    money = _one(client, admin_headers, account, 0, "โอนเงิน", amount)
    receipt = _data(_record(client, admin_headers, invoice, notice_id, money, amount), 201)
    assert _seen(client, admin_headers, notice_id)["receipt"]["id"] == receipt["id"]
    (message,) = _told()
    assert receipt["receipt_number"] in message.payload["text"]
    assert "เปิดใบเสร็จ" not in message.payload["text"], "whoever ordered may not be the invoiced customer"


def test_a_paid_mark_counts_until_a_receipt_says_so(client, admin_headers, order):
    _data(client.put(f"{API}/sales-orders/{order['order_id']}/paid", headers=admin_headers,
                     json={"amount": "200.00", "paid_on": str(_day()), "method": "TRANSFER"}))
    assert _data(client.get(PAY, params={"order": order["token"]}))["left"] == "50.00"
    _data(client.post(f"{API}/sales-orders/{order['order_id']}/ship-in-one-step", headers=admin_headers))
    invoice = _issued(client, admin_headers, type("Order", (), {"id": order["order_id"]}))
    assert _data(client.get(PAY, params={"order": order["token"]}))["left"] == "50.00"
    _paid(client, admin_headers, invoice["customer_id"], [(invoice["id"], "200.00")])
    assert _data(client.get(PAY, params={"order": order["token"]}))["left"] == "50.00"


def test_a_cancelled_order_takes_no_money(client, admin_headers, order):
    notice_id = _noticed(client, order=order["token"], amount="250.00")
    _data(client.put(f"{API}/sales-orders/{order['order_id']}/cancel", headers=admin_headers))
    assert _seen(client, admin_headers, notice_id)["order_cancelled"] is True
    _refused(_do(client, admin_headers, notice_id, "paid", amount="250", paid_on=str(_day())), "cancelled", 409)
    _refused(_pay(client, order=order["token"]), "nothing to pay", 409)
    _data(_do(client, admin_headers, notice_id, "refuse", reason="ออเดอร์ยกเลิกแล้ว ร้านจะโอนคืน"))


# --- the money is not there ---------------------------------------------------------------

def test_a_refused_slip_is_explained_and_can_be_sent_again(client, admin_headers, warehouse_headers, bill, db_session):
    slip = _new_slip()
    notice_id = _noticed(client, bills=str(bill["id"]), content=slip)
    assert _do(client, warehouse_headers, notice_id, "refuse", reason="x").status_code == 403
    assert _do(client, admin_headers, notice_id, "refuse", reason="  ").status_code == 422
    _data(_do(client, admin_headers, notice_id, "refuse", reason="ยังไม่พบเงินเข้า"))
    (shown,) = _data(client.get(BILLS, headers=_session()))["bills"]
    assert (shown["state"], shown["refused"]) == ("DUE", "ยังไม่พบเงินเข้า")
    (message,) = _told()
    assert message.payload["text"].startswith("ร้านยังยืนยันยอดโอน 761.26 บาท ไม่ได้ครับ\n")
    assert "เหตุผล: ยังไม่พบเงินเข้า" in message.payload["text"]
    again = _noticed(client, bills=str(bill["id"]), content=slip)
    assert again != notice_id
    (shown,) = _data(client.get(BILLS, headers=_session()))["bills"]
    assert (shown["state"], shown["refused"]) == ("CHECKING", None)
    actions = db_session.scalars(select(AuditLog.action).where(AuditLog.table_name == "payment_notices",
                                                               AuditLog.record_id == notice_id)).all()
    assert actions == ["PAYMENT_NOTICE_REFUSED"]


def test_handled_twice_at_once_is_handled_once(client, admin_headers, order):
    notice_id = _noticed(client, order=order["token"], amount="250.00")
    with ThreadPoolExecutor(2) as pool:
        answers = pool.map(lambda _: _do(client, admin_headers, notice_id, "paid", amount="250", paid_on=str(_day())), range(2))
        assert sorted(a.status_code for a in answers) == [200, 409]
    payment = _data(client.get(f"{API}/sales-orders/{order['order_id']}", headers=admin_headers))["payment"]
    assert payment["paid"]["amount"] == "250.00" and len(_told()) == 1


# --- telling the customer -----------------------------------------------------------------

def test_the_answer_goes_out_once_and_uat_sends_none(client, admin_headers, live, bill):  # noqa: F811
    _data(_do(client, admin_headers, _noticed(client, bills=str(bill["id"])), "refuse", reason="ไม่พบเงิน"))
    transport = Transport()
    assert _dispatch(mode="simulate", transport=transport) == {"SIMULATED": 2} and transport.calls == []
    _data(_do(client, admin_headers, _noticed(client, bills=str(bill["id"])), "refuse", reason="ไม่พบเงินอีก"))
    assert _dispatch(transport=transport) == {"SENT": 2}
    assert ["ได้รับสลิปแล้ว" in body["messages"][0]["text"] for _, body, _ in transport.calls] == [True, False]
    (path, body, retry_key) = transport.calls[1]
    assert path == "/v2/bot/message/push" and body["to"] == USER and retry_key


@pytest.mark.parametrize("change", ["unlinked", "someone else", "blocked", "off"])
def test_nobody_else_is_told_and_the_decision_stands(client, admin_headers, live, bill, linked, change, monkeypatch):  # noqa: F811
    queued = _noticed(client, bills=str(bill["id"]))
    later = _noticed(client, bills=str(bill["id"]))
    _data(_do(client, admin_headers, queued, "refuse", reason="ไม่พบเงิน"))
    with TestingSessionLocal() as db:
        row = db.get(Customer, linked.id)
        if change in ("unlinked", "someone else"):
            row.line_user_id = None if change == "unlinked" else OTHER_USER
        elif change == "blocked":
            row.line_unfollowed_at = row.created_at
        db.commit()
    if change == "off":
        monkeypatch.setattr(settings, "outbound_mode", "off")
    assert _data(_do(client, admin_headers, later, "refuse", reason="ไม่พบเงิน"))["status"] == "REFUSED"
    assert len(_told()) == 1, "only the one from before the change"
    if change != "off":
        transport = Transport()
        assert _dispatch(transport=transport) == {"CANCELLED": 3} and transport.calls == [], "nor that the two slips are in"


def test_a_message_of_a_vanished_notice_is_not_sent():
    with TestingSessionLocal() as db, pytest.raises(payment_notice_service.line_service.CancelSend):
        payment_notice_service.build_push(db, {"payment_notice_id": 999999, "text": "x"})


def test_finding_a_notice(client, admin_headers, bill, order):
    first = _noticed(client, bills=str(bill["id"]))
    second = _noticed(client, order=order["token"], amount="250.00")

    def found(**params):
        return [i["id"] for i in _data(client.get(NOTICES, headers=admin_headers, params=params))["items"]]

    assert found() == [second, first] and found(status="DONE") == []
    assert found(search=bill["invoice_number"]) == [first] and found(search=bill["customer_snapshot"]["name"]) == [first]
    assert found(search=_seen(client, admin_headers, second)["slip"]["reference"]) == [second]
    _refused(client.get(NOTICES, headers=admin_headers, params={"status": "NEW"}), "Unknown status", 422)
    for path in ("999999", "999999/slip"):
        assert client.get(f"{NOTICES}/{path}", headers=admin_headers).status_code == 404
    assert _do(client, admin_headers, 999999, "refuse", reason="x").status_code == 404


# --- the migration ------------------------------------------------------------------------

def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zg1a00000001")
    before = _objects(migration_engine)
    _move(migration_engine, "zh1a00000001")
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO sales_orders (id, so_number, status) VALUES (1, 'SO-1', 'DRAFT')"))
        connection.execute(text(
            "INSERT INTO payment_notices (sales_order_id, amount, paid_on, file_name, content_type, original_size, sha256, "
            "content) VALUES (1, 10, '2026-12-01', 'a.jpg', 'image/jpeg', 1, 'x', 'x')"))
    with pytest.raises(Exception, match="restore a backup"):
        _move(migration_engine, "zg1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM payment_notices"))
    _move(migration_engine, "zg1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
