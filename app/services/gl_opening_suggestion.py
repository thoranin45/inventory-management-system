"""GL2: the part of the opening balances IMS already knows, as at the start of the ledger's first day.

It counts every document automatic posting leaves out: dated before the start
date and still in force that morning (a document voided on or after the start
date counts, because GL1 posts its void). So these balances plus the entries
posted since always equal what the documents say:

- receivable per customer: invoices - adjustment notes - receipts
- payable per supplier: bills - payment vouchers
- goods received, not billed yet, per supplier: received - billed, at the PO price
- inventory: its value now, less what has been posted to inventory since the
  start date. Only exact once every document since then is posted.

Cash, bank, tax, assets, loans and equity are not in IMS; an admin adds them.
"""
from datetime import date
from decimal import Decimal

from fastapi import status
from sqlalchemy import Numeric, and_, cast, func, or_, select, union_all
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.models import (
    AdjustmentNote,
    CounterRefund,
    CounterSale,
    Customer,
    GlPosting,
    GlPostingSettings,
    InventoryMovement,
    Invoice,
    PaymentReceipt,
    PaymentReceiptAllocation,
    PaymentVoucher,
    PaymentVoucherAllocation,
    PurchaseOrder,
    PurchaseOrderItem,
    PurchaseOrderReceipt,
    Supplier,
    SupplierBill,
    SupplierBillItem,
)
from app.services import accounting_pack_service, gl_rules
from app.services.gl_document_lines import SOURCES
from app.services.gl_document_posting import not_recorded, void_day


def _error(message: str):
    raise AppException(message=message, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


def _in_force(source_type: str, start: date):
    source = SOURCES[source_type]
    counts = source.in_force
    if source.voidable:
        counts = or_(counts, and_(source.model.status == "VOID", void_day(source.model) >= start))
    return and_(source.day < start, counts)


def _balances(db: Session, party, name, *parts) -> list[tuple[int | None, str | None, Decimal]]:
    """Add up ``parts`` (party id, amount) per party; zero balances are left out."""
    union = union_all(*parts).subquery()
    party_id, amount = union.c[0], func.sum(union.c[1])
    return [tuple(row) for row in db.execute(
        select(party_id, name, amount).select_from(union).outerjoin(party, party.id == party_id)
        .group_by(party_id, name).having(amount != 0).order_by(name, party_id)).all()]


def _receivables(db: Session, start: date):
    return _balances(
        db, Customer, Customer.customer_name,
        select(Invoice.customer_id, Invoice.grand_total).where(_in_force("INVOICE", start)),
        select(Invoice.customer_id, -AdjustmentNote.grand_total)
        .join(Invoice, Invoice.id == AdjustmentNote.invoice_id).where(_in_force("ADJUSTMENT_NOTE", start)),
        select(PaymentReceipt.customer_id, -(PaymentReceiptAllocation.amount + PaymentReceiptAllocation.wht_amount))
        .join(PaymentReceiptAllocation, PaymentReceiptAllocation.payment_receipt_id == PaymentReceipt.id)
        .where(_in_force("PAYMENT_RECEIPT", start)),
        select(Invoice.customer_id, CounterRefund.amount)
        .join(CounterSale, CounterSale.id == CounterRefund.counter_sale_id)
        .join(Invoice, Invoice.id == CounterSale.invoice_id).where(_in_force("COUNTER_REFUND", start)))


def _payables(db: Session, start: date):
    return _balances(
        db, Supplier, Supplier.supplier_name,
        select(SupplierBill.supplier_id, SupplierBill.grand_total).where(_in_force("SUPPLIER_BILL", start)),
        select(PaymentVoucher.supplier_id, -(PaymentVoucherAllocation.amount + PaymentVoucherAllocation.wht_amount))
        .join(PaymentVoucherAllocation, PaymentVoucherAllocation.payment_voucher_id == PaymentVoucher.id)
        .where(_in_force("PAYMENT_VOUCHER", start)))


def _goods_not_invoiced(db: Session, start: date):
    return _balances(
        db, Supplier, Supplier.supplier_name,
        select(PurchaseOrder.supplier_id, func.round(
            InventoryMovement.quantity * PurchaseOrderItem.unit_price / PurchaseOrderItem.unit_factor, 2))
        .select_from(PurchaseOrderReceipt)
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderReceipt.po_id)
        .join(InventoryMovement, InventoryMovement.purchase_receipt_id == PurchaseOrderReceipt.id)
        .join(PurchaseOrderItem, PurchaseOrderItem.id == InventoryMovement.purchase_order_item_id)
        .where(_in_force("GOODS_RECEIPT", start)),
        select(SupplierBill.supplier_id, -func.round(
            SupplierBillItem.quantity * PurchaseOrderItem.unit_price / PurchaseOrderItem.unit_factor, 2))
        .join(SupplierBillItem, SupplierBillItem.supplier_bill_id == SupplierBill.id)
        .join(PurchaseOrderItem, PurchaseOrderItem.id == SupplierBillItem.purchase_order_item_id)
        .where(_in_force("SUPPLIER_BILL", start)))


def _posted_to_inventory(db: Session) -> Decimal:
    """What documents since the start date added to inventory, posted or waiting (stock documents have no void)."""
    line = func.jsonb_array_elements(GlPosting.lines).table_valued("value").alias("line")
    amount = cast(line.c.value.op("->>")("debit"), Numeric) - cast(line.c.value.op("->>")("credit"), Numeric)
    return db.execute(select(func.coalesce(func.sum(amount), 0)).select_from(GlPosting).join(line, line.c.value.op(
        "->>")("role") == "INVENTORY")).scalar_one()


def opening_suggestion_service(db: Session) -> dict:
    start = db.execute(select(GlPostingSettings.start_date).where(GlPostingSettings.id == gl_rules.SETTINGS_ID)
                       ).scalar_one_or_none()
    if start is None:
        _error("Choose the start date of the ledger first")
    accounts = gl_rules.accounts_by_role(db)
    needed = ("TRADE_RECEIVABLE", "TRADE_PAYABLE", "GOODS_NOT_INVOICED", "INVENTORY")
    missing = [role for role in needed if role not in accounts]
    if missing:
        _error(f"Choose an account for every posting rule first ({len(missing)} left)")

    lines = []

    def add(role: str, amount: Decimal, party: str | None = None, party_id: int | None = None,
            name: str | None = None) -> None:
        line = {"role": role, "account_id": accounts[role], "debit": max(amount, Decimal("0.00")),
                "credit": max(-amount, Decimal("0.00")), "customer_id": None, "customer_name": None,
                "supplier_id": None, "supplier_name": None}
        if party_id is not None:
            line[f"{party}_id"], line[f"{party}_name"] = party_id, name
        lines.append(line)

    for customer_id, name, amount in _receivables(db, start):
        add("TRADE_RECEIVABLE", amount, "customer", customer_id, name)
    stock = accounting_pack_service.inventory_value(db)
    inventory = stock["total_value"] - _posted_to_inventory(db)
    if inventory:
        add("INVENTORY", inventory)
    for role, rows in (("TRADE_PAYABLE", _payables(db, start)), ("GOODS_NOT_INVOICED", _goods_not_invoiced(db, start))):
        for supplier_id, name, amount in rows:
            add(role, -amount, "supplier", supplier_id, name)
    today = batch_eligibility.business_today()
    return phase8_json({
        "start_date": start,
        "started": start <= today,  # until then documents still change these balances
        "inventory_exact": (start <= today and gl_rules.active_start_date(db) is not None and not_recorded(db) == 0),
        "unknown_cost_quantity": stock["unknown_quantity"],
        "lines": lines,
    })
