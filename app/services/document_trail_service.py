"""What happened to a document, and which documents came out of it.

For the page of one document: who did what and when, newest first, and the
documents it was made from or that were made from it, each with its state.

- Nothing is stored for this: the history is the audit log, so documents from
  before this page have theirs too. A note for the team is one more audit row,
  which is why it can't be changed or removed.
- One scan is one audit row. They stay on the audit page: here they would bury
  the steps.
- Whoever may open a document sees its history: the orders and transfers are
  open to the warehouse, a request to adjust stock to the one who made it, and the
  rest to an Admin only, like the files of an order.
- The history has the document's own steps and those of what came out of it. What
  it was made from is one press away and keeps its own.
"""
import re
from dataclasses import dataclass, field
from datetime import timedelta
from decimal import Decimal
from typing import Any, Literal

from fastapi import status
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.batch_eligibility import business_today
from app.core.exceptions import AdjustmentRequestForbiddenException, AppException
from app.core.pagination import phase8_json
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AdjustmentNote,
    AuditLog,
    BillingNote,
    BillingNoteItem,
    CounterRefund,
    InventoryMovement,
    InventoryTransfer,
    InventoryTransferReceipt,
    Invoice,
    JournalEntry,
    PaymentReceipt,
    PaymentReceiptAllocation,
    PaymentVoucher,
    PaymentVoucherAllocation,
    Product,
    PurchaseOrder,
    PurchaseOrderItem,
    PurchaseOrderReceipt,
    Quotation,
    SalesOrder,
    SalesReturnReceipt,
    StockAdjustmentRequest,
    SupplierBill,
    Unit,
    User,
)
from app.services import invoice_service, payables_service, purchase_order_service
from app.services.adjustment_visibility import can_view_private, is_admin
from app.services.gl_document_posting import VOID_SUFFIX

TrailDocument = Literal["SALES_ORDER", "PURCHASE_ORDER", "QUOTATION", "INVOICE", "ADJUSTMENT_NOTE",
                        "BILLING_NOTE", "PAYMENT_RECEIPT", "SUPPLIER_BILL", "PAYMENT_VOUCHER",
                        "TRANSFER", "STOCK_ADJUSTMENT", "JOURNAL_ENTRY"]
DOCUMENTS = {
    "SALES_ORDER": (SalesOrder, "Sales Order"),
    "PURCHASE_ORDER": (PurchaseOrder, "Purchase Order"),
    "QUOTATION": (Quotation, "Quotation"),
    "INVOICE": (Invoice, "Invoice"),
    "ADJUSTMENT_NOTE": (AdjustmentNote, "Adjustment note"),
    "BILLING_NOTE": (BillingNote, "Billing note"),
    "PAYMENT_RECEIPT": (PaymentReceipt, "Payment receipt"),
    "SUPPLIER_BILL": (SupplierBill, "Supplier bill"),
    "PAYMENT_VOUCHER": (PaymentVoucher, "Payment voucher"),
    "TRANSFER": (InventoryTransfer, "Inventory transfer"),
    "STOCK_ADJUSTMENT": (StockAdjustmentRequest, "Stock adjustment request"),
    "JOURNAL_ENTRY": (JournalEntry, "Journal entry"),
}
#: the warehouse works on these; every other document is an Admin's
OPEN_TO_STAFF = ("SALES_ORDER", "PURCHASE_ORDER", "TRANSFER")
#: the ones that never were a draft
STARTS_AS = {"PAYMENT_RECEIPT": "ISSUED", "PAYMENT_VOUCHER": "ISSUED", "STOCK_ADJUSTMENT": "PENDING"}

NOTE = "ADD_NOTE"
MAX_ROWS = 200
#: one row per scan, or a count that belongs to the picking screen
SCANS = ("SCAN_PICK", "SCAN_PACK", "COUNT_PICK", "COUNT_PACK", "PICK_UNDO", "PACK_UNDO")
FILES = ("ATTACH_FILE", "REMOVE_FILE")
#: what writes an entry of the journal by hand. One posted from a document has no row of its own.
WRITES_ENTRY = ("POST_JOURNAL_ENTRY", "REVERSE_JOURNAL_ENTRY", "SAVE_OPENING_BALANCES")

# "SO-000001: DRAFT -> CONFIRMED. Lines 2", "draft #7: DRAFT. ...", "Confirm PO-000001: DRAFT -> CONFIRMED",
# "TR-2026...: IN_TRANSIT; ", "ADJ-000001: -> PENDING. Product 1; ..."
_STATUS = re.compile(r"^(?:Confirm )?(?:draft )?\S+: (?:(?:([A-Z_]+) )?-> )?([A-Z_]+)(?:[.;]|$)\s*(.*)$", re.DOTALL)
# "Receive PO-000001; POR-6c6e...; status=RECEIVED", "Return items from SO-000033; Receipt: SRR-3642...",
# "TR-2026...: COMPLETED; TRR-c5d8..."
_GOODS = re.compile(r"(?:: ([A-Z_]+))?; (?:Receipt: )?((?:POR|SRR|TRR)-\w+)(?:; status=([A-Z_]+))?$")


@dataclass
class Linked:
    """A document that this one was made from, or that was made from it."""

    kind: str
    row: Any
    number: str | None
    amount: Decimal
    state: dict = field(default_factory=dict)
    #: made from this document, so its steps are told in the same history
    after: bool = True

    def view(self) -> dict:
        return {"kind": self.kind, "id": self.row.id, "number": self.number, "status": self.row.status,
                "amount": self.amount, "balance": None, "payment_status": None,
                "is_overdue": False, "due_date": None, **self.state}


def _document(db: Session, document_type: str, document_id: int, viewer: User):
    if document_type not in (*OPEN_TO_STAFF, "STOCK_ADJUSTMENT") and not is_admin(viewer):
        raise AppException(message="Admin permission required", status_code=status.HTTP_403_FORBIDDEN)
    model, name = DOCUMENTS[document_type]
    document = db.get(model, document_id)
    if document is None:
        raise AppException(message=f"{name} not found", status_code=status.HTTP_404_NOT_FOUND)
    if document_type == "STOCK_ADJUSTMENT" and not can_view_private(viewer, document):
        raise AdjustmentRequestForbiddenException()
    return document


# ================================================================ linked documents


def _rows(db: Session, model, *where):
    return db.execute(select(model).where(*where).order_by(model.id)).scalars().all()


def _orders(db: Session, order_id: int | None) -> list[Linked]:
    return [Linked("SALES_ORDER", o, o.so_number, o.total_amount, after=False)
            for o in _rows(db, SalesOrder, SalesOrder.id == order_id)]


def _quotations(db: Session, *where, after: bool = True) -> list[Linked]:
    return [Linked("QUOTATION", q, q.quotation_number, q.grand_total, after=after)
            for q in _rows(db, Quotation, *where)]


def _invoices(db: Session, *where, after: bool = True) -> list[Linked]:
    """Each with what is still owed."""
    today = business_today()
    links = []
    for invoice in _rows(db, Invoice, *where):
        paid = invoice_service.paid_total(db, invoice.id)
        balance = invoice_service.invoice_balance(db, invoice)
        links.append(Linked("INVOICE", invoice, invoice.invoice_number, invoice.grand_total, {
            "balance": balance, "payment_status": invoice_service.payment_status(invoice, paid, balance),
            "is_overdue": invoice_service._is_overdue(invoice, today, balance), "due_date": invoice.due_date}, after))
    return links


def _receipts(db: Session, *where, after: bool = True) -> list[Linked]:
    return [Linked("PAYMENT_RECEIPT", r, r.receipt_number, r.amount_total, after=after)
            for r in _rows(db, PaymentReceipt, *where)]


def _receipts_of(db: Session, invoice_ids: list[int], *where) -> list[Linked]:
    paid = (select(PaymentReceiptAllocation.payment_receipt_id)
            .where(PaymentReceiptAllocation.invoice_id.in_(invoice_ids)))
    return _receipts(db, PaymentReceipt.id.in_(paid), *where)


def _made_from_invoices(db: Session, invoice_ids: list[int]) -> list[Linked]:
    if not invoice_ids:
        return []
    billed = select(BillingNoteItem.billing_note_id).where(BillingNoteItem.invoice_id.in_(invoice_ids))
    return [
        *_adjustment_notes(db, AdjustmentNote.invoice_id.in_(invoice_ids)),
        *(Linked("BILLING_NOTE", n, n.billing_number, n.total_amount)
          for n in _rows(db, BillingNote, BillingNote.id.in_(billed))),
        *_receipts_of(db, invoice_ids),
    ]


def _adjustment_notes(db: Session, *where, after: bool = True) -> list[Linked]:
    return [Linked("ADJUSTMENT_NOTE", n, n.adjustment_number, n.grand_total, after=after)
            for n in _rows(db, AdjustmentNote, *where)]


def _sales_links(db: Session, order: SalesOrder) -> list[Linked]:
    invoices = _invoices(db, Invoice.sales_order_id == order.id)
    return [*_quotations(db, Quotation.sales_order_id == order.id), *invoices,
            *_made_from_invoices(db, [link.row.id for link in invoices])]


def _quotation_links(db: Session, quotation: Quotation) -> list[Linked]:
    """The one it revises, the one that revises it, and the order."""
    return [*_quotations(db, or_(Quotation.id == quotation.revision_of_id, Quotation.revision_of_id == quotation.id),
                         after=False),
            *_orders(db, quotation.sales_order_id)]


def _invoice_links(db: Session, invoice: Invoice) -> list[Linked]:
    from_order = _orders(db, invoice.sales_order_id)
    quoted = _quotations(db, Quotation.sales_order_id == invoice.sales_order_id, after=False) if from_order else []
    return [*quoted, *from_order, *_made_from_invoices(db, [invoice.id])]


def _adjustment_links(db: Session, note: AdjustmentNote) -> list[Linked]:
    invoices = _invoices(db, Invoice.id == note.invoice_id, after=False)
    return [*_orders(db, invoices[0].row.sales_order_id), *invoices]


def _billing_links(db: Session, note: BillingNote) -> list[Linked]:
    """What was received since. Its invoices are the lines of the note itself."""
    return _receipts_of(db, [item.invoice_id for item in note.items], PaymentReceipt.created_at >= note.created_at)


def _receipt_links(db: Session, receipt: PaymentReceipt) -> list[Linked]:
    paid = select(PaymentReceiptAllocation.invoice_id).where(PaymentReceiptAllocation.payment_receipt_id == receipt.id)
    return _invoices(db, Invoice.id.in_(paid), after=False)


def _bills(db: Session, *where, after: bool = True) -> list[Linked]:
    """Each with what still has to be paid."""
    today = business_today()
    links = []
    for bill in _rows(db, SupplierBill, *where):
        paid = payables_service.bill_paid(db, bill.id)
        balance = bill.grand_total - paid
        links.append(Linked("SUPPLIER_BILL", bill, bill.bill_number, bill.grand_total, {
            "balance": balance, "payment_status": payables_service._payment_status(bill, paid, balance),
            "is_overdue": payables_service._is_overdue(bill, today, balance), "due_date": bill.due_date}, after))
    return links


def _vouchers(db: Session, *where, after: bool = True) -> list[Linked]:
    return [Linked("PAYMENT_VOUCHER", v, v.voucher_number, v.amount_total, after=after)
            for v in _rows(db, PaymentVoucher, *where)]


def _vouchers_of(db: Session, bill_ids: list[int]) -> list[Linked]:
    paid = (select(PaymentVoucherAllocation.payment_voucher_id)
            .where(PaymentVoucherAllocation.supplier_bill_id.in_(bill_ids)))
    return _vouchers(db, PaymentVoucher.id.in_(paid))


def _purchase_orders(db: Session, order_id: int | None) -> list[Linked]:
    return [Linked("PURCHASE_ORDER", o, o.po_number, purchase_order_service.order_total(
                _rows(db, PurchaseOrderItem, PurchaseOrderItem.po_id == o.id)), after=False)
            for o in _rows(db, PurchaseOrder, PurchaseOrder.id == order_id)]


def _purchase_links(db: Session, order: PurchaseOrder) -> list[Linked]:
    bills = _bills(db, SupplierBill.purchase_order_id == order.id)
    return [*bills, *_vouchers_of(db, [link.row.id for link in bills])]


def _bill_links(db: Session, bill: SupplierBill) -> list[Linked]:
    return [*_purchase_orders(db, bill.purchase_order_id), *_vouchers_of(db, [bill.id])]


def _voucher_links(db: Session, voucher: PaymentVoucher) -> list[Linked]:
    paid = (select(PaymentVoucherAllocation.supplier_bill_id)
            .where(PaymentVoucherAllocation.payment_voucher_id == voucher.id))
    return _bills(db, SupplierBill.id.in_(paid), after=False)


def _posted_from(db: Session, source_type: str, source_id: int | None) -> list[Linked]:
    """The document an entry of the journal was posted from, or the order it belongs to. Stock
    that was booked in or out by hand has no page of its own."""
    if source_id is None:
        return []
    match source_type.removesuffix(VOID_SUFFIX):
        case "INVOICE":
            return _invoices(db, Invoice.id == source_id, after=False)
        case "ADJUSTMENT_NOTE":
            return _adjustment_notes(db, AdjustmentNote.id == source_id, after=False)
        case "COUNTER_REFUND":
            note = select(CounterRefund.adjustment_note_id).where(CounterRefund.id == source_id)
            return _adjustment_notes(db, AdjustmentNote.id.in_(note), after=False)
        case "PAYMENT_RECEIPT":
            return _receipts(db, PaymentReceipt.id == source_id, after=False)
        case "SUPPLIER_BILL":
            return _bills(db, SupplierBill.id == source_id, after=False)
        case "PAYMENT_VOUCHER":
            return _vouchers(db, PaymentVoucher.id == source_id, after=False)
        case "SHIPMENT":
            return _orders(db, source_id)
        case "SALES_RETURN":
            return _orders(db, db.get(SalesReturnReceipt, source_id).sales_order_id)
        case "GOODS_RECEIPT":
            return _purchase_orders(db, db.get(PurchaseOrderReceipt, source_id).po_id)
        case "STOCK_ADJUSTMENT":
            return [Linked("STOCK_ADJUSTMENT", a, a.reference_number, Decimal(0), after=False)
                    for a in _rows(db, StockAdjustmentRequest, StockAdjustmentRequest.id == source_id)]
    return []


def _entries(db: Session, *where, after: bool) -> list[Linked]:
    return [Linked("JOURNAL_ENTRY", e, e.entry_number, e.total, after=after) for e in _rows(db, JournalEntry, *where)]


def _entry_links(db: Session, entry: JournalEntry) -> list[Linked]:
    """Its document, the entry it takes back, and the one that took it back."""
    return [*_posted_from(db, entry.source_type, entry.source_id),
            *_entries(db, JournalEntry.id == entry.reverses_entry_id, after=False),
            *_entries(db, JournalEntry.reverses_entry_id == entry.id, after=True)]


def _no_links(db: Session, document) -> list[Linked]:
    return []


LINKS = {
    "SALES_ORDER": _sales_links,
    "PURCHASE_ORDER": _purchase_links,
    "QUOTATION": _quotation_links,
    "INVOICE": _invoice_links,
    "ADJUSTMENT_NOTE": _adjustment_links,
    "BILLING_NOTE": _billing_links,
    "PAYMENT_RECEIPT": _receipt_links,
    "SUPPLIER_BILL": _bill_links,
    "PAYMENT_VOUCHER": _voucher_links,
    "TRANSFER": _no_links,
    "STOCK_ADJUSTMENT": _no_links,
    "JOURNAL_ENTRY": _entry_links,
}


# ================================================================ history


def _goods(db: Session, document_type: str, order_id: int) -> dict[str, list[dict]]:
    """What came in with each receipt, or came back with each return, by its number."""
    if document_type not in OPEN_TO_STAFF:
        return {}
    if document_type == "TRANSFER":
        lines = {}
        for number, product_id, quantity in db.execute(
                select(InventoryTransferReceipt.receipt_number, InventoryMovement.product_id, InventoryMovement.quantity)
                .join(InventoryMovement, InventoryMovement.transfer_receipt_id == InventoryTransferReceipt.id)
                .where(InventoryTransferReceipt.transfer_id == order_id, InventoryMovement.movement_type == "TRANSFER_IN")
                .order_by(InventoryMovement.id)):
            lines.setdefault(number, []).append((product_id, quantity))
    elif document_type == "PURCHASE_ORDER":
        rows = _rows(db, PurchaseOrderReceipt, PurchaseOrderReceipt.po_id == order_id)
        lines = {r.receipt_number: [(i["product_id"], i["received_quantity"])
                                    for i in r.response_snapshot.get("received_items", [])] for r in rows}
    else:
        rows = _rows(db, SalesReturnReceipt, SalesReturnReceipt.sales_order_id == order_id)
        lines = {r.receipt_number: [(i["product_id"], i["returned_quantity"])
                                    for i in r.response_snapshot.get("returned_items", [])] for r in rows}
    ids = {product_id for items in lines.values() for product_id, _ in items}
    if not ids:
        return {}
    names = {row.id: (row.product_name, row.name) for row in db.execute(
        select(Product.id, Product.product_name, Unit.name)
        .outerjoin(Unit, Unit.id == Product.base_unit_id).where(Product.id.in_(ids)))}
    return {number: [{"product_name": names[pid][0], "unit_name": names[pid][1],
                      "quantity": Decimal(str(quantity)).quantize(Decimal("0.001"))}
                     for pid, quantity in items if pid in names] for number, items in lines.items()}


def _read(description: str) -> dict:
    """The status change and the rest of an audit description, which the services write in a fixed form."""
    if found := _GOODS.search(description):
        return {"from_status": None, "to_status": found[3] or found[1], "detail": "", "receipt_number": found[2]}
    if description.startswith("Cancel PO-"):
        return {"from_status": None, "to_status": "CANCELLED", "detail": ""}
    if found := _STATUS.match(description):
        return {"from_status": found[1] if found[1] != found[2] else None,
                "to_status": found[2] if found[1] != found[2] else None, "detail": found[3].strip()}
    # "SO-000120: attached slip.jpg (84682 bytes, ...)": the page already says which order this is
    return {"from_status": None, "to_status": None, "detail": re.sub(r"^(?:draft #\d+|\S+-\d+): ", "", description)}


def _history(db: Session, document_type: str, shown, links: list[Linked], with_files: bool) -> list[dict]:
    links = [link for link in links if link.after]
    tables = {(shown.__tablename__, shown.id): None}
    tables |= {(link.row.__tablename__, link.row.id): {"kind": link.kind, "id": link.row.id, "number": link.number}
               for link in links}
    # every row is younger than the oldest of these documents, and created_at is indexed
    # (it has no zone, so a day to spare)
    born = [row.created_at.replace(tzinfo=None) for row in (shown, *(link.row for link in links)) if row.created_at]
    query = select(AuditLog).where(
        or_(*(and_(AuditLog.table_name == table, AuditLog.record_id == record_id) for table, record_id in tables)),
        AuditLog.action.not_in(SCANS if with_files else (*SCANS, *FILES)))
    if born:
        query = query.where(AuditLog.created_at >= min(born) - timedelta(days=1))
    rows = db.execute(query.order_by(AuditLog.id.desc()).limit(MAX_ROWS)).scalars().all()

    goods = _goods(db, document_type, shown.id)
    events, last = [], STARTS_AS.get(document_type, "DRAFT")
    for row in reversed(rows):
        text = row.description or ""
        said = {"from_status": None, "to_status": None, "detail": text} if row.action == NOTE else _read(text)
        number = said.pop("receipt_number", None)
        document = tables[row.table_name, row.record_id]
        # only a change of the document itself: "PICKING." says where it stands, a receipt only where it went
        if document is not None or said["to_status"] == last:
            said["from_status"] = said["to_status"] = None
        elif said["to_status"]:
            said["from_status"], last = said["from_status"] or last, said["to_status"]
        events.append({"id": row.id, "at": row.recorded_at_utc or row.created_at, "username": row.username,
                       "action": row.action, "document": document, **said, "receipt_number": number,
                       "goods": goods.get(number, [])})
    return events[::-1]


def _posted_event(db: Session, entry: JournalEntry) -> dict:
    """An entry that a document posted: whoever saved the document posted it."""
    user = db.get(User, entry.created_by_user_id)
    return {"id": 0, "at": entry.posted_at, "username": user.username, "action": "POSTED_FROM_DOCUMENT",
            "document": None, "from_status": None, "to_status": None, "detail": "", "receipt_number": None, "goods": []}


# ================================================================ services


def trail_service(db: Session, document_type: str, document_id: int, viewer: User) -> dict:
    document = _document(db, document_type, document_id, viewer)
    links = LINKS[document_type](db, document) if is_admin(viewer) else []
    # the files of a request are for whoever may open the request
    history = _history(db, document_type, document, links, is_admin(viewer) or document_type == "STOCK_ADJUSTMENT")
    if document_type == "JOURNAL_ENTRY" and not any(
            e["document"] is None and e["action"] in WRITES_ENTRY for e in history):
        history.append(_posted_event(db, document))
    return phase8_json({"links": [link.view() for link in links], "history": history})


def add_note_service(db: Session, document_type: str, document_id: int, text: str, user: User) -> None:
    with UnitOfWork(db):
        document = _document(db, document_type, document_id, user)
        db.add(AuditLog(username=user.username, action=NOTE, table_name=document.__tablename__, record_id=document.id,
                        description=text))
