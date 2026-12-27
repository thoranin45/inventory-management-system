"""What a customer has paid for a sales order.

A shop is often paid before it ships, while the invoice and its receipt can only
be made after shipping. Until then an Admin marks the order as paid: how much,
when, how, with the slip kept on the order. The mark is a reminder of our own.
It posts nothing to the ledger, settles no invoice and is not a receipt; the
receipt is still recorded on the invoice, which is what the accounts go by.
"""
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from fastapi import status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.money import Line, document_totals
from app.core.unit_of_work import UnitOfWork
from app.models import (AuditLog, Invoice, PaymentNotice, PaymentReceipt, PaymentReceiptAllocation, SalesOrder,
                        SalesOrderItem, User)
from app.schemas.sales_order_schema import SalesOrderPaid
from app.services import invoice_service, quotation_service

ZERO = Decimal("0.00")
PAID_FIELDS = ("paid_amount", "paid_on", "paid_method", "paid_marked_at", "paid_marked_by_user_id")


def _money(value: Decimal) -> str:
    return format(value, ".2f")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def paid_mark(order: SalesOrder) -> dict | None:
    if order.paid_amount is None:
        return None
    return {"amount": _money(order.paid_amount), "paid_on": order.paid_on, "method": order.paid_method}


def _settled(db: Session, order_ids: list[int]) -> set[int]:
    """Orders whose issued invoice has nothing left to pay."""
    if not order_ids:
        return set()
    return set(db.scalars(select(Invoice.sales_order_id).where(
        Invoice.sales_order_id.in_(order_ids), Invoice.status == "ISSUED",
        invoice_service.balance_expression() <= 0)))


def amounts_due(db: Session, order_ids: list[int]) -> dict[int, Decimal]:
    """What each customer owes: the issued invoice, or what one made now would come to, VAT included."""
    if not order_ids:
        return {}
    due = {row.sales_order_id: row.grand_total for row in db.execute(
        select(Invoice.sales_order_id, Invoice.grand_total).where(
            Invoice.sales_order_id.in_(order_ids), Invoice.status == "ISSUED"))}
    lines: dict[int, list[Line]] = {order_id: [] for order_id in order_ids if order_id not in due}
    if lines:
        for item in db.execute(select(SalesOrderItem.sales_order_id, SalesOrderItem.quantity, SalesOrderItem.unit_price,
                                      SalesOrderItem.discount_amount, SalesOrderItem.unit_factor)
                               .where(SalesOrderItem.sales_order_id.in_(lines))):
            lines[item.sales_order_id].append(
                Line(item.quantity, item.unit_price, item.discount_amount, item.unit_factor))
        for order_id, fee in db.execute(select(SalesOrder.id, SalesOrder.delivery_fee).where(
                SalesOrder.id.in_(lines), SalesOrder.delivery_fee.is_not(None))):
            lines[order_id].append(Line(Decimal(1), fee))
        vat = quotation_service._vat_settings(db)
        own_way = dict(db.execute(select(SalesOrder.id, SalesOrder.prices_include_vat).where(
            SalesOrder.id.in_(lines), SalesOrder.prices_include_vat.is_not(None))).all())
        for order_id, own in lines.items():
            includes = own_way.get(order_id, vat["prices_include_vat"])
            due[order_id] = document_totals(own, **{**vat, "prices_include_vat": includes}).grand_total
    return due


def payment_states(db: Session, orders: list[SalesOrder]) -> dict[int, str | None]:
    """RECORDED: the invoice is settled, so the money is in the books. Else what the mark
    says: MARKED for all that is due, PART for less."""
    settled = _settled(db, [o.id for o in orders])
    marked = [o for o in orders if o.paid_amount is not None and o.id not in settled]
    due = amounts_due(db, [o.id for o in marked])
    states: dict[int, str | None] = {o.id: "RECORDED" if o.id in settled else None for o in orders}
    states.update((o.id, "PART" if o.paid_amount < due[o.id] else "MARKED") for o in marked)
    return states


def issued_invoice(db: Session, order_id: int) -> Invoice | None:
    return db.scalar(select(Invoice).where(Invoice.sales_order_id == order_id, Invoice.status == "ISSUED"))


def left_on_invoice(db: Session, invoice: Invoice) -> Decimal:
    """What the customer still has to pay. The paid mark of the order counts until a receipt says the same."""
    left = invoice_service.invoice_balance(db, invoice)
    if invoice.sales_order_id is not None and invoice_service.paid_total(db, invoice.id) == 0:
        left -= db.scalar(select(SalesOrder.paid_amount).where(SalesOrder.id == invoice.sales_order_id)) or 0
    return max(left, ZERO)


def left_on_order(db: Session, order: SalesOrder) -> Decimal:
    invoice = issued_invoice(db, order.id)
    if invoice is not None:
        return left_on_invoice(db, invoice)
    return max(amounts_due(db, [order.id])[order.id] - (order.paid_amount or 0), ZERO)


def notices_of_order(order_id: int):
    """SQL: payment notices for this order, sent with its link or for its invoice."""
    return or_(PaymentNotice.sales_order_id == order_id, PaymentNotice.invoices.any(Invoice.sales_order_id == order_id))


def told_to_customer(db: Session, left: Decimal, about: Any) -> dict:
    """How a customer sees one thing to pay. ``about`` picks the payment notices for it.

    DUE, CHECKING (the shop has a slip to look at) or PAID. ``refused``: why the last slip did not do.
    """
    last = db.execute(select(PaymentNotice.status, PaymentNotice.refuse_reason).where(about)
                      .order_by((PaymentNotice.status == "WAITING").desc(), PaymentNotice.id.desc()).limit(1)).first()
    state = "PAID" if left == 0 else "CHECKING" if last and last.status == "WAITING" else "DUE"
    return {"state": state, "left": left, "refused": last.refuse_reason if last and state == "DUE" else None}


def payment_view(db: Session, order: SalesOrder) -> dict:
    mark = paid_mark(order)
    if mark is not None:
        mark["marked_at"] = order.paid_marked_at
        mark["marked_by"] = db.scalar(select(User.username).where(User.id == order.paid_marked_by_user_id))
    receipts = db.execute(
        select(PaymentReceipt.id, PaymentReceipt.receipt_number)
        .join(PaymentReceiptAllocation, PaymentReceiptAllocation.payment_receipt_id == PaymentReceipt.id)
        .join(Invoice, Invoice.id == PaymentReceiptAllocation.invoice_id)
        .where(Invoice.sales_order_id == order.id, PaymentReceipt.status == "ISSUED").order_by(PaymentReceipt.id)
    ).all()
    return {"state": payment_states(db, [order])[order.id], "amount_due": _money(amounts_due(db, [order.id])[order.id]),
            "paid": mark, "receipts": [{"id": r.id, "receipt_number": r.receipt_number} for r in receipts]}


def locked_order(db: Session, order_id: int) -> SalesOrder:
    order = db.execute(select(SalesOrder).where(SalesOrder.id == order_id).with_for_update()).scalar_one_or_none()
    if order is None:
        _error("Sales Order not found", status.HTTP_404_NOT_FOUND)
    return order


def _audit(db: Session, order: SalesOrder, user: Any, action: str, detail: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="sales_orders", record_id=order.id,
                    description=f"{order.so_number}: {order.status} -> {order.status}. {detail}"))


def _said(order: SalesOrder) -> str:
    return f"{_money(order.paid_amount)} on {order.paid_on}, {order.paid_method}"


def set_mark(db: Session, order: SalesOrder, data: SalesOrderPaid, user: Any) -> None:
    """On an order the caller has locked, in the caller's transaction."""
    if data.paid_on > batch_eligibility.business_today():
        _error("The payment date can't be in the future", status.HTTP_422_UNPROCESSABLE_CONTENT)
    if order.status == "CANCELLED":
        _error("The order is cancelled")
    before = _said(order) if order.paid_amount is not None else "none"
    order.paid_amount, order.paid_on, order.paid_method = data.amount, data.paid_on, data.method
    if _said(order) == before:
        return
    order.paid_marked_at, order.paid_marked_by_user_id = datetime.now(timezone.utc), user.id
    _audit(db, order, user, "MARK_ORDER_PAID", f"Paid: {before} -> {_said(order)}")


def mark_paid_service(db: Session, order_id: int, data: SalesOrderPaid, user: Any) -> None:
    """Set the mark, or correct it."""
    with UnitOfWork(db):
        set_mark(db, locked_order(db, order_id), data, user)


def clear_paid_service(db: Session, order_id: int, user: Any) -> None:
    """Take the mark off, also from a cancelled order whose money went back. The files stay."""
    with UnitOfWork(db):
        order = locked_order(db, order_id)
        if order.paid_amount is None:
            return
        before = _said(order)
        for name in PAID_FIELDS:
            setattr(order, name, None)
        _audit(db, order, user, "CLEAR_ORDER_PAID", f"Paid: {before} -> none")
