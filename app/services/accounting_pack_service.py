"""F5: the accounting pack, one workbook per period for the accountant (Admin only).

Every issued or voided document dated in the period, the withholding tax on both
sides, gross profit by invoice and the stock value at export time. Drafts never
appear. Voided documents are listed (the accountant needs the gap-free number
list) but never count in totals. Amounts are written as numbers, dates as dates.
"""
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from io import BytesIO
from typing import Callable

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.config import settings
from app.core.exceptions import AppException
from app.core.money import round_money
from app.core.pagination import phase8_json
from app.models import (
    AdjustmentNote,
    CompanyProfile,
    Customer,
    Invoice,
    PaymentReceipt,
    PaymentVoucher,
    Product,
    ProductBatch,
    PurchaseOrder,
    StockBalance,
    Supplier,
    SupplierBill,
)
from app.services import cost_service

ZERO = Decimal("0.00")
MAX_RANGE_DAYS = 366
LISTED = ("ISSUED", "VOID")


def default_period(today: date | None = None) -> tuple[date, date]:
    """The previous calendar month."""
    today = today or batch_eligibility.business_today()
    last = today.replace(day=1) - timedelta(days=1)
    return last.replace(day=1), last


def _range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    if date_from is None and date_to is None:
        return default_period()
    if date_from is None or date_to is None:
        raise AppException(message="Give both date_from and date_to, or neither", status_code=422)
    if date_from > date_to:
        raise AppException(message="date_from must not be after date_to", status_code=422)
    if (date_to - date_from).days >= MAX_RANGE_DAYS:
        raise AppException(message="The period can be at most one year", status_code=422)
    return date_from, date_to


def _name(snapshot: dict | None, fallback: str | None) -> str | None:
    return (snapshot or {}).get("name") or fallback


def _snap(snapshot: dict | None, key: str) -> str | None:
    return (snapshot or {}).get(key)


def _split_vat(paid: Decimal, grand_total, vat_amount) -> tuple[Decimal, Decimal]:
    """Split an amount settled on a document into (before VAT, VAT) in the document's own proportion.

    Withholding tax is computed on the amount before VAT, so the WHT sheet reports that base.
    """
    total, vat = Decimal(grand_total), Decimal(vat_amount)
    if vat <= 0 or total <= 0:
        return round_money(paid), ZERO
    vat_part = round_money(paid * vat / total)
    return round_money(paid - vat_part), vat_part


def _counted(status: str, value) -> Decimal:
    return Decimal(value) if status == "ISSUED" else ZERO


# ================================================================ collecting


def _names(db: Session, model, label, ids) -> dict[int, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return dict(db.execute(select(model.id, label).where(model.id.in_(ids))).all())


def collect(db: Session, date_from: date, date_to: date) -> dict:
    invoices = db.execute(select(Invoice).where(
        Invoice.status.in_(LISTED), Invoice.issue_date.between(date_from, date_to))
        .order_by(Invoice.issue_date, Invoice.invoice_number)).scalars().all()
    notes = db.execute(select(AdjustmentNote).where(
        AdjustmentNote.status.in_(LISTED), AdjustmentNote.issue_date.between(date_from, date_to))
        .order_by(AdjustmentNote.issue_date, AdjustmentNote.adjustment_number)).scalars().all()
    receipts = db.execute(select(PaymentReceipt).where(
        PaymentReceipt.status.in_(LISTED), PaymentReceipt.received_date.between(date_from, date_to))
        .order_by(PaymentReceipt.received_date, PaymentReceipt.receipt_number)).scalars().all()
    bills = db.execute(select(SupplierBill).where(
        SupplierBill.status.in_(LISTED), SupplierBill.bill_date.between(date_from, date_to))
        .order_by(SupplierBill.bill_date, SupplierBill.bill_number)).scalars().all()
    vouchers = db.execute(select(PaymentVoucher).where(
        PaymentVoucher.status.in_(LISTED), PaymentVoucher.paid_date.between(date_from, date_to))
        .order_by(PaymentVoucher.paid_date, PaymentVoucher.voucher_number)).scalars().all()

    customers = _names(db, Customer, Customer.customer_name,
                       [i.customer_id for i in invoices] + [r.customer_id for r in receipts])
    suppliers = _names(db, Supplier, Supplier.supplier_name,
                       [b.supplier_id for b in bills] + [v.supplier_id for v in vouchers])
    po_numbers = _names(db, PurchaseOrder, PurchaseOrder.po_number, [b.purchase_order_id for b in bills])
    note_invoice_ids = {n.invoice_id for n in notes}
    receipt_invoice_ids = {a.invoice_id for r in receipts for a in r.allocations}
    invoice_numbers = _names(db, Invoice, Invoice.invoice_number, note_invoice_ids | receipt_invoice_ids)
    invoice_rows = {i.id: i for i in db.execute(select(Invoice).where(
        Invoice.id.in_(receipt_invoice_ids))).scalars()} if receipt_invoice_ids else {}
    voucher_bill_ids = {a.supplier_bill_id for v in vouchers for a in v.allocations}
    bill_rows = {b.id: b for b in db.execute(select(SupplierBill).where(
        SupplierBill.id.in_(voucher_bill_ids))).scalars()} if voucher_bill_ids else {}
    note_customers = {n.id: _name(n.customer_snapshot, None) for n in notes}

    sheets = {
        "invoices": [{
            "number": i.invoice_number, "date": i.issue_date, "due_date": i.due_date,
            "party": _name(i.customer_snapshot, customers.get(i.customer_id)),
            "tax_id": _snap(i.customer_snapshot, "tax_id"), "branch": _snap(i.customer_snapshot, "branch_code"),
            "subtotal": Decimal(i.subtotal), "discount": Decimal(i.discount_total), "vat": Decimal(i.vat_amount),
            "total": Decimal(i.grand_total), "status": i.status, "void_reason": i.void_reason,
        } for i in invoices],
        "adjustments": [{
            "number": n.adjustment_number, "date": n.issue_date, "invoice": invoice_numbers.get(n.invoice_id),
            "party": note_customers.get(n.id), "reason": n.reason, "vat": Decimal(n.vat_amount),
            "total": Decimal(n.grand_total), "status": n.status, "void_reason": n.void_reason,
        } for n in notes],
        "receipts": [{
            "number": r.receipt_number, "date": r.received_date,
            "party": _name(r.customer_snapshot, customers.get(r.customer_id)),
            "tax_id": _snap(r.customer_snapshot, "tax_id"), "method": r.method, "reference": r.reference,
            "cash": Decimal(r.amount_total), "wht": Decimal(r.wht_total), "settled": Decimal(r.settled_total),
            "certificates": ", ".join(a.wht_certificate_no for a in r.allocations if a.wht_certificate_no) or None,
            "documents": ", ".join(invoice_numbers.get(a.invoice_id) or f"#{a.invoice_id}" for a in r.allocations),
            "status": r.status, "void_reason": r.void_reason,
        } for r in receipts],
        "bills": [{
            "number": b.bill_number, "date": b.bill_date, "due_date": b.due_date,
            "party": _name(b.supplier_snapshot, suppliers.get(b.supplier_id)),
            "tax_id": _snap(b.supplier_snapshot, "tax_id"), "branch": _snap(b.supplier_snapshot, "branch_code"),
            "their_no": b.supplier_invoice_no, "their_date": b.supplier_invoice_date,
            "po": po_numbers.get(b.purchase_order_id), "subtotal": Decimal(b.subtotal),
            "discount": Decimal(b.discount_amount), "vat": Decimal(b.vat_amount), "total": Decimal(b.grand_total),
            "status": b.status, "void_reason": b.void_reason,
        } for b in bills],
        "vouchers": [{
            "number": v.voucher_number, "date": v.paid_date,
            "party": _name(v.supplier_snapshot, suppliers.get(v.supplier_id)),
            "tax_id": _snap(v.supplier_snapshot, "tax_id"), "method": v.method, "reference": v.reference,
            "cash": Decimal(v.amount_total), "wht": Decimal(v.wht_total), "settled": Decimal(v.settled_total),
            "certificates": ", ".join(a.wht_certificate_no for a in v.allocations if a.wht_certificate_no) or None,
            "documents": ", ".join((bill_rows[a.supplier_bill_id].bill_number if a.supplier_bill_id in bill_rows
                                    else None) or f"#{a.supplier_bill_id}" for a in v.allocations),
            "status": v.status, "void_reason": v.void_reason,
        } for v in vouchers],
    }
    # Withholding tax: one row per paid document, issued payments only (void ones withheld nothing).
    # The base is the amount settled (cash + WHT) before VAT, split in the paid document's proportion.
    def wht_row(doc_date, number, snapshot, party, document, their_no, settled, total, vat, a) -> dict:
        base, vat_part = _split_vat(settled, total, vat)
        return {"date": doc_date, "number": number, "party": party, "tax_id": _snap(snapshot, "tax_id"),
                "branch": _snap(snapshot, "branch_code"), "document": document, "their_no": their_no,
                "base": base, "vat": vat_part, "wht": Decimal(a.wht_amount), "certificate": a.wht_certificate_no}

    sheets["wht_paid"] = [wht_row(
        v.paid_date, v.voucher_number, v.supplier_snapshot, _name(v.supplier_snapshot, suppliers.get(v.supplier_id)),
        bill.bill_number if bill else None, bill.supplier_invoice_no if bill else None,
        Decimal(a.amount) + Decimal(a.wht_amount), bill.grand_total if bill else 0, bill.vat_amount if bill else 0, a)
        for v in vouchers if v.status == "ISSUED" for a in v.allocations if Decimal(a.wht_amount) > 0
        for bill in [bill_rows.get(a.supplier_bill_id)]]
    sheets["wht_received"] = [wht_row(
        r.received_date, r.receipt_number, r.customer_snapshot, _name(r.customer_snapshot, customers.get(r.customer_id)),
        invoice_numbers.get(a.invoice_id), None, Decimal(a.amount) + Decimal(a.wht_amount),
        inv.grand_total if inv else 0, inv.vat_amount if inv else 0, a)
        for r in receipts if r.status == "ISSUED" for a in r.allocations if Decimal(a.wht_amount) > 0
        for inv in [invoice_rows.get(a.invoice_id)]]
    sheets["profit"] = cost_service.gross_profit_service(db, date_from, date_to, "invoice")
    sheets["inventory"] = inventory_value(db)
    return sheets


def inventory_value(db: Session) -> dict:
    """On hand x unit cost per product, now. Quantity without a known cost is counted, never valued at 0."""
    rows = db.execute(
        select(StockBalance.product_id, StockBalance.batch_id, StockBalance.on_hand_qty)
        .where(StockBalance.on_hand_qty != 0)
    ).all()
    product_ids = {r.product_id for r in rows}
    batch_ids = {r.batch_id for r in rows if r.batch_id}
    products = {p.id: p for p in db.execute(select(Product).where(Product.id.in_(product_ids))).scalars()} \
        if product_ids else {}
    batches = {b.id: b for b in db.execute(select(ProductBatch).where(ProductBatch.id.in_(batch_ids))).scalars()} \
        if batch_ids else {}
    totals: dict[int, dict] = {}
    for row in rows:
        product = products[row.product_id]
        cost, source = cost_service.unit_cost_for(product, batches.get(row.batch_id) if row.batch_id else None)
        quantity = Decimal(row.on_hand_qty)
        entry = totals.setdefault(product.id, {
            "sku": product.sku, "name": product.product_name, "quantity": Decimal("0"), "value": Decimal("0"),
            "unknown_quantity": Decimal("0"), "sources": set()})
        entry["quantity"] += quantity
        entry["sources"].add(source)
        if cost is None:
            entry["unknown_quantity"] += quantity
        else:
            entry["value"] += quantity * cost
    items = []
    for entry in sorted(totals.values(), key=lambda e: (e["sku"] or "", e["name"] or "")):
        items.append({**entry, "value": round_money(entry["value"]), "sources": ", ".join(sorted(entry["sources"]))})
    return {
        "items": items,
        "total_value": round_money(sum((i["value"] for i in items), ZERO)),
        "unknown_quantity": sum((i["unknown_quantity"] for i in items), Decimal("0")),
    }


# ================================================================ summary (JSON)


def _sum(rows: list[dict], key: str, only_issued: bool = True) -> Decimal:
    return round_money(sum((_counted(r["status"], r[key]) if only_issued else Decimal(r[key]) for r in rows), ZERO))


def _summary(sheets: dict) -> list[dict]:
    def block(name: str, rows: list[dict], amount: str, wht: str | None = None) -> dict:
        return {
            "sheet": name,
            "issued": sum(1 for r in rows if r["status"] == "ISSUED"),
            "void": sum(1 for r in rows if r["status"] == "VOID"),
            "total": _sum(rows, amount),
            "wht": _sum(rows, wht) if wht else None,
        }

    return [
        block("invoices", sheets["invoices"], "total"),
        block("adjustments", sheets["adjustments"], "total"),
        block("receipts", sheets["receipts"], "cash", "wht"),
        block("bills", sheets["bills"], "total"),
        block("vouchers", sheets["vouchers"], "cash", "wht"),
    ]


def pack_summary_service(db: Session, date_from: date | None = None, date_to: date | None = None) -> dict:
    date_from, date_to = _range(date_from, date_to)
    sheets = collect(db, date_from, date_to)
    profit = sheets["profit"]["totals"]
    inventory = sheets["inventory"]
    return phase8_json({
        "date_from": date_from,
        "date_to": date_to,
        "documents": _summary(sheets),
        "wht_withheld_by_us": round_money(sum((r["wht"] for r in sheets["wht_paid"]), ZERO)),
        "wht_withheld_from_us": round_money(sum((r["wht"] for r in sheets["wht_received"]), ZERO)),
        "gross_profit": {"revenue": profit["revenue"], "cogs": profit["cogs"], "gross_profit": profit["gross_profit"]},
        "inventory_value": inventory["total_value"],
        "inventory_unknown_quantity": inventory["unknown_quantity"],
    })


# ================================================================ workbook


@dataclass(frozen=True)
class Col:
    key: str
    en: str
    th: str
    kind: str = "text"  # text | date | money | qty | int


SHEETS: list[tuple[str, str, str, list[Col]]] = [
    ("invoices", "Sales invoices", "ใบแจ้งหนี้", [
        Col("number", "Number", "เลขที่"), Col("date", "Issue date", "วันที่", "date"),
        Col("due_date", "Due date", "ครบกำหนด", "date"), Col("party", "Customer", "ลูกค้า"),
        Col("tax_id", "Tax ID", "เลขผู้เสียภาษี"), Col("branch", "Branch", "สาขา"),
        Col("subtotal", "Subtotal", "รวมเป็นเงิน", "money"), Col("discount", "Discount", "ส่วนลด", "money"),
        Col("vat", "VAT", "ภาษีมูลค่าเพิ่ม", "money"), Col("total", "Total", "ยอดรวม", "money"),
        Col("status", "Status", "สถานะ"), Col("void_reason", "Void reason", "เหตุผลที่ยกเลิก")]),
    ("adjustments", "Adjustment notes", "ใบลดหนี้", [
        Col("number", "Number", "เลขที่"), Col("date", "Issue date", "วันที่", "date"),
        Col("invoice", "Invoice", "ใบแจ้งหนี้"), Col("party", "Customer", "ลูกค้า"),
        Col("reason", "Reason", "เหตุผล"), Col("vat", "VAT", "ภาษีมูลค่าเพิ่ม", "money"),
        Col("total", "Amount", "จำนวนเงิน", "money"), Col("status", "Status", "สถานะ"),
        Col("void_reason", "Void reason", "เหตุผลที่ยกเลิก")]),
    ("receipts", "Receipts", "ใบเสร็จรับเงิน", [
        Col("number", "Number", "เลขที่"), Col("date", "Received on", "วันที่รับ", "date"),
        Col("party", "Customer", "ลูกค้า"), Col("tax_id", "Tax ID", "เลขผู้เสียภาษี"),
        Col("method", "Method", "วิธีรับเงิน"), Col("reference", "Reference", "อ้างอิง"),
        Col("cash", "Cash received", "รับเงิน", "money"), Col("wht", "WHT by customer", "ถูกหัก ณ ที่จ่าย", "money"),
        Col("settled", "Settled", "ชำระหนี้", "money"), Col("certificates", "WHT certificate", "เลขที่หนังสือรับรอง"),
        Col("documents", "Invoices", "ใบแจ้งหนี้"), Col("status", "Status", "สถานะ"),
        Col("void_reason", "Void reason", "เหตุผลที่ยกเลิก")]),
    ("bills", "Supplier bills", "บิลผู้จำหน่าย", [
        Col("number", "Number", "เลขที่"), Col("date", "Bill date", "วันที่บิล", "date"),
        Col("due_date", "Due date", "ครบกำหนด", "date"), Col("party", "Supplier", "ผู้จำหน่าย"),
        Col("tax_id", "Tax ID", "เลขผู้เสียภาษี"), Col("branch", "Branch", "สาขา"),
        Col("their_no", "Supplier invoice no.", "เลขที่ใบแจ้งหนี้ผู้จำหน่าย"),
        Col("their_date", "Supplier invoice date", "วันที่ใบแจ้งหนี้ผู้จำหน่าย", "date"),
        Col("po", "PO", "ใบสั่งซื้อ"), Col("subtotal", "Subtotal", "รวมเป็นเงิน", "money"),
        Col("discount", "Discount", "ส่วนลด", "money"), Col("vat", "VAT", "ภาษีมูลค่าเพิ่ม", "money"),
        Col("total", "Total", "ยอดรวม", "money"), Col("status", "Status", "สถานะ"),
        Col("void_reason", "Void reason", "เหตุผลที่ยกเลิก")]),
    ("vouchers", "Payment vouchers", "ใบสำคัญจ่าย", [
        Col("number", "Number", "เลขที่"), Col("date", "Paid on", "วันที่จ่าย", "date"),
        Col("party", "Supplier", "ผู้จำหน่าย"), Col("tax_id", "Tax ID", "เลขผู้เสียภาษี"),
        Col("method", "Method", "วิธีจ่าย"), Col("reference", "Reference", "อ้างอิง"),
        Col("cash", "Cash paid", "จ่ายเงิน", "money"), Col("wht", "WHT withheld", "หัก ณ ที่จ่าย", "money"),
        Col("settled", "Settled", "ชำระหนี้", "money"), Col("certificates", "WHT certificate", "เลขที่หนังสือรับรอง"),
        Col("documents", "Bills", "บิล"), Col("status", "Status", "สถานะ"),
        Col("void_reason", "Void reason", "เหตุผลที่ยกเลิก")]),
]

WHT_COLS = [
    Col("date", "Date", "วันที่", "date"), Col("number", "Document", "เอกสาร"), Col("party", "Name", "ชื่อ"),
    Col("tax_id", "Tax ID", "เลขผู้เสียภาษี"), Col("branch", "Branch", "สาขา"),
    Col("document", "For", "สำหรับ"), Col("their_no", "Their invoice", "เลขที่ใบแจ้งหนี้ผู้จำหน่าย"),
    Col("base", "Amount before VAT (WHT base)", "เงินได้ก่อน VAT (ฐานภาษี)", "money"),
    Col("vat", "VAT in amount", "VAT ในยอดที่ชำระ", "money"), Col("wht", "Tax withheld", "ภาษีที่หัก", "money"),
    Col("certificate", "Certificate no.", "เลขที่หนังสือรับรอง"),
]
PROFIT_COLS = [
    Col("label", "Invoice", "ใบแจ้งหนี้"), Col("issue_date", "Issue date", "วันที่", "date"),
    Col("customer_name", "Customer", "ลูกค้า"), Col("quantity", "Quantity", "จำนวน", "qty"),
    Col("revenue", "Revenue", "รายได้", "money"), Col("cogs", "COGS", "ต้นทุนขาย", "money"),
    Col("gross_profit", "Gross profit", "กำไรขั้นต้น", "money"), Col("margin_percent", "Margin %", "อัตรากำไร %", "money"),
    Col("cost_missing_quantity", "Quantity without cost", "จำนวนที่ไม่ทราบต้นทุน", "qty"),
]
INVENTORY_COLS = [
    Col("sku", "SKU", "รหัสสินค้า"), Col("name", "Product", "สินค้า"), Col("quantity", "On hand", "คงเหลือ", "qty"),
    Col("value", "Value", "มูลค่า", "money"), Col("unknown_quantity", "Quantity without cost", "จำนวนที่ไม่ทราบต้นทุน", "qty"),
    Col("sources", "Cost source", "ที่มาของต้นทุน"),
]

TEXT = {
    "en": {"summary": "Summary", "wht": "WHT", "profit": "Gross profit", "inventory": "Inventory value (now)",
           "total": "Total", "title": "Accounting pack", "period": "Period", "company": "Company",
           "tax_id": "Tax ID", "exported": "Exported at", "version": "App version",
           "sheet": "Sheet", "issued": "Issued", "void": "Void", "amount": "Total (issued only)",
           "wht_col": "WHT (issued only)",
           "wht_paid": "Tax we withheld from suppliers (for the monthly PND 3 / PND 53 filing)",
           "wht_received": "Tax customers withheld from us (credit against our income tax)",
           "void_note": "Voided documents are listed with their numbers but never count in totals.",
           "inventory_note": "Value at export time, not at the end of the period. Quantity without a known cost "
                             "is not valued.",
           "profit_note": "Revenue excludes VAT and includes issued adjustment notes.",
           "names": {"invoices": "Sales invoices", "adjustments": "Adjustment notes", "receipts": "Receipts",
                     "bills": "Supplier bills", "vouchers": "Payment vouchers"},
           "profit_total": "Gross profit", "inventory_total": "Inventory value now"},
    "th": {"summary": "สรุป", "wht": "หัก ณ ที่จ่าย", "profit": "กำไรขั้นต้น", "inventory": "มูลค่าสต็อก (ปัจจุบัน)",
           "total": "รวม", "title": "ชุดเอกสารส่งนักบัญชี", "period": "ช่วงวันที่", "company": "บริษัท",
           "tax_id": "เลขผู้เสียภาษี", "exported": "ส่งออกเมื่อ", "version": "เวอร์ชันระบบ",
           "sheet": "เอกสาร", "issued": "ออกแล้ว", "void": "ยกเลิก", "amount": "ยอดรวม (เฉพาะที่ออกแล้ว)",
           "wht_col": "หัก ณ ที่จ่าย (เฉพาะที่ออกแล้ว)",
           "wht_paid": "ภาษีที่เราหักจากผู้จำหน่าย (ใช้ยื่น ภ.ง.ด.3 / ภ.ง.ด.53 รายเดือน)",
           "wht_received": "ภาษีที่ลูกค้าหักจากเรา (ใช้เครดิตภาษีเงินได้)",
           "void_note": "เอกสารที่ยกเลิกยังแสดงพร้อมเลขที่ แต่ไม่นับรวมในยอดรวม",
           "inventory_note": "มูลค่า ณ เวลาที่ส่งออก ไม่ใช่ ณ สิ้นงวด จำนวนที่ไม่ทราบต้นทุนไม่ได้คิดมูลค่า",
           "profit_note": "รายได้ไม่รวม VAT และหักใบลดหนี้ที่ออกแล้ว",
           "names": {"invoices": "ใบแจ้งหนี้", "adjustments": "ใบลดหนี้", "receipts": "ใบเสร็จรับเงิน",
                     "bills": "บิลผู้จำหน่าย", "vouchers": "ใบสำคัญจ่าย"},
           "profit_total": "กำไรขั้นต้น", "inventory_total": "มูลค่าสต็อกปัจจุบัน"},
}
FORMATS = {"money": "#,##0.00", "qty": "#,##0.000", "date": "yyyy-mm-dd", "int": "0"}


def _cell(value, kind: str):
    if value is None:
        return None
    if kind in ("money", "qty"):
        return float(Decimal(value))
    if kind == "date" and isinstance(value, str):
        return date.fromisoformat(value[:10])
    return value


def _bold(ws, row: int) -> None:
    for cell in ws[row]:
        cell.font = Font(bold=True)


def _table(ws, cols: list[Col], rows: list[dict], lang: str, total: Callable[[dict, Col], object] | None,
           total_label: str) -> None:
    """Header row, data rows and (optionally) a bold totals row, starting at the next free row."""
    ws.append([getattr(c, lang) for c in cols])
    _bold(ws, ws.max_row)
    for row in rows:
        ws.append([_cell(row.get(c.key), c.kind) for c in cols])
        for c, cell in zip(cols, ws[ws.max_row]):
            if c.kind in FORMATS:
                cell.number_format = FORMATS[c.kind]
    if total is not None:
        values = [total_label] + [None] * (len(cols) - 1)
        for i, c in enumerate(cols):
            if c.kind == "money" and i > 0:
                values[i] = _cell(total(rows, c), "money")
        ws.append(values)
        _bold(ws, ws.max_row)
        for c, cell in zip(cols, ws[ws.max_row]):
            if c.kind == "money":
                cell.number_format = FORMATS["money"]


def _widths(ws, cols: list[Col]) -> None:
    for i, c in enumerate(cols, start=1):
        letter = ws.cell(row=1, column=i).column_letter
        ws.column_dimensions[letter].width = 30 if c.key in ("party", "name", "reason", "documents") else 16


def _issued_total(rows: list[dict], col: Col):
    return round_money(sum((_counted(r["status"], r[col.key] or 0) for r in rows), ZERO))


def _plain_total(rows: list[dict], col: Col):
    return round_money(sum((Decimal(r[col.key] or 0) for r in rows), ZERO))


def accounting_pack_xlsx(db: Session, date_from: date | None, date_to: date | None, lang: str) -> bytes:
    date_from, date_to = _range(date_from, date_to)
    sheets = collect(db, date_from, date_to)
    text = TEXT[lang]
    profile = db.get(CompanyProfile, 1)
    company = None
    if profile is not None:
        company = (profile.legal_name_th if lang == "th" else profile.legal_name_en) \
            or profile.legal_name_th or profile.legal_name_en

    wb = Workbook()
    ws = wb.active
    ws.title = text["summary"]
    ws.append([text["title"]])
    _bold(ws, 1)
    ws.append([text["company"], company])
    ws.append([text["tax_id"], profile.tax_id if profile else None])
    ws.append([text["period"], date_from, date_to])
    ws.append([text["exported"], datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0), "UTC"])
    ws.append([text["version"], settings.app_version])
    for row in (4, 5):
        for cell in ws[row][1:3]:
            cell.number_format = "yyyy-mm-dd hh:mm" if row == 5 else "yyyy-mm-dd"
    ws.append([])
    ws.append([text["sheet"], text["issued"], text["void"], text["amount"], text["wht_col"]])
    _bold(ws, ws.max_row)
    for block in _summary(sheets):
        ws.append([text["names"][block["sheet"]], block["issued"], block["void"], float(block["total"]),
                   float(block["wht"]) if block["wht"] is not None else None])
        for cell in ws[ws.max_row][3:5]:
            cell.number_format = FORMATS["money"]
    ws.append([])
    profit = sheets["profit"]["totals"]
    ws.append([text["profit_total"], float(Decimal(profit["gross_profit"]))])
    ws.append([text["inventory_total"], float(sheets["inventory"]["total_value"])])
    for cell in (ws.cell(row=ws.max_row - 1, column=2), ws.cell(row=ws.max_row, column=2)):
        cell.number_format = FORMATS["money"]
    ws.append([])
    ws.append([text["void_note"]])
    ws.column_dimensions["A"].width = 34
    for letter in "BCDE":
        ws.column_dimensions[letter].width = 18

    for key, en, th, cols in SHEETS:
        sheet = wb.create_sheet((th if lang == "th" else en)[:31])
        _table(sheet, cols, sheets[key], lang, _issued_total, text["total"])
        _widths(sheet, cols)
        sheet.freeze_panes = "A2"

    sheet = wb.create_sheet(text["wht"])
    sheet.append([text["wht_paid"]])
    _bold(sheet, 1)
    _table(sheet, WHT_COLS, sheets["wht_paid"], lang, _plain_total, text["total"])
    sheet.append([])
    sheet.append([text["wht_received"]])
    _bold(sheet, sheet.max_row)
    _table(sheet, WHT_COLS, sheets["wht_received"], lang, _plain_total, text["total"])
    _widths(sheet, WHT_COLS)

    sheet = wb.create_sheet(text["profit"])
    rows = sheets["profit"]["rows"]
    _table(sheet, PROFIT_COLS, rows, lang, None, text["total"])
    t = sheets["profit"]["totals"]
    sheet.append([text["total"], None, None, None, *[_cell(t[k], "money") for k in ("revenue", "cogs", "gross_profit",
                                                                                     "margin_percent")],
                  _cell(t["cost_missing_quantity"], "qty")])
    _bold(sheet, sheet.max_row)
    for cell in sheet[sheet.max_row][4:8]:
        cell.number_format = FORMATS["money"]
    sheet.append([])
    sheet.append([text["profit_note"]])
    _widths(sheet, PROFIT_COLS)
    sheet.freeze_panes = "A2"

    sheet = wb.create_sheet(text["inventory"][:31])
    inventory = sheets["inventory"]
    _table(sheet, INVENTORY_COLS, inventory["items"], lang, _plain_total, text["total"])
    sheet.append([])
    sheet.append([text["inventory_note"]])
    _widths(sheet, INVENTORY_COLS)
    sheet.freeze_panes = "A2"

    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def export_filename(date_from: date | None, date_to: date | None) -> str:
    date_from, date_to = _range(date_from, date_to)
    if date_from.day == 1 and date_to == date_from.replace(day=monthrange(date_from.year, date_from.month)[1]):
        return f"accounting_pack_{date_from:%Y-%m}.xlsx"
    return f"accounting_pack_{date_from:%Y%m%d}_{date_to:%Y%m%d}.xlsx"
