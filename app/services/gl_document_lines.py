"""GL1: what each document means to the ledger.

``build(db, source_type, source_id)`` reads a saved document and returns its
date, number and amounts per role. It decides sides and amounts; accounts come
from the posting rules later. Every amount comes from the document itself
(or from the cost frozen on it), never from a client.

    source             debit                                     credit
    INVOICE            trade receivable                          sales, service income,
                                                                 delivery income, output VAT
    ADJUSTMENT_NOTE    sales reduction, output VAT               trade receivable
    PAYMENT_RECEIPT    cash / bank / cheque, WHT receivable      trade receivable (per invoice)
    COUNTER_REFUND     trade receivable                          cash / bank
    GOODS_RECEIPT      inventory at the PO price                 goods not invoiced
    SUPPLIER_BILL      goods not invoiced at the PO price,       trade payable
                       other lines (each can name its own
                       account), input VAT (+/- price difference)
    PAYMENT_VOUCHER    trade payable (per bill)                  cash / bank / cheque, WHT payable
    PAY_RUN            wages, owner's drawings, the shop's       cash / bank / cheque, social security
                       share of social security                  and tax to send in, staff advances
    SHIPMENT           cost of sales at the frozen cost          inventory
    SALES_RETURN       inventory                                 cost of sales, same frozen cost
    STOCK_ADJUSTMENT   inventory (or stock adjustment)           stock adjustment (or inventory)
    STOCK_IN           inventory                                 stock received without a PO
    STOCK_OUT          stock issued                              inventory
    OPENING_STOCK      inventory                                 opening balance clearing

Goods whose cost is unknown carry no amount; the posting is marked
``cost_note = MISSING`` so an accountant can find them. Billing notes, quotations, orders and transfers
between our own warehouses don't change the accounts and are not here.
"""
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Date, and_, cast, func, or_, select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.config import settings
from app.core.money import round_money
from app.models import (
    AdjustmentNote,
    CompanyProfile,
    CounterRefund,
    Customer,
    InventoryMovement,
    Invoice,
    PaymentReceipt,
    PaymentVoucher,
    PayRun,
    Product,
    ProductBatch,
    PurchaseOrder,
    PurchaseOrderItem,
    PurchaseOrderReceipt,
    SalesOrder,
    SalesOrderBatchAllocation,
    SalesReturnReceipt,
    StockAdjustmentRequest,
    StockOperationReceipt,
    StockTransaction,
    Supplier,
    SupplierBill,
)
from app.services import cost_service
from app.services.adjustment_visibility import ADJUSTMENT_REFERENCE_TYPE

RECEIVED_INTO = {"CASH": "CASH", "TRANSFER": "BANK_TRANSFER", "CHEQUE": "CHEQUE_RECEIVED", "OTHER": "OTHER_MONEY"}
INCOME_OF = {"PRODUCT": "SALES", "SERVICE": "SERVICE_INCOME", "SHIPPING": "DELIVERY_INCOME"}
PAID_FROM = {**RECEIVED_INTO, "CHEQUE": "CHEQUE_PAID"}


class Lines:
    """Amounts per role (and party and note), netted: above zero is a debit, below zero a credit."""

    def __init__(self):
        self._amounts: dict[tuple, Decimal] = defaultdict(Decimal)

    def debit(self, role: str, amount, *, note: str | None = None, customer_id: int | None = None,
              supplier_id: int | None = None, account_id: int | None = None) -> None:
        """``account_id``: an account the document itself names, used instead of the role's rule."""
        self._amounts[(role, note, customer_id, supplier_id, account_id)] += Decimal(amount)

    def credit(self, role: str, amount, **party) -> None:
        self.debit(role, -Decimal(amount), **party)

    def result(self, *, swapped: bool = False) -> list[dict]:
        """JSON-ready lines, debits first."""
        rows = []
        for (role, note, customer_id, supplier_id, account_id), amount in self._amounts.items():
            amount = -amount if swapped else amount
            if amount:
                rows.append({"role": role, "debit": str(max(amount, Decimal("0.00"))),
                             "credit": str(max(-amount, Decimal("0.00"))), "note": note,
                             "customer_id": customer_id, "supplier_id": supplier_id,
                             **({"account_id": account_id} if account_id else {})})
        return sorted(rows, key=lambda row: row["debit"] == "0.00")


@dataclass
class Built:
    entry_date: date
    document_number: str | None
    party: str | None
    lines: Lines = field(default_factory=Lines)
    cost_missing: bool = False

    @property
    def description(self) -> str:
        return " · ".join(part for part in (self.document_number, self.party) if part)[:500] or "-"


def _day(instant: datetime) -> date:
    return instant.astimezone(batch_eligibility.business_timezone()).date()


def _name(snapshot: dict | None, live: str | None) -> str | None:
    return (snapshot or {}).get("name") or live


# ================================================================ sales


def _income(invoice: Invoice) -> dict[str, Decimal]:
    """The amount before VAT per kind of income; the parts always add up to the invoice's own amount."""
    totals: dict[str, Decimal] = defaultdict(Decimal)
    for item in invoice.items:
        totals[INCOME_OF[item.item_type]] += item.line_total
    net = sum(totals.values(), Decimal("0.00"))
    if not net:
        return {}
    parts = {role: round_money(invoice.vat_base * total / net) for role, total in totals.items()}
    largest = max(totals, key=totals.get)
    parts[largest] += invoice.vat_base - sum(parts.values())
    return parts


def _invoice(db: Session, source_id: int) -> Built:
    invoice = db.get(Invoice, source_id)
    built = Built(invoice.issue_date, invoice.invoice_number,
                  _name(invoice.customer_snapshot, db.get(Customer, invoice.customer_id).customer_name))
    built.lines.debit("TRADE_RECEIVABLE", invoice.grand_total, customer_id=invoice.customer_id)
    for role, amount in _income(invoice).items():
        built.lines.credit(role, amount)
    built.lines.credit("OUTPUT_VAT", invoice.vat_amount)
    return built


def _adjustment_note(db: Session, source_id: int) -> Built:
    note = db.get(AdjustmentNote, source_id)
    invoice = db.get(Invoice, note.invoice_id)
    built = Built(note.issue_date, note.adjustment_number,
                  _name(note.customer_snapshot, db.get(Customer, invoice.customer_id).customer_name))
    built.lines.debit("SALES_REDUCTION", note.vat_base)
    built.lines.debit("OUTPUT_VAT", note.vat_amount)
    built.lines.credit("TRADE_RECEIVABLE", note.grand_total, note=invoice.invoice_number,
                       customer_id=invoice.customer_id)
    return built


def _payment_receipt(db: Session, source_id: int) -> Built:
    receipt = db.get(PaymentReceipt, source_id)
    built = Built(receipt.received_date, receipt.receipt_number,
                  _name(receipt.customer_snapshot, db.get(Customer, receipt.customer_id).customer_name))
    numbers = dict(db.execute(select(Invoice.id, Invoice.invoice_number).where(
        Invoice.id.in_([a.invoice_id for a in receipt.allocations]))).all())
    built.lines.debit(RECEIVED_INTO[receipt.method], receipt.amount_total, note=receipt.reference)
    built.lines.debit("WHT_RECEIVABLE", receipt.wht_total, customer_id=receipt.customer_id)
    for allocation in receipt.allocations:
        built.lines.credit("TRADE_RECEIVABLE", allocation.amount + allocation.wht_amount,
                           note=numbers[allocation.invoice_id], customer_id=receipt.customer_id)
    return built


def _counter_refund(db: Session, source_id: int) -> Built:
    """Money given back at the counter. What the invoice loses is in its adjustment note."""
    refund = db.get(CounterRefund, source_id)
    note = db.get(AdjustmentNote, refund.adjustment_note_id)
    invoice = db.get(Invoice, note.invoice_id)
    built = Built(_day(refund.refunded_at), note.adjustment_number,
                  _name(note.customer_snapshot, db.get(Customer, invoice.customer_id).customer_name))
    built.lines.debit("TRADE_RECEIVABLE", refund.amount, note=invoice.invoice_number, customer_id=invoice.customer_id)
    built.lines.credit(RECEIVED_INTO[refund.method], refund.amount)
    return built


# ================================================================ purchases


def _goods_receipt(db: Session, source_id: int) -> Built:
    receipt = db.get(PurchaseOrderReceipt, source_id)
    order = db.get(PurchaseOrder, receipt.po_id)
    supplier = db.get(Supplier, order.supplier_id) if order.supplier_id else None
    built = Built(_day(receipt.received_at), order.po_number, supplier.supplier_name if supplier else None)
    total = sum((round_money(quantity * price / factor) for quantity, price, factor in db.execute(
        select(InventoryMovement.quantity, PurchaseOrderItem.unit_price, PurchaseOrderItem.unit_factor)
        .join(PurchaseOrderItem, PurchaseOrderItem.id == InventoryMovement.purchase_order_item_id)
        .where(InventoryMovement.purchase_receipt_id == receipt.id))), Decimal("0.00"))
    built.lines.debit("INVENTORY", total)
    built.lines.credit("GOODS_NOT_INVOICED", total, supplier_id=order.supplier_id)
    return built


def _supplier_bill(db: Session, source_id: int) -> Built:
    """Goods received are cleared at the PO price they were taken in at; any other price is a difference."""
    bill = db.get(SupplierBill, source_id)
    built = Built(bill.bill_date, bill.bill_number,
                  _name(bill.supplier_snapshot, db.get(Supplier, bill.supplier_id).supplier_name))
    lines, party = built.lines, {"supplier_id": bill.supplier_id}
    ordered = {i.id: i for i in db.execute(select(PurchaseOrderItem).where(PurchaseOrderItem.id.in_(
        [i.purchase_order_item_id for i in bill.items if i.purchase_order_item_id]))).scalars()}
    for item in bill.items:
        if item.purchase_order_item_id:
            line = ordered[item.purchase_order_item_id]
            received_at = round_money(item.quantity * line.unit_price / line.unit_factor)
            lines.debit("GOODS_NOT_INVOICED", received_at, **party)
            lines.debit("PRICE_DIFFERENCE", item.line_total - received_at)
        elif item.product_id:
            lines.debit("STOCK_WITHOUT_PO", item.line_total)
        else:
            lines.debit("BILL_EXPENSE", item.line_total, note=item.description, account_id=item.expense_account_id)
    lines.credit("PRICE_DIFFERENCE", bill.discount_amount)
    # Only a VAT-registered business can claim the supplier's VAT; for others it is a cost.
    registered = bool(db.execute(select(CompanyProfile.vat_registered).where(CompanyProfile.id == 1)
                                 ).scalar_one_or_none())
    lines.debit("INPUT_VAT" if registered else "INPUT_VAT_NOT_CLAIMABLE", bill.vat_amount)
    lines.credit("TRADE_PAYABLE", bill.grand_total, note=bill.supplier_invoice_no, **party)
    return built


def _payment_voucher(db: Session, source_id: int) -> Built:
    voucher = db.get(PaymentVoucher, source_id)
    built = Built(voucher.paid_date, voucher.voucher_number,
                  _name(voucher.supplier_snapshot, db.get(Supplier, voucher.supplier_id).supplier_name))
    numbers = dict(db.execute(select(SupplierBill.id, SupplierBill.bill_number).where(
        SupplierBill.id.in_([a.supplier_bill_id for a in voucher.allocations]))).all())
    for allocation in voucher.allocations:
        built.lines.debit("TRADE_PAYABLE", allocation.amount + allocation.wht_amount,
                          note=numbers[allocation.supplier_bill_id], supplier_id=voucher.supplier_id)
    built.lines.credit(PAID_FROM[voucher.method], voucher.amount_total, note=voucher.reference)
    built.lines.credit("WHT_PAYABLE", voucher.wht_total, supplier_id=voucher.supplier_id)
    return built


def _pay_run(db: Session, source_id: int) -> Built:
    """What the owner takes is not a cost of a sole proprietor's shop: it lowers equity. No names: every admin
    can read the journal, not everyone may see who is paid what."""
    run = db.get(PayRun, source_id)
    built = Built(run.pay_date, run.run_number, f"รอบเดือน {run.period_month:%m}/{run.period_month.year + 543}")
    pay_run_lines(run, built.lines)
    return built


def pay_run_lines(run: PayRun, lines: Lines) -> Lines:
    """Also used by the page, before the run is paid: the way of paying is a guess until then."""
    for item in run.items:
        lines.debit("OWNER_DRAWINGS" if item.kind == "OWNER" else "WAGES", item.gross)
        lines.debit("WAGES_SSO_COST", item.sso_employer)
        lines.credit("SSO_PAYABLE", item.sso_employee + item.sso_employer)
        lines.credit("WAGES_TAX_PAYABLE", item.tax)
        for extra in item.extras:
            if extra["kind"] in ("ADVANCE", "DEDUCTION"):
                lines.credit("STAFF_ADVANCE" if extra["kind"] == "ADVANCE" else "WAGES_DEDUCTED", extra["amount"])
        lines.credit(PAID_FROM[run.method or "TRANSFER"], item.net)
    return lines


# ================================================================ stock


def _customer_of(db: Session, order: SalesOrder) -> str | None:
    return db.execute(select(Customer.customer_name).where(Customer.id == order.customer_id)).scalar_one_or_none()


def _allocations(db: Session, order_id: int) -> dict[int, list[SalesOrderBatchAllocation]]:
    """What the order shipped per product, in id order, with the cost frozen at shipping (F4a)."""
    by_product: dict[int, list[SalesOrderBatchAllocation]] = defaultdict(list)
    for allocation in db.execute(select(SalesOrderBatchAllocation).where(
            SalesOrderBatchAllocation.sales_order_id == order_id).order_by(SalesOrderBatchAllocation.id)).scalars():
        by_product[allocation.product_id].append(allocation)
    return by_product


def _shipment(db: Session, source_id: int) -> Built:
    order = db.get(SalesOrder, source_id)
    built = Built(_day(order.shipped_at), order.so_number, _customer_of(db, order))
    allocations = [a for rows in _allocations(db, order.id).values() for a in rows]
    total = sum((round_money(a.quantity * a.unit_cost) for a in allocations if a.unit_cost is not None),
                Decimal("0.00"))
    built.cost_missing = not allocations or any(a.unit_cost is None for a in allocations)
    built.lines.debit("COST_OF_SALES", total)
    built.lines.credit("INVENTORY", total)
    return built


def _sales_return(db: Session, source_id: int) -> Built:
    """Returned goods come back at the cost they left with: allocations in id order, like the return itself."""
    receipt = db.get(SalesReturnReceipt, source_id)
    order = db.get(SalesOrder, receipt.sales_order_id)
    built = Built(_day(receipt.returned_at), order.so_number, _customer_of(db, order))
    by_product = _allocations(db, order.id)
    total = Decimal("0.00")
    for item in receipt.response_snapshot["returned_items"]:
        skip = Decimal(str(item["previously_returned"]))
        left = Decimal(str(item["returned_quantity"]))
        for allocation in by_product[item["product_id"]]:
            passed = min(skip, allocation.quantity)
            skip -= passed
            taken = min(left, allocation.quantity - passed)
            if taken <= 0:
                continue
            left -= taken
            if allocation.unit_cost is None:
                built.cost_missing = True
            else:
                total += round_money(taken * allocation.unit_cost)
        built.cost_missing = built.cost_missing or left > 0  # shipped without allocation records
    built.lines.debit("INVENTORY", total)
    built.lines.credit("COST_OF_SALES", total)
    return built


def _movement_value(db: Session, built: Built, *conditions) -> Decimal:
    """Value of stock movements at today's unit costs: above zero for goods in, below zero for goods out."""
    total = Decimal("0.00")
    for quantity, product, batch in db.execute(
        select(InventoryMovement.quantity, Product, ProductBatch)
        .join(Product, Product.id == InventoryMovement.product_id)
        .outerjoin(ProductBatch, ProductBatch.id == InventoryMovement.batch_id)
        .where(*conditions)
    ):
        cost, _ = cost_service.unit_cost_for(product, batch)
        if cost is None:
            built.cost_missing = True
        else:
            total += round_money(quantity * cost)
    return total


def _of_transaction(transaction_id):
    return and_(InventoryMovement.reference_type == "STOCK_TRANSACTION",
                InventoryMovement.reference_id == transaction_id)


def _stock_adjustment(db: Session, source_id: int) -> Built:
    request = db.get(StockAdjustmentRequest, source_id)
    product = db.get(Product, request.product_id)
    # Only the public reference: the request's notes are private.
    built = Built(_day(request.completed_at), request.reference_number, product.product_name)
    value = _movement_value(db, built, InventoryMovement.reference_type == ADJUSTMENT_REFERENCE_TYPE,
                            InventoryMovement.reference_id == request.id)
    built.lines.debit("INVENTORY", value)
    built.lines.credit("STOCK_ADJUSTMENT", value)
    return built


def _manual_stock(other_role: str) -> Callable[[Session, int], Built]:
    def build(db: Session, source_id: int) -> Built:
        transaction = db.get(StockTransaction, source_id)
        product = db.get(Product, transaction.product_id)
        moved = db.execute(select(func.min(InventoryMovement.recorded_at_utc)).where(
            _of_transaction(transaction.id))).scalar_one()
        built = Built(_day(moved), product.sku, product.product_name)
        value = _movement_value(db, built, _of_transaction(transaction.id))
        built.lines.debit("INVENTORY", value)
        built.lines.credit(other_role, value)
        return built
    return build


def _opening_stock(db: Session, source_id: int) -> Built:
    """One entry for the whole Excel import."""
    receipt = db.get(StockOperationReceipt, source_id)
    reference = receipt.response_snapshot["import_ref"]
    built = Built(_day(receipt.created_at), reference, None)
    value = _movement_value(db, built, InventoryMovement.reference_number == reference,
                            InventoryMovement.reference_type == "STOCK_TRANSACTION")
    built.lines.debit("INVENTORY", value)
    built.lines.credit("OPENING_STOCK", value)
    return built


# ================================================================ registry


@dataclass(frozen=True)
class Source:
    """How to build one kind of document, and how to find those that should be posted."""

    build: Callable[[Session, int], Built]
    model: type
    day: object                       # its business date, as SQL
    in_force: object                  # it counts (issued, shipped, ...), as SQL
    voidable: bool = False
    live_cost: bool = False           # valued at the unit cost of the moment, which is not kept on the document


def _sql_day(column):
    return cast(func.timezone(settings.timezone, column), Date)


_moved_at = (select(func.min(InventoryMovement.recorded_at_utc)).where(_of_transaction(StockTransaction.id))
             .correlate(StockTransaction).scalar_subquery())
# Rows of an opening-stock import belong to its single OPENING_STOCK entry.
_imported = select(InventoryMovement.id).where(
    _of_transaction(StockTransaction.id), InventoryMovement.reference_number.op("~")(r"^IMP-[0-9]{8}-[0-9A-F]{6}$"),
    StockTransaction.remark.like("Opening balance IMP-%")).correlate(StockTransaction).exists()

# In the order documents of one day are posted when several are waiting.
SOURCES: dict[str, Source] = {
    "OPENING_STOCK": Source(
        _opening_stock, StockOperationReceipt, _sql_day(StockOperationReceipt.created_at),
        and_(StockOperationReceipt.operation_type == "DATA_IMPORT",
             StockOperationReceipt.response_snapshot["kind"].astext == "opening_stock"), live_cost=True),
    "GOODS_RECEIPT": Source(_goods_receipt, PurchaseOrderReceipt, _sql_day(PurchaseOrderReceipt.received_at),
                            PurchaseOrderReceipt.id.is_not(None)),
    "STOCK_IN": Source(
        _manual_stock("STOCK_WITHOUT_PO"), StockTransaction, _sql_day(_moved_at),
        and_(or_(StockTransaction.transaction_type == "IN", StockTransaction.transaction_type == "IN_BATCH"),
             ~_imported), live_cost=True),
    "SUPPLIER_BILL": Source(_supplier_bill, SupplierBill, SupplierBill.bill_date, SupplierBill.status == "ISSUED",
                            voidable=True),
    "SHIPMENT": Source(_shipment, SalesOrder, _sql_day(SalesOrder.shipped_at), SalesOrder.shipped_at.is_not(None)),
    "INVOICE": Source(_invoice, Invoice, Invoice.issue_date, Invoice.status == "ISSUED", voidable=True),
    "SALES_RETURN": Source(_sales_return, SalesReturnReceipt, _sql_day(SalesReturnReceipt.returned_at),
                           SalesReturnReceipt.id.is_not(None)),
    "ADJUSTMENT_NOTE": Source(_adjustment_note, AdjustmentNote, AdjustmentNote.issue_date,
                              AdjustmentNote.status == "ISSUED", voidable=True),
    "PAYMENT_RECEIPT": Source(_payment_receipt, PaymentReceipt, PaymentReceipt.received_date,
                              PaymentReceipt.status == "ISSUED", voidable=True),
    "COUNTER_REFUND": Source(_counter_refund, CounterRefund, _sql_day(CounterRefund.refunded_at),
                             CounterRefund.id.is_not(None)),
    "PAYMENT_VOUCHER": Source(_payment_voucher, PaymentVoucher, PaymentVoucher.paid_date,
                              PaymentVoucher.status == "ISSUED", voidable=True),
    "PAY_RUN": Source(_pay_run, PayRun, PayRun.pay_date, PayRun.status == "PAID", voidable=True),
    "STOCK_ADJUSTMENT": Source(_stock_adjustment, StockAdjustmentRequest,
                               _sql_day(StockAdjustmentRequest.completed_at),
                               StockAdjustmentRequest.status == "APPROVED", live_cost=True),
    "STOCK_OUT": Source(
        _manual_stock("STOCK_ISSUED"), StockTransaction, _sql_day(_moved_at),
        or_(StockTransaction.transaction_type == "OUT_FIFO", StockTransaction.transaction_type == "OUT_FEFO"),
        live_cost=True),
}


def build(db: Session, source_type: str, source_id: int) -> Built:
    return SOURCES[source_type].build(db, source_id)
