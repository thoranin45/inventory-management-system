"""Business documents as PDFs, shared by the PDF routes and the email sender (I1).

Each kind knows how to load a document, which statuses may be emailed, who
the other party is (a customer or a supplier) and how to render the PDF the
same way its ``GET .../pdf`` route does. The routes pass ``parties`` for a
draft's watermarked preview; the email sender never does (drafts are not sent).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Literal

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.batch_eligibility import business_today
from app.models import (
    AdjustmentNote,
    BillingNote,
    CompanyProfile,
    CounterRefund,
    CounterSale,
    Customer,
    Invoice,
    InvoiceItem,
    PaymentReceipt,
    PaymentVoucher,
    Product,
    PurchaseOrder,
    Quotation,
    SalesOrder,
    SalesReturnReceipt,
    Supplier,
    SupplierBill,
)
from app.services import invoice_service
from app.services.company_profile_service import PROFILE_ID, get_company_logo_png
from app.services.invoice_pdf import render_adjustment_pdf, render_invoice_pdf
from app.services.payables_pdf import render_voucher_pdf
from app.services.payment_pdf import render_billing_pdf, render_receipt_pdf
from app.services.promptpay import PromptPayRequest, request_for
from app.services.quotation_pdf import render_quotation_pdf
from app.services.receipt_slip_pdf import render_receipt_slip, render_refund_slip


def promptpay_for(db: Session, amount: Decimal | None) -> PromptPayRequest | None:
    """I3: a payment QR for ``amount`` to the company's PromptPay, as the profile is now (like the logo).

    None when no PromptPay id is saved or nothing is left to pay.
    """
    profile = db.get(CompanyProfile, PROFILE_ID)
    if profile is None or not profile.promptpay_id:
        return None
    return request_for(profile.promptpay_id, amount, profile.legal_name_th or profile.legal_name_en)


def invoice_payment(db: Session, invoice: Invoice) -> PromptPayRequest | None:
    """An issued invoice asks for its balance today (after receipts and credit notes)."""
    if invoice.status != "ISSUED":
        return None
    return promptpay_for(db, invoice_service.invoice_balance(db, invoice))


def billing_payment(db: Session, note: BillingNote, invoices: dict[int, Invoice]) -> PromptPayRequest | None:
    """An issued billing note asks for what its invoices still owe today (voided invoices owe nothing)."""
    if note.status != "ISSUED":
        return None
    owed = sum((invoice_service.invoice_balance(db, invoice) for invoice in invoices.values()
                if invoice.status == "ISSUED"), Decimal("0"))
    return promptpay_for(db, max(owed, Decimal("0")))


def quotation_pdf(db: Session, quotation: Quotation, parties: tuple[dict, dict] | None = None) -> bytes:
    return render_quotation_pdf(quotation, logo=get_company_logo_png(db), parties=parties)


def invoice_pdf(db: Session, invoice: Invoice, parties: tuple[dict, dict] | None = None) -> bytes:
    so_number = db.execute(select(SalesOrder.so_number).where(SalesOrder.id == invoice.sales_order_id)).scalar() \
        if invoice.sales_order_id else None
    qt_number = db.execute(select(Quotation.quotation_number).where(Quotation.id == invoice.quotation_id)).scalar() \
        if invoice.quotation_id else None
    return render_invoice_pdf(invoice, so_number, qt_number, logo=get_company_logo_png(db), parties=parties,
                              payment=invoice_payment(db, invoice), today=business_today(),
                              customer_reference=invoice_service.customer_reference(db, invoice))


def adjustment_pdf(db: Session, note: AdjustmentNote, parties: tuple[dict, dict] | None = None) -> bytes:
    invoice = db.get(Invoice, note.invoice_id)
    receipt_number = db.execute(
        select(SalesReturnReceipt.receipt_number).where(SalesReturnReceipt.id == note.sales_return_receipt_id)
    ).scalar() if note.sales_return_receipt_id else None
    return render_adjustment_pdf(note, invoice, receipt_number, logo=get_company_logo_png(db), parties=parties)


def receipt_pdf(db: Session, receipt: PaymentReceipt) -> bytes:
    ids = [a.invoice_id for a in receipt.allocations]
    rows = db.execute(select(Invoice.id, Invoice.invoice_number, Invoice.issue_date)
                      .where(Invoice.id.in_(ids))).all() if ids else []
    return render_receipt_pdf(receipt, {r.id: r.invoice_number for r in rows},
                              {r.id: r.issue_date for r in rows}, logo=get_company_logo_png(db))


def receipt_slip(db: Session, receipt: PaymentReceipt) -> bytes:
    """I4: the same receipt on an 80 mm roll."""
    ids = [a.invoice_id for a in receipt.allocations]
    invoices = {i.id: i for i in db.execute(select(Invoice).where(Invoice.id.in_(ids))).scalars()} if ids else {}
    sold = {item.product_id for invoice in invoices.values() for item in invoice.items} - {None}
    products = {p.id: p for p in db.execute(select(Product).where(Product.id.in_(sold))).scalars()} if sold else {}
    sale = db.execute(select(CounterSale).where(CounterSale.payment_receipt_id == receipt.id)).scalar_one_or_none()
    return render_receipt_slip(receipt, invoices, products, logo=get_company_logo_png(db),
                               cash=(sale.cash_received, sale.cash_change) if sale and sale.cash_received else None,
                               shares=[Decimal(share) for share in sale.bill_discount_shares]
                               if sale and sale.bill_discount_shares else None)


def refund_slip(db: Session, refund: CounterRefund) -> tuple[bytes, str]:
    """The 80 mm slip of a refund, and its number."""
    note = db.get(AdjustmentNote, refund.adjustment_note_id)
    number = db.scalar(select(PaymentReceipt.receipt_number)
                       .join(CounterSale, CounterSale.payment_receipt_id == PaymentReceipt.id)
                       .where(CounterSale.id == refund.counter_sale_id))
    products = dict(db.execute(select(InvoiceItem.id, Product).join(Product, Product.id == InvoiceItem.product_id)
                               .where(InvoiceItem.id.in_([i.invoice_item_id for i in note.items]))).all())
    return (render_refund_slip(note, number, refund.method, products, logo=get_company_logo_png(db)),
            note.adjustment_number)


def billing_pdf(db: Session, note: BillingNote, parties: tuple[dict, dict] | None = None) -> bytes:
    ids = [i.invoice_id for i in note.items]
    invoices = {i.id: i for i in db.execute(select(Invoice).where(Invoice.id.in_(ids))).scalars()} if ids else {}
    return render_billing_pdf(note, invoices, logo=get_company_logo_png(db), parties=parties,
                              payment=billing_payment(db, note, invoices), today=business_today())


def voucher_pdf(db: Session, voucher: PaymentVoucher) -> bytes:
    ids = [a.supplier_bill_id for a in voucher.allocations]
    bills = {b.id: b for b in db.execute(select(SupplierBill).where(SupplierBill.id.in_(ids))).scalars()} \
        if ids else {}
    return render_voucher_pdf(voucher, bills, logo=get_company_logo_png(db))


def purchase_order_pdf(db: Session, po: PurchaseOrder) -> bytes:
    from app.services.purchase_order_service import purchase_order_pdf_service

    return purchase_order_pdf_service(db, po.id)[0]


@dataclass(frozen=True)
class DocumentKind:
    key: str
    model: type
    number_attr: str
    # Statuses in which the document may be emailed (issued and not voided).
    sendable: frozenset[str]
    party: Literal["customer", "supplier"]
    label_th: str
    label_en: str
    render: Callable[[Session, Any], bytes]
    party_id: Callable[[Session, Any], int | None]

    def number(self, document) -> str | None:
        return getattr(document, self.number_attr)


def _attr(name: str) -> Callable[[Session, Any], int | None]:
    return lambda db, document: getattr(document, name)


def _adjustment_customer(db: Session, note: AdjustmentNote) -> int | None:
    invoice = db.get(Invoice, note.invoice_id)
    return invoice.customer_id if invoice else None


KINDS: dict[str, DocumentKind] = {kind.key: kind for kind in (
    DocumentKind("quotation", Quotation, "quotation_number", frozenset({"ISSUED", "ACCEPTED", "REJECTED", "CONVERTED"}),
                 "customer", "ใบเสนอราคา", "Quotation", quotation_pdf, _attr("customer_id")),
    DocumentKind("invoice", Invoice, "invoice_number", frozenset({"ISSUED"}),
                 "customer", "ใบแจ้งหนี้", "Invoice", invoice_pdf, _attr("customer_id")),
    DocumentKind("adjustment_note", AdjustmentNote, "adjustment_number", frozenset({"ISSUED"}),
                 "customer", "ใบลดหนี้/เพิ่มหนี้", "Adjustment note", adjustment_pdf, _adjustment_customer),
    DocumentKind("billing_note", BillingNote, "billing_number", frozenset({"ISSUED"}),
                 "customer", "ใบวางบิล", "Billing note", billing_pdf, _attr("customer_id")),
    DocumentKind("payment_receipt", PaymentReceipt, "receipt_number", frozenset({"ISSUED"}),
                 "customer", "ใบเสร็จรับเงิน", "Receipt", receipt_pdf, _attr("customer_id")),
    DocumentKind("purchase_order", PurchaseOrder, "po_number",
                 frozenset({"CONFIRMED", "PARTIALLY_RECEIVED", "RECEIVED"}),
                 "supplier", "ใบสั่งซื้อ", "Purchase order", purchase_order_pdf, _attr("supplier_id")),
    DocumentKind("payment_voucher", PaymentVoucher, "voucher_number", frozenset({"ISSUED"}),
                 "supplier", "ใบสำคัญจ่าย", "Payment voucher", voucher_pdf, _attr("supplier_id")),
)}


def party_of(db: Session, kind: DocumentKind, document) -> tuple[str | None, str | None]:
    """(name, email) of the customer or supplier the document is for, as stored today."""
    party_id = kind.party_id(db, document)
    if party_id is None:
        return None, None
    if kind.party == "customer":
        customer = db.get(Customer, party_id)
        return (customer.customer_name, customer.email) if customer else (None, None)
    supplier = db.get(Supplier, party_id)
    return (supplier.supplier_name, supplier.email) if supplier else (None, None)
