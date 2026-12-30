"""What a customer has to pay, and telling the shop that it is paid (Next.js: /shop?view=bills and view=pay).

Two things can be paid: an order the shop has confirmed, by whoever has the order's link; and bills, by the
LINE or Facebook account that is linked to the customer. Only the shop links an account, with a link code or
while checking an order: a phone number or an order by itself never does.

A slip sent here makes a :class:`~app.models.PaymentNotice` and nothing else. No balance, paid mark or receipt
changes until a person has seen the money (payment_notice_service).
"""
import base64
from datetime import date
from decimal import Decimal
from typing import NoReturn

from fastapi import UploadFile
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import Customer, Invoice, PaymentNotice, SalesOrder
from app.services import (
    attachment_service,
    invoice_service,
    line_service,
    order_payment_service,
    order_status_service,
    payment_notice_service,
)
from app.services.customer_chat import FACEBOOK, LINE, Account, linked_to
from app.services.document_pdf import KINDS, promptpay_for
from app.services.promptpay import png
from app.services.slip_qr import Slip

MAX_BILLS = 50
MAX_WAITING = 5  # slips of one order or one customer that nobody has looked at yet
ALREADY = "The shop already has this slip"


def _error(message: str, code: int = 409) -> NoReturn:
    raise AppException(message, code)


# ---------------------------------------------------------------- what is there to pay


def _linked(db: Session, account: Account | None) -> dict[int, str]:
    """The customers this account is linked to, usually one."""
    if account is None:
        return {}
    return dict(db.execute(select(Customer.id, Customer.customer_name).where(linked_to(account))).all())


def _told(db: Session, invoice: Invoice) -> dict:
    about = (PaymentNotice.invoices.any(Invoice.id == invoice.id) if invoice.sales_order_id is None
             else order_payment_service.notices_of_order(invoice.sales_order_id))
    return order_payment_service.told_to_customer(db, order_payment_service.left_on_invoice(db, invoice), about)


def bills_service(db: Session, account: Account | None) -> dict:
    """Confirmed orders this account sent that are not paid, and the unpaid bills of its customers."""
    customers = _linked(db, account)
    today = batch_eligibility.business_today()
    invoices = db.scalars(select(Invoice).where(
        Invoice.customer_id.in_(customers), Invoice.status == "ISSUED", invoice_service.balance_expression() > 0)
        .order_by(Invoice.due_date.asc().nulls_last(), Invoice.id).limit(MAX_BILLS)).all() if customers else []
    bills = [{"id": i.id, "number": i.invoice_number, "customer_id": i.customer_id,
              "customer_name": customers[i.customer_id], "issue_date": i.issue_date, "due_date": i.due_date,
              "overdue": i.due_date is not None and i.due_date < today, "total": i.grand_total, **_told(db, i)}
             for i in invoices]
    billed = {i.sales_order_id for i in invoices}
    orders = [{"id": o["id"], "token": o["token"], "so_number": o["so_number"], "received_at": o["received_at"],
               **o["payment"]}
              for o in (order_status_service.my_orders_service(db, account) if account else [])
              if o["payment"] and o["payment"]["state"] != "PAID" and o["sales_order_id"] not in billed]
    return {"signed_in": account is not None, "linked": bool(customers), "orders": orders,
            "bills": [b for b in bills if b["state"] != "PAID"]}


def _bills(db: Session, account: Account | None, invoice_ids: list[int]) -> list[Invoice]:
    """The chosen bills, when every one is this customer's and still to be paid."""
    customers = _linked(db, account)
    found = db.scalars(select(Invoice).where(Invoice.id.in_(invoice_ids), Invoice.customer_id.in_(customers),
                                             Invoice.status == "ISSUED").order_by(Invoice.id)).all() if customers else []
    if not found or len(found) != len(set(invoice_ids)):
        _error("Bill not found", 404)
    if len({i.customer_id for i in found}) > 1:
        _error("Pay the bills of one customer at a time", 422)
    return list(found)


def bill_pdf_service(db: Session, account: Account | None, invoice_id: int) -> tuple[bytes, str]:
    (invoice,) = _bills(db, account, [invoice_id])
    return KINDS["invoice"].render(db, invoice), f"{invoice.invoice_number}.pdf"


def link_service(db: Session, account: Account | None, code: str) -> dict:
    """The shop's link code typed on the page does what sending it in the chat does."""
    if account is None:
        _error("Sign in first", 401)
    parsed = line_service.parse_code(code)
    with UnitOfWork(db):
        outcome = line_service.use_link_code(db, account, parsed[0], f"{account.channel.lower()}-page") if parsed else "unknown"
    if outcome not in ("linked", "already"):
        _error("This code is wrong or no longer works. Ask the shop for a new one", 422)
    return bills_service(db, account)


# ---------------------------------------------------------------- paying


def _payable_order(db: Session, token: str) -> tuple[int, SalesOrder]:
    row, order = order_status_service.find_order(db, token)
    if order is None or order.status in ("DRAFT", "CANCELLED"):
        _error("The shop has not confirmed this order, so there is nothing to pay yet")
    return row.id, order


def ask_service(db: Session, account: Account | None, token: str | None, invoice_ids: list[int]) -> dict:
    """How much, to which PromptPay, and whether the shop is already looking at a slip."""
    if token is not None:
        order_id, order = _payable_order(db, token)
        told = order_payment_service.told_to_customer(
            db, order_payment_service.left_on_order(db, order), order_payment_service.notices_of_order(order.id))
        about = {"order_id": order_id, "numbers": [order.so_number]}
    else:
        bills = _bills(db, account, invoice_ids)
        each = [_told(db, invoice) for invoice in bills]
        left = sum((one["left"] for one in each), Decimal("0.00"))
        states = {one["state"] for one in each}
        told = {"left": left, "refused": next((one["refused"] for one in each if one["refused"]), None),
                "state": "PAID" if left == 0 else "CHECKING" if "CHECKING" in states else "DUE"}
        about = {"order_id": None, "numbers": [invoice.invoice_number for invoice in bills]}
    pay = promptpay_for(db, told["left"])
    return {**about, **told, "promptpay": pay and {
        "id": pay.target_display, "payee": pay.payee,
        "qr": f"data:image/png;base64,{base64.b64encode(png(pay.payload)).decode()}"}}


def _received(notice: PaymentNotice, repeated: bool) -> dict:
    return {"id": notice.id, "repeated": repeated}


def send_slip_service(db: Session, account: Account | None, token: str | None, invoice_ids: list[int],
                      amount: Decimal, paid_on: date, file: UploadFile) -> dict:
    """The same slip for the same thing again, as after a lost answer, is the notice already there. A slip
    the shop has for anything else is refused."""
    if paid_on > batch_eligibility.business_today():
        _error("The payment date can't be in the future", 422)
    kept = attachment_service.stored_file(file, slips=True)
    slip = Slip(kept["slip_bank"], kept["slip_reference"]) if kept["slip_reference"] else None
    try:
        with UnitOfWork(db):
            if token is not None:
                order, bills = _payable_order(db, token)[1], []
                about = {"sales_order_id": order.id}
                db.execute(select(SalesOrder.id).where(SalesOrder.id == order.id).with_for_update())
            else:
                bills = _bills(db, account, invoice_ids)
                about = {"customer_id": bills[0].customer_id}
                db.execute(select(Customer.id).where(Customer.id == about["customer_id"]).with_for_update())
            same = PaymentNotice.sha256 == kept["sha256"]
            if slip:
                same |= (PaymentNotice.slip_bank == slip.bank) & (PaymentNotice.slip_reference == slip.reference)
            before = db.scalar(select(PaymentNotice).where(same, PaymentNotice.status != "REFUSED").limit(1))
            if before is not None:
                if before.status == "WAITING" and all(getattr(before, k) == v for k, v in about.items()) \
                        and {i.id for i in before.invoices} == {i.id for i in bills}:
                    return _received(before, True)
                _error(ALREADY)
            if attachment_service.slip_is_on(db, kept["sha256"], slip):
                _error(ALREADY)
            (name, value), = about.items()
            waiting = db.scalar(select(func.count()).select_from(PaymentNotice).where(
                getattr(PaymentNotice, name) == value, PaymentNotice.status == "WAITING"))
            if waiting >= MAX_WAITING:
                _error("The shop has several slips from you to check. Wait for an answer first")
            notice = PaymentNotice(
                **about, **kept, amount=amount, paid_on=paid_on, status="WAITING", invoices=bills,
                line_user_id=account.user_id if account and account.channel == LINE else None,
                messenger_user_id=account.user_id if account and account.channel == FACEBOOK else None)
            db.add(notice)
            db.flush()
            payment_notice_service.tell_slip(db, notice)
            return _received(notice, False)
    except IntegrityError:  # the same slip, sent twice at the same moment
        _error(ALREADY)
