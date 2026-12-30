"""Payments customers told the shop of, with a slip, until a person has found the money (Admin only).

    WAITING --the money is there--> DONE
            --it is not------------> REFUSED   (the customer reads why, and may send the slip again)

A slip can be forged, so it never makes a receipt. The receipt comes from the money in the bank: it is
recorded as always (payment_service), here only together with a bank transaction of the same amount, and that
closes the notice. A receipt someone recorded before can close it too. An order that has no invoice yet gets
its paid mark (order_payment_service), which is no receipt and stays out of the ledger.

The slip is then kept with the receipt or the order. The customer is told in LINE or Messenger that the slip
is in, and what came of it.

Locks: the document first (order, invoices, receipt, bank transaction), the notice last.
"""
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import NoReturn

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AuditLog,
    BankAccount,
    BankTransaction,
    ChatOrder,
    Customer,
    Invoice,
    PaymentNotice,
    PaymentReceipt,
    PaymentReceiptAllocation,
    SalesOrder,
    User,
)
from app.schemas.sales_order_schema import SalesOrderPaid
from app.services import (
    attachment_service,
    customer_chat,
    invoice_service,
    line_order_service,
    line_service,
    order_payment_service,
    order_status_service,
)
from app.services.customer_chat import LINE, Account, Link, News, Reach, Template
from app.services.slip_qr import Slip

ABOUT = "payment"
PAYMENT_EVENT = f"line.{ABOUT}"
STATUSES = ("WAITING", "DONE", "REFUSED")
NEAR_DAYS = 7  # between the day the customer gives and the day of the bank
MAX_FOUND = 5
_NAMESPACE = uuid.UUID("0d5d6f0e-3f0b-4c55-9d0e-0f4b8a1c6a35")


def _error(message: str, code: int = 409) -> NoReturn:
    raise AppException(message, code)


# ---------------------------------------------------------------- what it is about


def _order_of(db: Session, notice: PaymentNotice) -> SalesOrder | None:
    return db.get(SalesOrder, notice.sales_order_id) if notice.sales_order_id else None


def _bills_of(db: Session, notice: PaymentNotice) -> list[Invoice]:
    """The bills the money is for now. An order paid before it was invoiced has none until then."""
    if notice.sales_order_id is None:
        return list(notice.invoices)
    invoice = order_payment_service.issued_invoice(db, notice.sales_order_id)
    return [invoice] if invoice else []


def _slip(notice: PaymentNotice) -> Slip | None:
    return Slip(notice.slip_bank, notice.slip_reference) if notice.slip_reference else None


# ---------------------------------------------------------------- the list


def _money_in(db: Session, notices: list[PaymentNotice]) -> dict[int, list[dict]]:
    """Per waiting notice: money of that very amount that came in around that day and has no document yet."""
    waiting = [n for n in notices if n.status == "WAITING"]
    if not waiting:
        return {}
    near = timedelta(days=NEAR_DAYS)
    rows = db.execute(select(BankTransaction, BankAccount.name)
                      .join(BankAccount, BankAccount.id == BankTransaction.bank_account_id)
                      .where(BankTransaction.status == "OPEN", BankTransaction.direction == "IN",
                             BankTransaction.amount.in_({n.amount for n in waiting}),
                             BankTransaction.day >= min(n.paid_on for n in waiting) - near,
                             BankTransaction.day <= max(n.paid_on for n in waiting) + near)
                      .order_by(BankTransaction.id)).all()
    found = {}
    for notice in waiting:
        fits = [(abs(row.day - notice.paid_on), row, name) for row, name in rows
                if row.amount == notice.amount and abs(row.day - notice.paid_on) <= near]
        fits.sort(key=lambda one: one[0])
        found[notice.id] = [{"id": row.id, "bank_account_name": name, "day": row.day, "clock": row.clock,
                             "amount": row.amount, "description": row.description} for _, row, name in fits]
    return found


def _rows(db: Session):
    return (db.query(PaymentNotice, SalesOrder.so_number, Customer.id, Customer.customer_name, User.username,
                     PaymentReceipt.receipt_number)
            .outerjoin(SalesOrder, SalesOrder.id == PaymentNotice.sales_order_id)
            .outerjoin(Customer, Customer.id == func.coalesce(PaymentNotice.customer_id, SalesOrder.customer_id))
            .outerjoin(User, User.id == PaymentNotice.handled_by_user_id)
            .outerjoin(PaymentReceipt, PaymentReceipt.id == PaymentNotice.payment_receipt_id))


def _view(row, money_in: list[dict]) -> dict:
    notice, so_number, customer_id, customer_name, handled_by, receipt_number = row
    fields = ("id", "status", "amount", "paid_on", "created_at", "refuse_reason", "handled_at")
    return {
        **{name: getattr(notice, name) for name in fields}, "handled_by": handled_by,
        "customer_id": customer_id, "customer_name": customer_name,
        "sales_order": {"id": notice.sales_order_id, "number": so_number} if notice.sales_order_id else None,
        "invoices": [{"id": i.id, "number": i.invoice_number} for i in notice.invoices],
        "receipt": {"id": notice.payment_receipt_id, "number": receipt_number} if notice.payment_receipt_id else None,
        "slip": _slip(notice), "money_in_count": len(money_in),
    }


def list_service(db: Session, params: ListParams) -> dict:
    query = _rows(db)
    if params.search:
        text = params.search
        query = query.filter(or_(
            SalesOrder.so_number.icontains(text, autoescape=True),
            Customer.customer_name.icontains(text, autoescape=True),
            PaymentNotice.slip_reference.icontains(text, autoescape=True),
            PaymentNotice.invoices.any(Invoice.invoice_number.icontains(text, autoescape=True))))
    if params.status:
        if params.status not in STATUSES:
            _error(f"Unknown status: {params.status}", 422)
        query = query.filter(PaymentNotice.status == params.status)
    rows, total = paginate(query, params, resolve_ordering(params, {"id": PaymentNotice.id}, "id", PaymentNotice.id))
    found = _money_in(db, [row[0] for row in rows])
    return paginated_body([_view(row, found.get(row[0].id, [])) for row in rows], total, params,
                          "Payment notices retrieved")


# ---------------------------------------------------------------- one of them


def _receipts_for(db: Session, bills: list[Invoice]) -> list[dict]:
    """Receipts of these bills that no notice has yet: someone may have recorded the money already."""
    if not bills:
        return []
    taken = select(PaymentNotice.payment_receipt_id).where(PaymentNotice.payment_receipt_id.is_not(None))
    rows = db.scalars(select(PaymentReceipt).where(
        PaymentReceipt.status == "ISSUED", PaymentReceipt.method != "CASH", PaymentReceipt.id.not_in(taken),
        PaymentReceipt.id.in_(select(PaymentReceiptAllocation.payment_receipt_id)
                              .where(PaymentReceiptAllocation.invoice_id.in_([i.id for i in bills]))))
        .order_by(PaymentReceipt.id.desc()).limit(MAX_FOUND))
    return [{"id": r.id, "number": r.receipt_number, "amount": r.amount_total, "received_date": r.received_date}
            for r in rows]


def detail_service(db: Session, notice_id: int) -> dict:
    row = _rows(db).filter(PaymentNotice.id == notice_id).populate_existing().first()
    if row is None:
        _error("Payment notice not found", 404)
    notice = row[0]
    waiting = notice.status == "WAITING"
    money_in = _money_in(db, [notice]).get(notice.id, [])
    order, bills = _order_of(db, notice), _bills_of(db, notice)
    left = (order_payment_service.left_on_order(db, order) if order is not None
            else sum((order_payment_service.left_on_invoice(db, i) for i in bills), Decimal("0.00")))
    return phase8_json({
        **_view(row, money_in), "file_name": notice.file_name, "content_type": notice.content_type,
        # RECEIPT: a receipt for these bills. PAID_MARK: the order has no invoice to make one for.
        "makes": "RECEIPT" if bills else "PAID_MARK", "left": left,
        "order_cancelled": order is not None and order.status == "CANCELLED",
        "bills": [{"id": i.id, "number": i.invoice_number, "status": i.status, "due_date": i.due_date,
                   "balance": invoice_service.invoice_balance(db, i) if i.status == "ISSUED" else None} for i in bills],
        "money_in": money_in[:MAX_FOUND],
        "receipts": _receipts_for(db, bills) if waiting else [],
        "also_on": attachment_service.slip_is_on(db, notice.sha256, _slip(notice), notice.sales_order_id)
        if waiting else [],
        **_reach_view(db, notice),
    })


def slip_service(db: Session, notice_id: int) -> tuple[bytes, str, str]:
    """(bytes, content type, file name)"""
    notice = db.get(PaymentNotice, notice_id)
    if notice is None:
        _error("Payment notice not found", 404)
    return notice.content, notice.content_type, notice.file_name


# ---------------------------------------------------------------- what came of it


def _lock_waiting(db: Session, notice_id: int) -> PaymentNotice:
    notice = db.execute(select(PaymentNotice).where(PaymentNotice.id == notice_id).with_for_update()
                        .execution_options(populate_existing=True)).scalar_one_or_none()
    if notice is None:
        _error("Payment notice not found", 404)
    if notice.status != "WAITING":
        _error("Someone has already handled this payment notice")
    return notice


def _handled(db: Session, notice: PaymentNotice, status: str, user: User, detail: str) -> None:
    notice.status = status
    notice.handled_at, notice.handled_by_user_id = datetime.now(timezone.utc), user.id
    db.add(AuditLog(username=user.username, action=f"PAYMENT_NOTICE_{status}", table_name="payment_notices",
                    record_id=notice.id, description=f"Payment notice {notice.id} of {notice.amount}: {detail}"[:500]))


def _kept(notice: PaymentNotice) -> dict:
    return {name: getattr(notice, name) for name in ("file_name", "content_type", "original_size", "sha256", "content",
                                                     "slip_bank", "slip_reference")}


def settle(db: Session, notice_id: int, receipt: PaymentReceipt, user: User) -> None:
    """The receipt records the money of this notice. The caller holds the receipt and owns the transaction."""
    notice = _lock_waiting(db, notice_id)
    if not {a.invoice_id for a in receipt.allocations} & {i.id for i in _bills_of(db, notice)}:
        _error("This receipt is not for the bills of the payment notice", 422)
    notice.payment_receipt_id = receipt.id
    _handled(db, notice, "DONE", user, f"receipt {receipt.receipt_number}")
    attachment_service.attach_customer_slip(db, "PAYMENT_RECEIPT", receipt, _kept(notice), user)
    _tell_received(db, notice, receipt.amount_total, user, receipt)


def use_receipt_service(db: Session, notice_id: int, receipt_id: int, user: User) -> dict:
    """The money was recorded before anyone looked here."""
    with UnitOfWork(db):
        receipt = db.execute(select(PaymentReceipt).where(PaymentReceipt.id == receipt_id)
                             .with_for_update()).scalar_one_or_none()
        if receipt is None:
            _error("Receipt not found", 404)
        if receipt.status != "ISSUED" or receipt.method == "CASH":
            _error("Only an issued receipt that was not in cash can answer a slip", 422)
        if db.scalar(select(PaymentNotice.id).where(PaymentNotice.payment_receipt_id == receipt.id)):
            _error("This receipt already answers another payment notice")
        settle(db, notice_id, receipt, user)
    return detail_service(db, notice_id)


def paid_service(db: Session, notice_id: int, data, user: User) -> dict:
    """An order without an invoice: add what came in to its paid mark. A person has seen the money."""
    with UnitOfWork(db):
        order_id = db.scalar(select(PaymentNotice.sales_order_id).where(PaymentNotice.id == notice_id))
        order = order_payment_service.locked_order(db, order_id) if order_id else None
        notice = _lock_waiting(db, notice_id)
        if order is None or _bills_of(db, notice):
            _error("This needs a receipt: choose the money in the bank it goes with")
        order_payment_service.set_mark(db, order, SalesOrderPaid(
            amount=(order.paid_amount or 0) + data.amount, paid_on=data.paid_on, method="TRANSFER"), user)
        _handled(db, notice, "DONE", user, f"{data.amount} marked as paid on {order.so_number}")
        attachment_service.attach_customer_slip(db, "SALES_ORDER", order, _kept(notice), user)
        db.flush()
        _tell_received(db, notice, data.amount, user)
    return detail_service(db, notice_id)


def refuse_service(db: Session, notice_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        notice = _lock_waiting(db, notice_id)
        notice.refuse_reason = reason
        _handled(db, notice, "REFUSED", user, reason)
        db.flush()
        about = _about_text(db, notice)
        _tell(db, notice, user, "refused", [
            f"ร้านยังยืนยันยอดโอน {line_order_service._baht(notice.amount)} ไม่ได้ครับ", about,
            f"เหตุผล: {reason}", "ส่งสลิปใหม่หรือสอบถามในแชตนี้ได้เลยครับ"],
            Template("ims_payment_refused", (line_service._money(notice.amount), about, reason)))
    return detail_service(db, notice_id)


# ---------------------------------------------------------------- telling the customer


def _chat_order(db: Session, notice: PaymentNotice) -> ChatOrder | None:
    return db.scalar(select(ChatOrder).where(ChatOrder.sales_order_id == notice.sales_order_id))


def _sender(notice: PaymentNotice) -> Account | None:
    """The account that sent the slip, when it was signed in."""
    return next((Account(channel, user_id) for channel, user_id in (
        (LINE, notice.line_user_id), (customer_chat.FACEBOOK, notice.messenger_user_id)) if user_id), None)


def reach_of(db: Session, notice: PaymentNotice) -> Reach:
    """Bills are talked about only with the account that sent the slip, while it is linked to the customer."""
    if notice.sales_order_id is not None:
        row = _chat_order(db, notice)
        return line_order_service.reach_of(db, row) if row else Reach()
    sender = _sender(notice)
    if sender is None or not _is_linked(db.get(Customer, notice.customer_id), sender):
        return Reach()
    return customer_chat.reach(db, sender)


def _is_linked(customer: Customer, account: Account | None) -> bool:
    return account is not None and customer_chat.linked_id(customer, account.channel) == account.user_id


def _reach_view(db: Session, notice: PaymentNotice) -> dict:
    reached = reach_of(db, notice)
    return {"recipient": customer_chat.state_for(reached, templated=True),
            "recipient_channel": reached.account.channel if reached.account else None}


def _about_text(db: Session, notice: PaymentNotice) -> str:
    if (order := _order_of(db, notice)) is not None:
        return f"ออเดอร์ {order.so_number}"
    return f"ใบแจ้งหนี้ {', '.join(i.invoice_number for i in notice.invoices)}"


def _tell_received(db: Session, notice: PaymentNotice, amount: Decimal, user: User,
                   receipt: PaymentReceipt | None = None) -> None:
    about, reached = _about_text(db, notice), reach_of(db, notice)
    lines, links = [f"ได้รับเงินแล้วครับ {line_order_service._baht(amount)}", about], []
    if receipt is not None:
        lines.append(f"ใบเสร็จ {receipt.receipt_number}")
        customer = db.get(Customer, receipt.customer_id)
        # Whoever has an order's link may not be the customer: the receipt shows an address and a tax id.
        if line_order_service.told(reached) and _is_linked(customer, reached.account):
            link = line_service.new_document_link(db, "payment_receipt", receipt.id, customer.id, user)
            links.append(Link("เปิดใบเสร็จ", line_service.document_url(link.id), "เปิดใบเสร็จ"))
    if notice.sales_order_id is not None and line_order_service.told(reached) and (row := _chat_order(db, notice)):
        links.append(Link(line_order_service.SEE_ORDER, order_status_service.order_url(row.id), "ดูออเดอร์"))
    _tell(db, notice, user, "received", lines,
          Template("ims_payment_received", (line_service._money(amount), about)), links)


def tell_slip(db: Session, notice: PaymentNotice) -> None:
    """Part of the customer's own sending: the slip is in, and nobody has looked at the bank yet."""
    about = _about_text(db, notice)
    _tell(db, notice, None, "slip", [
        f"ได้รับสลิปแล้วครับ {line_order_service._baht(notice.amount)}", about,
        "\nร้านกำลังตรวจว่าเงินเข้าแล้ว เสร็จแล้วจะแจ้งในแชตนี้ครับ"],
        Template("ims_slip_received", (line_service._money(notice.amount), about)))


def _tell(db: Session, notice: PaymentNotice, user: User | None, kind: str, lines: list[str], template: Template,
          links: list[Link] | None = None) -> None:
    """Part of the decision's transaction. A notice comes in once and is handled once, so its customer is told
    each once. Says nothing where the customer can't be reached, and never stands in the way."""
    reached = reach_of(db, notice)
    if line_order_service.told(reached):
        customer_chat.queue(
            db, reached.account, ABOUT, uuid.uuid5(_NAMESPACE, f"{notice.id}:slip" if kind == "slip" else str(notice.id)),
            News("\n".join(lines), tuple(links or ()), template),
            {"kind": kind, "payment_notice_id": notice.id, "requested_by": user.username if user else None})


def recipient_of(db: Session, payload: dict, channel: str) -> str:
    """The user id to send to. Raises :class:`line_service.CancelSend` when it must not go out any more."""
    notice = db.get(PaymentNotice, payload.get("payment_notice_id"))
    if notice is None:
        raise line_service.CancelSend("The payment notice no longer exists")
    return customer_chat.recipient(reach_of(db, notice), channel)


def build_push(db: Session, payload: dict) -> tuple[str, str]:
    """``(to, text)`` for LINE."""
    return recipient_of(db, payload, LINE), payload["text"]
