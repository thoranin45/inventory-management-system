"""F2a: invoice and adjustment note PDFs (A4, Thai + English, shaped Thai text).

Rendered on the fly from the document's own snapshots, never from live master
data, and never written to disk. Same layout as the quotation PDF.
"""
from datetime import date
from decimal import Decimal
from io import BytesIO

from reportlab.graphics.shapes import Drawing, Rect
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, SimpleDocTemplate, Spacer, Table, TableStyle

from app.core.batch_eligibility import business_today
from app.core.pdf_fonts import build_document, thai_style
from app.models import AdjustmentNote, Invoice
from app.services.promptpay import PromptPayRequest, matrix
from app.services.quotation_pdf import (
    DRAFT_NUMBER, _date, _money, _p, baht_text, customer_box, document_marks, quantity_cell, seller_lines,
)

# I3: the printed payment QR. 4 modules of white around it, as the QR standard asks.
QR_SIZE = 32 * mm
QR_QUIET_MODULES = 4

_LINE_STYLE = TableStyle([
    ("LINEABOVE", (0, 0), (-1, 0), 0.8, colors.black),
    ("LINEBELOW", (0, 0), (-1, 0), 0.6, colors.black),
    ("LINEBELOW", (0, -1), (-1, -1), 0.8, colors.black),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F2F2")),
])


def _styles(prefix: str) -> dict:
    return {
        "body": thai_style(f"{prefix}-body", fontSize=9.5, leading=14),
        "small": thai_style(f"{prefix}-small", fontSize=8.5, leading=12, textColor=colors.HexColor("#555555")),
        "right_small": thai_style(f"{prefix}-right-small", fontSize=8.5, leading=12, alignment=TA_RIGHT,
                                  textColor=colors.HexColor("#555555")),
        "bold": thai_style(f"{prefix}-bold", bold=True, fontSize=9.5, leading=14),
        "right": thai_style(f"{prefix}-right", fontSize=9.5, leading=14, alignment=TA_RIGHT),
        "right_bold": thai_style(f"{prefix}-right-bold", bold=True, fontSize=10.5, leading=15, alignment=TA_RIGHT),
        "title": thai_style(f"{prefix}-title", bold=True, fontSize=16, leading=22, alignment=TA_RIGHT),
        "seller": thai_style(f"{prefix}-seller", bold=True, fontSize=12, leading=17),
    }


def qr_drawing(text: str, size: float = QR_SIZE) -> Drawing:
    """The QR as vector squares (sharp at any print size); dark runs in a row are one rectangle."""
    modules = matrix(text)
    count = len(modules) + 2 * QR_QUIET_MODULES
    unit = size / count
    drawing = Drawing(size, size)
    drawing.add(Rect(0, 0, size, size, fillColor=colors.white, strokeColor=None))
    for r, row in enumerate(modules):
        y = size - (r + QR_QUIET_MODULES + 1) * unit
        c = 0
        while c < len(row):
            if not row[c]:
                c += 1
                continue
            start = c
            while c < len(row) and row[c]:
                c += 1
            drawing.add(Rect((start + QR_QUIET_MODULES) * unit, y, (c - start) * unit, unit,
                             fillColor=colors.black, strokeColor=None, strokeWidth=0))
    return drawing


def payment_block(payment: PromptPayRequest, printed_total, today: date, s: dict) -> KeepTogether:
    """I3: "pay by PromptPay QR" box under the totals: the QR, the amount, the id and the payee."""
    text = [_p("ชำระด้วย QR พร้อมเพย์ / Pay by PromptPay QR", s["bold"]),
            _p(f"ยอดที่ต้องชำระ / Amount to pay: {_money(payment.amount)} บาท (THB)", s["body"])]
    if Decimal(printed_total) != payment.amount:
        text.append(_p(f"ยอดคงค้าง ณ วันที่ {_date(today)} หลังหักยอดที่ชำระหรือลดหนี้แล้ว / "
                       f"Balance on {_date(today)} after payments and credit notes", s["small"]))
    text.append(_p(f"พร้อมเพย์ / PromptPay: {payment.target_display}", s["body"]))
    if payment.payee:
        text.append(_p(f"ผู้รับเงิน / Payee: {payment.payee}", s["body"]))
    text.append(_p("สแกนด้วยแอปธนาคาร แล้วตรวจชื่อผู้รับให้ตรงก่อนยืนยันการโอน / "
                   "Scan with a banking app and check the payee name before you confirm.", s["small"]))
    box = Table([[qr_drawing(payment.payload), text]], colWidths=[QR_SIZE + 4 * mm, 180 * mm - QR_SIZE - 4 * mm])
    box.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#BBBBBB")),
        ("LEFTPADDING", (0, 0), (0, 0), 2 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 2 * mm), ("BOTTOMPADDING", (0, 0), (-1, -1), 2 * mm),
    ]))
    return KeepTogether([box, Spacer(1, 8)])


def _build(title: str, head: list[str], seller: dict, customer: dict, lines: Table, totals: list,
           grand_total, notes: str | None, signatures: tuple[str, str], s: dict, pdf_title: str,
           party_label: str = "ลูกค้า / Customer", sales_document: bool = True, logo: bytes | None = None,
           draft: bool = False, payment: PromptPayRequest | None = None, today: date | None = None) -> bytes:
    head_right = [_p(title, s["title"]), Spacer(1, 4)] + [_p(text, s["right"]) for text in head]
    header = Table([[seller_lines(seller, s["body"], s["small"], s["seller"], logo), head_right]],
                   colWidths=[105 * mm, 75 * mm])
    header.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    totals_table = Table(totals, colWidths=[148 * mm, 32 * mm])
    totals_table.setStyle(TableStyle([("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black),
                                      ("LINEBELOW", (0, -1), (-1, -1), 1.2, colors.black)]))
    story = [header, Spacer(1, 8), customer_box(customer, s["body"], s["small"], s["bold"], party_label), Spacer(1, 8),
             lines, Spacer(1, 4), totals_table, Spacer(1, 4),
             _p(f"({baht_text(Decimal(grand_total))})", s["right"]), Spacer(1, 10)]
    if payment is not None:
        story.append(payment_block(payment, grand_total, today or business_today(), s))
    if notes:
        story += [_p("หมายเหตุ / Notes", s["bold"]), _p(notes, s["body"]), Spacer(1, 8)]
    if sales_document and not seller.get("vat_registered"):
        story.append(_p("เอกสารนี้ไม่ใช่ใบกำกับภาษี / This document is not a tax invoice.", s["small"]))
    sign = Table([[
        [Spacer(1, 18), _p("......................................", s["body"]), _p(signatures[0], s["small"])],
        [Spacer(1, 18), _p("......................................", s["body"]), _p(signatures[1], s["small"])],
    ]], colWidths=[90 * mm, 90 * mm])
    story += [Spacer(1, 18), sign]
    buffer = BytesIO()
    template = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
        title=pdf_title, author=seller.get("legal_name_en") or "",
    )
    build_document(template, story, *document_marks(draft))
    return buffer.getvalue()


def _vat_rows(document, seller: dict, s: dict) -> list:
    if not seller.get("vat_registered"):
        return []
    rate = seller.get("vat_rate") or "7.00"
    return [[_p("มูลค่าก่อนภาษี / Amount before VAT", s["right"]), _p(_money(document.vat_base), s["right"])],
            [_p(f"ภาษีมูลค่าเพิ่ม / VAT {rate}%", s["right"]), _p(_money(document.vat_amount), s["right"])]]


def render_invoice_pdf(invoice: Invoice, sales_order_number: str | None, quotation_number: str | None,
                       logo: bytes | None = None, parties: tuple[dict, dict] | None = None,
                       payment: PromptPayRequest | None = None, today: date | None = None,
                       customer_reference: str | None = None) -> bytes:
    s = _styles("inv")
    seller, customer = parties or (invoice.seller_snapshot or {}, invoice.customer_snapshot or {})
    head = [f"เลขที่ / No. {invoice.invoice_number or DRAFT_NUMBER}", f"วันที่ / Date {_date(invoice.issue_date)}",
            f"ครบกำหนด / Due {_date(invoice.due_date)}"
            + (f" ({invoice.credit_days} วัน / days)" if invoice.credit_days else " (เงินสด / Cash)")]
    if sales_order_number:
        head.append(f"ใบสั่งขาย / Sales order {sales_order_number}")
    if quotation_number:
        head.append(f"ใบเสนอราคา / Quotation {quotation_number}")
    if customer_reference:
        head.append(f"PO ลูกค้า / Customer PO {customer_reference}")
    if invoice.status == "VOID":
        head.append("ยกเลิกแล้ว / VOID")

    has_discount = any(item.discount_amount for item in invoice.items)
    header_row = [_p("#", s["bold"]), _p("รายการ / Description", s["bold"]), _p("จำนวน / Qty", s["right"]),
                  _p("ราคาต่อหน่วย / Unit price", s["right"])]
    widths = [10 * mm, 78 * mm, 28 * mm, 32 * mm, 32 * mm]
    if has_discount:
        header_row.append(_p("ส่วนลด / Discount", s["right"]))
        widths = [10 * mm, 60 * mm, 28 * mm, 28 * mm, 24 * mm, 30 * mm]
    header_row.append(_p("จำนวนเงิน / Amount", s["right"]))
    rows = [header_row]
    for item in invoice.items:
        row = [_p(item.line_no, s["body"]), _p(item.description, s["body"]), quantity_cell(item, s["right"], s["right_small"]),
               _p(_money(item.unit_price), s["right"])]
        if has_discount:
            row.append(_p(_money(item.discount_amount) if item.discount_amount else "-", s["right"]))
        row.append(_p(_money(item.line_total), s["right"]))
        rows.append(row)
    lines = Table(rows, colWidths=widths, repeatRows=1)
    lines.setStyle(_LINE_STYLE)

    totals = [[_p("รวมเป็นเงิน / Subtotal", s["right"]), _p(_money(invoice.subtotal), s["right"])]]
    if invoice.discount_total:
        totals.append([_p("ส่วนลด / Discount", s["right"]), _p(_money(invoice.discount_total), s["right"])])
    totals += _vat_rows(invoice, seller, s)
    totals.append([_p("ยอดรวมทั้งสิ้น / Grand total (THB)", s["right_bold"]),
                   _p(_money(invoice.grand_total), s["right_bold"])])
    return _build("ใบแจ้งหนี้ / INVOICE", head, seller, customer, lines, totals,
                  invoice.grand_total, invoice.notes, ("ผู้วางบิล / Issued by", "ผู้รับวางบิล / Received by"),
                  s, f"Invoice {invoice.invoice_number or 'draft'}", logo=logo, draft=invoice.status == "DRAFT",
                  payment=payment, today=today)


def render_adjustment_pdf(note: AdjustmentNote, invoice: Invoice, receipt_number: str | None,
                          logo: bytes | None = None, parties: tuple[dict, dict] | None = None) -> bytes:
    s = _styles("adj")
    seller, customer = parties or (note.seller_snapshot or {}, note.customer_snapshot or {})
    head = [f"เลขที่ / No. {note.adjustment_number or DRAFT_NUMBER}", f"วันที่ / Date {_date(note.issue_date)}",
            f"อ้างอิงใบแจ้งหนี้ / Invoice {invoice.invoice_number} ({_date(invoice.issue_date)})"]
    if receipt_number:
        # SRR-<32 hex>: the first 8, in capitals, as the screens show it (shortReceiptRef)
        head.append(f"ใบรับคืน / Return {receipt_number[:12].upper()}")
    if note.status == "VOID":
        head.append("ยกเลิกแล้ว / VOID")
    rows = [[_p("#", s["bold"]), _p("รายการ / Description", s["bold"]), _p("จำนวน / Qty", s["right"]),
             _p("ลดต่อหน่วย / Reduction per unit", s["right"]), _p("จำนวนเงิน / Amount", s["right"])]]
    for item in note.items:
        description = [_p(item.description, s["body"])]
        if item.discount_amount:
            description.append(_p(f"หักส่วนลดตอนขาย / Less discount given {_money(item.discount_amount)}", s["small"]))
        rows.append([_p(item.line_no, s["body"]), description, quantity_cell(item, s["right"], s["right_small"]),
                     _p(_money(item.unit_price), s["right"]), _p(_money(item.line_total), s["right"])])
    lines = Table(rows, colWidths=[10 * mm, 78 * mm, 28 * mm, 32 * mm, 32 * mm], repeatRows=1)
    lines.setStyle(_LINE_STYLE)
    totals = [[_p("มูลค่าตามใบแจ้งหนี้เดิม / Original invoice total", s["right"]),
               _p(_money(invoice.grand_total), s["right"])],
              [_p("รวมเป็นเงิน / Subtotal", s["right"]), _p(_money(note.subtotal), s["right"])]]
    totals += _vat_rows(note, seller, s)
    totals.append([_p("ยอดลดหนี้ / Adjustment total (THB)", s["right_bold"]),
                   _p(_money(note.grand_total), s["right_bold"])])
    return _build("ใบลดหนี้ (เอกสารภายใน) / ADJUSTMENT NOTE", head, seller, customer,
                  lines, totals, note.grand_total, f"เหตุผล / Reason: {note.reason}",
                  ("ผู้ออกเอกสาร / Issued by", "ผู้รับ / Received by"), s,
                  f"Adjustment {note.adjustment_number or 'draft'}", logo=logo, draft=note.status == "DRAFT")
