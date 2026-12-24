"""Goods that come back to the counter, and the money given back for them, in one transaction.

Without it an admin takes three steps on three pages. A refund makes the same documents:
the goods go back to the lots they were sold from (sales return), the invoice gets an
adjustment note, and the money leaves the drawer of the shift. The receipt of the sale
stays as it is: an invoice counts as paid by its receipts less its refunds.

- A line comes back at what was paid for it, its discounts included. The last of a line
  takes all that is left of it, but never more than its price: a carton for 10.00 that comes
  back as three single pieces is 3.33 each.
- A cashier needs an admin's approval for every refund, whoever sold the goods.
- One request id is one refund, like a sale.
- Goods go back on sale. What is damaged is taken out with a stock adjustment afterwards.
- A refund can't be undone, and money sent back by transfer is not matched with the bank statement.

Locks, in the order the rest of the app takes them: request id, shift, order, invoice,
products and balances, ADJ number, JV number (gl_document_posting: last).
"""
import hashlib
import json
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.money import line_amount, round_money
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AdjustmentNote,
    AdjustmentNoteItem,
    AuditLog,
    CounterRefund,
    CounterSale,
    Invoice,
    InvoiceItem,
    PaymentReceipt,
    SalesOrder,
    User,
)
from app.repositories.inventory_movement_repository import InventoryMovementRepository
from app.repositories.sales_order_repository import SalesOrderRepository
from app.repositories.stock_balance_repository import StockBalanceRepository
from app.schemas.counter_sale_schema import RefundInput
from app.schemas.sales_return_schema import SalesReturnCreate, SalesReturnItemCreate
from app.services import (
    counter_approval,
    counter_shift_service,
    document_pdf,
    gl_document_posting,
    invoice_service,
    product_unit_service,
    sales_order_service,
)
from app.services.adjustment_visibility import is_admin

ZERO = Decimal("0.00")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


# ================================================================ what can come back


@dataclass(frozen=True)
class _Line:
    """One line of the bill, and what of it has come back or was taken off its price since."""
    item: InvoiceItem
    returned: Decimal       # quantity paid back already
    taken: Decimal          # amount of every issued adjustment
    left: Decimal           # quantity that can still come back

    def amount(self, quantity: Decimal) -> Decimal:
        rest = self.item.line_total - self.taken
        amount = rest if self.returned + quantity == self.item.quantity else min(
            rest, round_money(self.item.line_total * quantity / self.item.quantity))
        return min(amount, line_amount(quantity, self.item.unit_price, factor=self.item.unit_factor))


def _lines(db: Session, sale: CounterSale, invoice: Invoice) -> list[_Line]:
    adjusted = {item_id: (Decimal(quantity), Decimal(amount)) for item_id, quantity, amount in db.execute(
        select(AdjustmentNoteItem.invoice_item_id,
               func.coalesce(func.sum(AdjustmentNoteItem.quantity).filter(
                   AdjustmentNote.sales_return_receipt_id.is_not(None)), 0),
               func.sum(AdjustmentNoteItem.line_total))
        .join(AdjustmentNote, AdjustmentNote.id == AdjustmentNoteItem.adjustment_note_id)
        .where(AdjustmentNote.invoice_id == invoice.id, AdjustmentNote.status == "ISSUED")
        .group_by(AdjustmentNoteItem.invoice_item_id))}
    # Goods can also come back on the sales order page, without money. Those can't come back twice.
    so_number = db.scalar(select(SalesOrder.so_number).where(SalesOrder.id == sale.sales_order_id))
    repo, product_left = SalesOrderRepository(db), defaultdict(Decimal)
    for item in invoice.items:
        product_left[item.product_id] += item.quantity
    for product_id in product_left:
        product_left[product_id] -= repo.get_returned_quantity(so_number, product_id)
    lines = []
    for item in invoice.items:
        returned, taken = adjusted.get(item.id, (Decimal("0"), ZERO))
        left = max(min(item.quantity - returned, product_left[item.product_id]), Decimal("0"))
        product_left[item.product_id] -= left
        lines.append(_Line(item, returned, taken, left))
    return lines


def sale_by_receipt_service(db: Session, receipt_number: str) -> dict:
    """A sale found by the number on its receipt, with what of it can still come back."""
    found = db.execute(
        select(CounterSale, PaymentReceipt, User.username)
        .join(PaymentReceipt, PaymentReceipt.id == CounterSale.payment_receipt_id)
        .join(User, User.id == CounterSale.sold_by_user_id)
        .where(PaymentReceipt.receipt_number == receipt_number.upper())).one_or_none()
    if found is None:
        _error("No counter sale has this receipt number", status.HTTP_404_NOT_FOUND)
    sale, receipt, seller = found
    refunds = db.execute(
        select(CounterRefund, AdjustmentNote.adjustment_number)
        .join(AdjustmentNote, AdjustmentNote.id == CounterRefund.adjustment_note_id)
        .where(CounterRefund.counter_sale_id == sale.id).order_by(CounterRefund.id))
    return {
        "id": sale.id, "receipt_number": receipt.receipt_number, "sold_at": sale.sold_at, "sold_by": seller,
        "payment_method": receipt.method, "amount_due": sale.amount_due, "voided": receipt.status == "VOID",
        "customer_name": (receipt.customer_snapshot or {}).get("name"),
        "lines": [{
            "invoice_item_id": line.item.id, "description": line.item.description, "quantity": line.item.quantity,
            "unit_price": line.item.unit_price, "discount_amount": line.item.discount_amount,
            "line_total": line.item.line_total, **product_unit_service.unit_of(line.item),
            "returned_quantity": line.returned, "taken_amount": line.taken, "left_quantity": line.left,
        } for line in _lines(db, sale, db.get(Invoice, sale.invoice_id))],
        "refunds": [{"id": r.id, "number": number, "amount": r.amount, "method": r.method,
                     "refunded_at": r.refunded_at} for r, number in refunds],
    }


# ================================================================ the refund


def _fingerprint(sale_id: int, data: RefundInput) -> str:
    asked = data.model_dump(mode="json", exclude={"client_request_id", "approval"})
    return hashlib.sha256(json.dumps({"sale": sale_id, **asked}, sort_keys=True).encode()).hexdigest()


def refund_service(db: Session, sale_id: int, data: RefundInput, user: User) -> dict:
    """Take goods back and give the money back, or say what was done when this request was sent before."""
    fingerprint = _fingerprint(sale_id, data)
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(data.client_request_id, 0))))
        refund = db.scalar(select(CounterRefund).where(CounterRefund.client_request_id == data.client_request_id))
        repeated = refund is not None
        if refund is None:
            refund = _refund(db, sale_id, data, fingerprint, user)
        elif refund.refunded_by_user_id != user.id:
            _error("This request id was already used by another person")
    note = db.get(AdjustmentNote, refund.adjustment_note_id)
    return {"id": refund.id, "number": note.adjustment_number, "amount": refund.amount, "method": refund.method,
            "refunded_at": refund.refunded_at, "repeated": repeated,
            "differs": refund.request_fingerprint != fingerprint}


def _refund(db: Session, sale_id: int, data: RefundInput, fingerprint: str, user: User) -> CounterRefund:
    shift = counter_shift_service.working_shift(db, user)
    sale = db.get(CounterSale, sale_id)
    if sale is None:
        _error("Counter sale not found", status.HTTP_404_NOT_FOUND)
    approver = counter_approval.approver(
        db, counter_approval.Matter(counter_approval.REFUND, data.client_request_id, sale.id), data.expected_amount,
        user, data.approval)

    order_repo = SalesOrderRepository(db)
    order = sales_order_service._get_required_sales_order_for_update(order_repo, sale.sales_order_id)
    invoice = invoice_service._lock(db, Invoice, sale.invoice_id, "Invoice")
    receipt = db.get(PaymentReceipt, sale.payment_receipt_id, populate_existing=True)  # a void waits for the invoice
    if receipt.status != "ISSUED" or invoice.status != "ISSUED":
        _error("This sale was cancelled, so there is nothing to give back")

    lines, back = {line.item.id: line for line in _lines(db, sale, invoice)}, []
    for asked in data.items:
        line = lines.get(asked.invoice_item_id)
        if line is None:
            _error("This is not a line of the sale", status.HTTP_422_UNPROCESSABLE_CONTENT)
        if asked.quantity > line.left:
            _error(f"{line.item.description}: only {line.left.quantize(Decimal('0.001'))} can still come back")
        back.append((line.item, asked.quantity, line.amount(asked.quantity)))
    total = sum((amount for _, _, amount in back), ZERO)
    if total != data.expected_amount:
        _error(f"The money to give back is {total}, not {data.expected_amount}")

    per_product: dict[int, Decimal] = defaultdict(Decimal)
    for item, quantity, _ in back:
        per_product[item.product_id] += quantity
    returned = sales_order_service.take_back(
        db, order_repo, StockBalanceRepository(db), InventoryMovementRepository(db), order,
        SalesReturnCreate(items=[SalesReturnItemCreate(product_id=product_id, quantity=quantity, reason=data.reason)
                                 for product_id, quantity in per_product.items()]),
        user, f"counter-refund:{data.client_request_id}")
    db.flush()
    note = invoice_service.add_refund_note(db, invoice, returned, back, data.reason, user)
    if note.grand_total != total:  # counter prices include VAT, so the two are the same by design
        raise RuntimeError(f"adjustment note {note.grand_total} for a refund of {total}")

    refund = CounterRefund(
        client_request_id=data.client_request_id, request_fingerprint=fingerprint, counter_sale_id=sale.id,
        sales_return_receipt_id=returned.id, adjustment_note_id=note.id, shift_id=shift.id, method=data.method,
        amount=total, refunded_by_user_id=user.id, approved_by_user_id=approver)
    db.add(refund)
    db.flush()
    db.refresh(refund)
    db.add(AuditLog(username=user.username, action="COUNTER_REFUND", table_name="counter_refunds", record_id=refund.id,
                    description=f"{receipt.receipt_number}, {note.adjustment_number}: {refund.amount} {refund.method}, "
                                f"approved by {db.get(User, approver).username}. Reason: {data.reason}"[:500]))
    for source, document in (("SALES_RETURN", returned), ("ADJUSTMENT_NOTE", note), ("COUNTER_REFUND", refund)):
        gl_document_posting.document_recorded(db, source, document.id, user)
    return refund


def refund_slip_service(db: Session, refund_id: int, user: User) -> tuple[bytes, str]:
    """The 80 mm slip the customer signs. A cashier can only see their own refunds."""
    refund = db.get(CounterRefund, refund_id)
    if refund is None or not (is_admin(user) or refund.refunded_by_user_id == user.id):
        _error("Refund not found", status.HTTP_404_NOT_FOUND)
    return document_pdf.refund_slip(db, refund)
