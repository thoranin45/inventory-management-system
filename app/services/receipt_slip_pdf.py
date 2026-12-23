"""I4: a payment receipt on an 80 mm paper roll, for a thermal printer at the counter.

One page exactly as tall as its content, because a roll printer feeds and cuts
page by page. Black only: a thermal head prints grey as dots, so nothing here
uses the grey text or the faint watermark of the A4 documents. Same data as the
A4 receipt (the document's own snapshots) and never written to disk.
"""
from __future__ import annotations

from decimal import Decimal
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

from app.core.config import settings
from app.core.pdf_fonts import thai_style
from app.models import Invoice, PaymentReceipt
from app.services.payment_pdf import METHOD_LABELS
from app.services.quotation_pdf import _date, _money, _p, logo_flowable, quantity_texts

PAPER_WIDTH = 80 * mm
MARGIN = 4 * mm  # an 80 mm printer prints the middle 72 mm
WIDTH = PAPER_WIDTH - 2 * MARGIN
AMOUNT_WIDTH = 24 * mm
# A page wider than tall would be turned on its side by the print dialog.
MIN_HEIGHT = 100 * mm

_TIGHT = [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
          ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
          ("VALIGN", (0, 0), (-1, -1), "TOP")]


def _styles() -> dict:
    return {
        "body": thai_style("slip-body", fontSize=9, leading=13),
        "right": thai_style("slip-right", fontSize=9, leading=13, alignment=TA_RIGHT),
        "center": thai_style("slip-center", fontSize=9, leading=13, alignment=TA_CENTER),
        "small": thai_style("slip-small", fontSize=8, leading=11.5),
        "small_center": thai_style("slip-small-center", fontSize=8, leading=11.5, alignment=TA_CENTER),
        "bold": thai_style("slip-bold", bold=True, fontSize=9, leading=13),
        "seller": thai_style("slip-seller", bold=True, fontSize=11, leading=15.5, alignment=TA_CENTER),
        "title": thai_style("slip-title", bold=True, fontSize=12, leading=17, alignment=TA_CENTER),
        "total": thai_style("slip-total", bold=True, fontSize=12, leading=17),
        "total_right": thai_style("slip-total-right", bold=True, fontSize=12, leading=17, alignment=TA_RIGHT),
    }


def _row(label: str, amount: str, s: dict, left: str = "body", right: str = "right") -> Table:
    return Table([[_p(label, s[left]), _p(amount, s[right])]], colWidths=[WIDTH - AMOUNT_WIDTH, AMOUNT_WIDTH],
                 style=TableStyle(_TIGHT))


class _Rule(Spacer):
    """A dashed line in the middle of its own height (a table cell ignores space before and after)."""

    def __init__(self) -> None:
        super().__init__(WIDTH, 9)

    def draw(self) -> None:
        self.canv.setLineWidth(0.8)
        self.canv.setDash(2, 2)
        self.canv.line(0, self.height / 2, WIDTH, self.height / 2)


def _mark(words: str, s: dict) -> Table:
    """A boxed line, in place of the watermark: "ทดสอบ / TEST" or "ยกเลิกแล้ว / VOID"."""
    return Table([[_p(words, s["title"])]], colWidths=[WIDTH],
                 style=TableStyle([("BOX", (0, 0), (-1, -1), 1.2, colors.black), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                                   ("TOPPADDING", (0, 0), (-1, -1), 3)]))


def _branch(party: dict) -> str:
    code = party.get("branch_code")
    if code is None:
        return ""
    return "  สำนักงานใหญ่ / Head office" if code == "00000" else f"  สาขา / Branch {code}"


def _seller(seller: dict, s: dict, logo: bytes | None) -> list:
    image = logo_flowable(logo)
    lines: list = [image, Spacer(1, 4)] if image is not None else []
    lines.append(_p(seller.get("legal_name_th") or seller.get("legal_name_en") or "-", s["seller"]))
    address = seller.get("address_th") or seller.get("address_en")
    if address:
        lines.append(_p(address, s["small_center"]))
    if seller.get("phone"):
        lines.append(_p(f"โทร / Tel {seller['phone']}", s["small_center"]))
    if seller.get("tax_id"):
        lines.append(_p(f"เลขประจำตัวผู้เสียภาษี / Tax ID {seller['tax_id']}", s["small_center"]))
        lines.append(_p(_branch({"branch_code": seller.get("branch_code") or "00000"}).strip(), s["small_center"]))
    return lines


def _goods(invoice: Invoice, s: dict) -> list:
    """What one paid invoice was for, down to its total."""
    lines: list = []
    for item in invoice.items:
        lines.append(_p(item.description, s["body"]))
        pieces = quantity_texts(item.quantity, item.unit_name, item.unit_factor, item.base_unit_name)
        price = f"{pieces[0]} x {_money(item.unit_price)}"
        if item.discount_amount:
            price += f"  ลด / Disc. {_money(item.discount_amount)}"
        lines.append(_row(price, _money(item.line_total), s, left="small"))
    lines.append(_Rule())
    if invoice.vat_amount:
        rate = (invoice.seller_snapshot or {}).get("vat_rate") or "7.00"
        lines += [_row("ก่อนภาษี / Before VAT", _money(invoice.vat_base), s),
                  _row(f"ภาษีมูลค่าเพิ่ม / VAT {rate}%", _money(invoice.vat_amount), s)]
    lines.append(_row("ยอดใบแจ้งหนี้ / Invoice total", _money(invoice.grand_total), s))
    return lines


def _story(receipt: PaymentReceipt, invoices: dict[int, Invoice], s: dict, logo: bytes | None) -> list:
    customer = receipt.customer_snapshot or {}
    story: list = []
    if settings.pdf_test_watermark:
        story += [_mark("ทดสอบ / TEST", s), Spacer(1, 6)]
    story += _seller(receipt.seller_snapshot or {}, s, logo)
    story += [_Rule(), _p("ใบเสร็จรับเงิน / RECEIPT", s["title"])]
    if receipt.status == "VOID":
        story += [Spacer(1, 3), _mark("ยกเลิกแล้ว / VOID", s), Spacer(1, 5)]
    story += [_p(f"เลขที่ / No. {receipt.receipt_number}", s["body"]),
              _p(f"วันที่รับเงิน / Received {_date(receipt.received_date)}", s["body"]),
              _p(f"ชำระโดย / Paid by {METHOD_LABELS.get(receipt.method, receipt.method)}", s["body"])]
    if receipt.reference:
        story.append(_p(f"อ้างอิง / Ref. {receipt.reference}", s["body"]))
    story.append(_p(f"ลูกค้า / Customer {customer.get('name') or '-'}", s["body"]))
    if customer.get("tax_id"):
        story.append(_p(f"เลขประจำตัวผู้เสียภาษี / Tax ID {customer['tax_id']}{_branch(customer)}", s["small"]))
    story.append(_Rule())

    # The goods are listed when the receipt pays one invoice (a counter sale). A receipt
    # for several invoices lists the invoices, like the A4 receipt.
    allocations = list(receipt.allocations)
    only = invoices.get(allocations[0].invoice_id) if len(allocations) == 1 else None
    if only is not None:
        story.append(_p(f"ใบแจ้งหนี้ / Invoice {only.invoice_number}", s["bold"]))
        story += _goods(only, s)
        if receipt.settled_total != only.grand_total:
            story.append(_row("ชำระครั้งนี้ / This payment", _money(receipt.settled_total), s))
    else:
        story.append(_p("ใบแจ้งหนี้ที่ชำระ / Invoices paid", s["bold"]))
        for allocation in allocations:
            invoice = invoices.get(allocation.invoice_id)
            label = f"{invoice.invoice_number}  {_date(invoice.issue_date)}" if invoice \
                else f"#{allocation.invoice_id}"
            story.append(_row(label, _money(allocation.amount + allocation.wht_amount), s))
        story += [_Rule(), _row("ชำระหนี้รวม / Total settled", _money(receipt.settled_total), s)]
    if receipt.wht_total:
        story.append(_row("หัก ณ ที่จ่าย / WHT", f"-{_money(receipt.wht_total)}", s))
        story += [_p(f"หนังสือรับรอง / Certificate {a.wht_certificate_no}", s["small"])
                  for a in allocations if a.wht_certificate_no]
    story += [_row("รับเงิน / Received", _money(receipt.amount_total), s, left="total", right="total_right"), _Rule()]
    if receipt.notes:
        story += [_p(receipt.notes, s["small"]), _Rule()]
    # Always printed: a slip that lists goods and a tax id is easily taken for an abbreviated tax invoice.
    story += [_p("ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี", s["small_center"]),
              _p("Receipt only, not a tax invoice", s["small_center"]),
              _p("ขอบคุณที่ใช้บริการ / Thank you", s["center"])]
    return story


def render_receipt_slip(receipt: PaymentReceipt, invoices: dict[int, Invoice], logo: bytes | None = None) -> bytes:
    story = _story(receipt, invoices, _styles(), logo)
    column = Table([[flowable] for flowable in story], colWidths=[WIDTH],
                   style=TableStyle([*_TIGHT, ("ALIGN", (0, 0), (-1, -1), "CENTER")]))
    _, tall = column.wrap(WIDTH, 0)
    height = max(tall + 2 * MARGIN, MIN_HEIGHT)
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(PAPER_WIDTH, height))
    canvas.setTitle(f"Receipt {receipt.receipt_number}")
    canvas.setAuthor((receipt.seller_snapshot or {}).get("legal_name_en") or "")
    column.wrapOn(canvas, WIDTH, height)
    column.drawOn(canvas, MARGIN, height - MARGIN - tall)
    canvas.showPage()
    canvas.save()
    return buffer.getvalue()
