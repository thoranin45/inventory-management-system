"""GL3: value added tax and withholding tax of a period, one row per document.

They come from the documents, so they work whether or not automatic posting is
on. A void counts the way it does in the ledger, so figures already filed stay
the same:

- voided in the month it was issued: listed without amounts (VAT), or left out
  (withholding tax);
- voided in a later month: the month it was issued keeps it, and the month of
  the void takes it back in a row below zero.

An accountant has not confirmed these rules, nor the choice between PND 3 and
PND 53 (a Thai tax id that starts with 0 belongs to a company).
"""
from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.models import (
    AdjustmentNote,
    CompanyProfile,
    Customer,
    GlPosting,
    Invoice,
    JournalEntry,
    JournalLine,
    PaymentReceipt,
    PaymentReceiptAllocation,
    PaymentVoucher,
    PaymentVoucherAllocation,
    Supplier,
    SupplierBill,
)
from app.services import gl_rules
from app.services.accounting_pack_service import split_vat
from app.services.gl_document_posting import VOID_SUFFIX, void_day
from app.services.gl_posting_service import OPENING
from app.services.gl_report_service import report_range

ZERO = Decimal("0.00")


def _find(db: Session, model, day, query, date_from: date, date_to: date, *conditions) -> list:
    """Rows of (document, its void day, ...) issued or voided in the range."""
    voided = void_day(model)
    return db.execute(query.add_columns(voided.label("voided_on")).where(
        or_(and_(model.status == "ISSUED", day.between(date_from, date_to)),
            and_(model.status == "VOID", or_(day.between(date_from, date_to), voided.between(date_from, date_to)))),
        *conditions).order_by(day, model.id)).all()


def _counted(day: date, voided_on: date | None, status: str, date_from: date, date_to: date
             ) -> Iterator[tuple[date, int, str]]:
    """(date, sign, status) of each row a document gets in the range."""
    voided = status == "VOID" and voided_on is not None
    same_month = voided and (voided_on.year, voided_on.month) == (day.year, day.month)
    if date_from <= day <= date_to:
        yield day, 0 if same_month else 1, "VOID" if same_month else "ISSUED"
    if voided and not same_month and date_from <= voided_on <= date_to:
        yield voided_on, -1, "VOID_LATER"


def _party(snapshot: dict | None, live: str | None) -> dict:
    snapshot = snapshot or {}
    return {"party": snapshot.get("name") or live, "tax_id": snapshot.get("tax_id"),
            "branch": snapshot.get("branch_code")}


def _total(rows: list[dict], *keys: str) -> dict:
    return {key: sum((row[key] for row in rows), ZERO) for key in keys}


# ================================================================ value added tax


def _output_vat(db: Session, date_from: date, date_to: date) -> list[dict]:
    """Invoices, less adjustment notes. A document made while not VAT-registered is no tax invoice."""
    rows = []
    for invoice, name, voided_on in _find(
            db, Invoice, Invoice.issue_date, select(Invoice, Customer.customer_name)
            .join(Customer, Customer.id == Invoice.customer_id), date_from, date_to):
        if (invoice.seller_snapshot or {}).get("vat_registered"):
            for day, sign, state in _counted(invoice.issue_date, voided_on, invoice.status, date_from, date_to):
                rows.append({"date": day, "kind": "INVOICE", "id": invoice.id, "number": invoice.invoice_number,
                             "refers_to": None, **_party(invoice.customer_snapshot, name),
                             "base": sign * invoice.vat_base, "vat": sign * invoice.vat_amount, "status": state})
    for note, number, name, voided_on in _find(
            db, AdjustmentNote, AdjustmentNote.issue_date,
            select(AdjustmentNote, Invoice.invoice_number, Customer.customer_name)
            .join(Invoice, Invoice.id == AdjustmentNote.invoice_id)
            .join(Customer, Customer.id == Invoice.customer_id), date_from, date_to):
        if (note.seller_snapshot or {}).get("vat_registered"):
            for day, sign, state in _counted(note.issue_date, voided_on, note.status, date_from, date_to):
                rows.append({"date": day, "kind": "ADJUSTMENT_NOTE", "id": note.id, "number": note.adjustment_number,
                             "refers_to": number, **_party(note.customer_snapshot, name),
                             "base": -sign * note.vat_base, "vat": -sign * note.vat_amount, "status": state})
    return sorted(rows, key=lambda row: (row["date"], row["number"]))


def _input_vat(db: Session, date_from: date, date_to: date) -> tuple[list[dict], dict]:
    """(supplier bills whose VAT can be claimed, count and VAT of those whose can't)."""
    registered = bool(db.execute(select(CompanyProfile.vat_registered).where(CompanyProfile.id == 1)
                                 ).scalar_one_or_none())
    # A bill already posted keeps the side it was posted to.
    claimed = case((GlPosting.lines.contains([{"role": "INPUT_VAT"}]), True),
                   (GlPosting.lines.contains([{"role": "INPUT_VAT_NOT_CLAIMABLE"}]), False))
    rows, not_claimable = [], []
    for bill, name, posted_as_claimed, voided_on in _find(
            db, SupplierBill, SupplierBill.bill_date,
            select(SupplierBill, Supplier.supplier_name, claimed.label("claimed"))
            .join(Supplier, Supplier.id == SupplierBill.supplier_id)
            .outerjoin(GlPosting, and_(GlPosting.source_type == "SUPPLIER_BILL", GlPosting.source_id == SupplierBill.id)),
            date_from, date_to, SupplierBill.vat_amount > 0):
        target = rows if (registered if posted_as_claimed is None else posted_as_claimed) else not_claimable
        for day, sign, state in _counted(bill.bill_date, voided_on, bill.status, date_from, date_to):
            target.append({"date": day, "kind": "SUPPLIER_BILL", "id": bill.id, "number": bill.bill_number,
                           "tax_invoice_number": bill.supplier_invoice_no,
                           "tax_invoice_date": bill.supplier_invoice_date, **_party(bill.supplier_snapshot, name),
                           "base": sign * (bill.grand_total - bill.vat_amount), "vat": sign * bill.vat_amount,
                           "status": state})
    return (sorted(rows, key=lambda row: (row["date"], row["number"])),
            {"count": sum(row["status"] == "ISSUED" for row in not_claimable), **_total(not_claimable, "vat")})


def _in_ledger(db: Session, role: str, sign: int, source_types: tuple[str, ...], date_from: date, date_to: date
               ) -> dict | None:
    """What moved on the role's account in the period: from these documents, and by hand."""
    account_id = gl_rules.accounts_by_role(db).get(role)
    if account_id is None:
        return None
    documents = or_(*(JournalEntry.source_type == name for kind in source_types for name in (kind, kind + VOID_SUFFIX)))
    net = sign * (JournalLine.debit - JournalLine.credit)
    from_documents, other = db.execute(select(
        func.coalesce(func.sum(net).filter(documents), 0), func.coalesce(func.sum(net).filter(~documents), 0))
        .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .where(JournalLine.account_id == account_id, JournalEntry.status == "POSTED",
               JournalEntry.source_type != OPENING, JournalEntry.entry_date.between(date_from, date_to))).one()
    return {"documents": from_documents + ZERO, "other": other + ZERO}


def vat_report(db: Session, date_from: date | None = None, date_to: date | None = None) -> dict:
    date_from, date_to = report_range(date_from, date_to)
    sales = _output_vat(db, date_from, date_to)
    purchases, not_claimable = _input_vat(db, date_from, date_to)
    totals = {"sales": _total(sales, "base", "vat"), "purchases": _total(purchases, "base", "vat")}
    # Only whole months the ledger covers can agree: a void of the same month may fall outside a shorter period.
    start = gl_rules.active_start_date(db)
    compare = (start is not None and start <= date_from and date_from.day == 1
               and ((date_to + timedelta(days=1)).day == 1 or date_to >= batch_eligibility.business_today()))
    return {
        "date_from": date_from,
        "date_to": date_to,
        "sales": {"rows": sales, "total": totals["sales"], "in_ledger": _in_ledger(
            db, "OUTPUT_VAT", -1, ("INVOICE", "ADJUSTMENT_NOTE"), date_from, date_to) if compare else None},
        "purchases": {"rows": purchases, "total": totals["purchases"], "in_ledger": _in_ledger(
            db, "INPUT_VAT", 1, ("SUPPLIER_BILL",), date_from, date_to) if compare else None},
        "not_claimable": not_claimable,
        "payable": totals["sales"]["vat"] - totals["purchases"]["vat"],
    }


# ================================================================ withholding tax


def _form(tax_id: str | None) -> str | None:
    if not tax_id:
        return None
    return "PND53" if tax_id.startswith("0") else "PND3"


def _withheld(db: Session, model, day, number, allocation, allocation_of, document, document_id, document_number, party,
              party_id, party_name, date_from: date, date_to: date) -> list[dict]:
    """One row per paid document with tax withheld; the base is what was settled, before VAT."""
    rows = []
    for payment, part, paid_for, name, voided_on in _find(
            db, model, day, select(model, allocation, document, party_name)
            .join(allocation, allocation_of == model.id).join(document, document.id == document_id)
            .join(party, party.id == party_id), date_from, date_to, allocation.wht_amount > 0):
        snapshot = payment.supplier_snapshot if model is PaymentVoucher else payment.customer_snapshot
        base, _ = split_vat(part.amount + part.wht_amount, paid_for.grand_total, paid_for.vat_amount)
        for row_day, sign, state in _counted(getattr(payment, day.key), voided_on, payment.status, date_from, date_to):
            if sign:
                who = _party(snapshot, name)
                rows.append({"date": row_day, "id": payment.id, "number": getattr(payment, number.key), **who,
                             "form": _form(who["tax_id"]), "document": getattr(paid_for, document_number.key),
                             "base": sign * base, "wht": sign * part.wht_amount,
                             "certificate": part.wht_certificate_no, "status": state})
    return sorted(rows, key=lambda row: (row["date"], row["number"]))


def withholding_tax_report(db: Session, date_from: date | None = None, date_to: date | None = None) -> dict:
    date_from, date_to = report_range(date_from, date_to)
    paid = _withheld(
        db, PaymentVoucher, PaymentVoucher.paid_date, PaymentVoucher.voucher_number, PaymentVoucherAllocation,
        PaymentVoucherAllocation.payment_voucher_id, SupplierBill, PaymentVoucherAllocation.supplier_bill_id,
        SupplierBill.bill_number, Supplier, PaymentVoucher.supplier_id, Supplier.supplier_name, date_from, date_to)
    received = _withheld(
        db, PaymentReceipt, PaymentReceipt.received_date, PaymentReceipt.receipt_number, PaymentReceiptAllocation,
        PaymentReceiptAllocation.payment_receipt_id, Invoice, PaymentReceiptAllocation.invoice_id,
        Invoice.invoice_number, Customer, PaymentReceipt.customer_id, Customer.customer_name, date_from, date_to)
    forms = {form: _total([row for row in paid if row["form"] == form], "base", "wht") for form in ("PND3", "PND53")}
    unknown = _total([row for row in paid if row["form"] is None], "base", "wht")
    return {
        "date_from": date_from,
        "date_to": date_to,
        "paid": {"rows": paid, "total": _total(paid, "base", "wht"), "forms": {**forms, "UNKNOWN": unknown}},
        "received": {"rows": received, "total": _total(received, "base", "wht")},
    }
