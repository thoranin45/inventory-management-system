"""I4: a payment receipt on an 80 mm paper roll, for a thermal printer at the counter.

One page exactly as tall as its content, because a roll printer feeds and cuts
page by page. Black only: a thermal head prints grey as dots, so nothing here
uses the grey text or the faint watermark of the A4 documents. Same data as the
A4 receipt (the document's own snapshots) and never written to disk.

It carries only what a customer needs at the counter, in Thai (Owner, 2026-12-23):
who sold, number, date, customer, goods, VAT and the money received. The bank
reference, the customer's tax ID, product codes and withholding certificates are
on the A4 receipt.

The slip for money given back at the counter looks the same, with a line for the
customer to sign.
"""
from __future__ import annotations

from decimal import Decimal
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

from app.core.config import settings
from app.core.pdf_fonts import thai_style
from app.models import AdjustmentNote, AdjustmentNoteItem, Invoice, InvoiceItem, PaymentReceipt, Product
from app.services.payment_pdf import METHOD_LABELS
from app.services.quotation_pdf import _date, _money, _p, _qty, logo_flowable

PAPER_WIDTH = 80 * mm
MARGIN = 4 * mm  # an 80 mm printer prints the middle 72 mm
WIDTH = PAPER_WIDTH - 2 * MARGIN
LABEL_WIDTH = 17 * mm
AMOUNT_WIDTH = 24 * mm
LOGO_HEIGHT = 15 * mm
# A page wider than tall would be turned on its side by the print dialog.
MIN_HEIGHT = 100 * mm

_TIGHT = [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
          ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
          ("VALIGN", (0, 0), (-1, -1), "TOP")]


def _styles() -> dict:
    def style(name: str, size: float, leading: float, **more) -> ParagraphStyle:
        return thai_style(f"slip-{name}", fontSize=size, leading=leading, **more)

    return {
        "body": style("body", 9, 13),
        "right": style("right", 9, 13, alignment=TA_RIGHT),
        "small": style("small", 7.5, 10.5),
        "small_center": style("small-center", 7.5, 11, alignment=TA_CENTER),
        "mark": style("mark", 8.5, 11, bold=True, alignment=TA_CENTER),
        "seller": style("seller", 12, 17, bold=True, alignment=TA_CENTER),
        "title": style("title", 13, 18, bold=True, alignment=TA_CENTER),
        "thanks": style("thanks", 9.5, 14, bold=True, alignment=TA_CENTER),
        "total": style("total", 11, 16, bold=True),
        "total_right": style("total-right", 16, 21, bold=True, alignment=TA_RIGHT),
    }


def _pair(left: Paragraph, right: Paragraph, left_width: float) -> Table:
    return Table([[left, right]], colWidths=[left_width, WIDTH - left_width], style=TableStyle(_TIGHT))


def _fact(label: str, value: str, s: dict) -> Table:
    return _pair(_p(label, s["body"]), _p(value, s["right"]), LABEL_WIDTH)


def _amount(label: str, amount: str, s: dict) -> Table:
    return _pair(_p(label, s["body"]), _p(amount, s["right"]), WIDTH - AMOUNT_WIDTH)


class _Rule(Spacer):
    """A line in the middle of its own height (a table cell ignores space before and after)."""

    def __init__(self, *, dashed: bool = True, thick: float = 0.7, height: float = 11) -> None:
        super().__init__(WIDTH, height)
        self.dashed, self.thick = dashed, thick

    def draw(self) -> None:
        self.canv.setLineWidth(self.thick)
        if self.dashed:
            self.canv.setDash(2, 2)
        self.canv.line(0, self.height / 2, WIDTH, self.height / 2)


def _mark(words: str, s: dict) -> Table:
    """A small box, in place of the watermark: "ทดสอบ" or "ยกเลิกแล้ว"."""
    return Table([[_p(words, s["mark"])]], colWidths=[26 * mm],
                 style=TableStyle([("BOX", (0, 0), (-1, -1), 1, colors.black), ("ROUNDEDCORNERS", [3, 3, 3, 3]),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 1)]))


def _balanced(text: str, style: ParagraphStyle) -> Paragraph:
    """Centred text whose lines are about as long as each other, so no single word is left on the last one."""
    height = _p(text, style).wrap(WIDTH, 0)[1]
    indent = 0
    while indent < WIDTH / 4 and _p(text, style).wrap(WIDTH - 2 * (indent + 2), 0)[1] <= height:
        indent += 2
    return _p(text, ParagraphStyle(f"{style.name}-balanced", parent=style, leftIndent=indent, rightIndent=indent))


def _seller(seller: dict, s: dict, logo: bytes | None) -> list:
    image = logo_flowable(logo)
    lines: list = []
    if image is not None:
        scale = min(1, LOGO_HEIGHT / image.drawHeight)
        image.drawWidth, image.drawHeight = image.drawWidth * scale, image.drawHeight * scale
        lines += [image, Spacer(1, 5)]
    lines.append(_balanced(seller.get("legal_name_th") or seller.get("legal_name_en") or "-", s["seller"]))
    address = seller.get("address_th") or seller.get("address_en")
    if address:
        lines.append(_balanced(address, s["small_center"]))
    if seller.get("phone"):
        lines.append(_p(f"โทร {seller['phone']}", s["small_center"]))
    if seller.get("tax_id"):
        code = seller.get("branch_code") or "00000"
        branch = "สำนักงานใหญ่" if code == "00000" else f"สาขา {code}"
        lines.append(_p(f"เลขประจำตัวผู้เสียภาษี {seller['tax_id']} ({branch})", s["small_center"]))
    return lines


def _short_quantity(quantity: Decimal) -> str:
    """"7" for 7.000 and "1.125" for 1.125."""
    return _qty(quantity).rstrip("0").rstrip(".")


def _line(item: InvoiceItem | AdjustmentNoteItem, product: Product | None, s: dict,
          bill_share: Decimal = Decimal("0.00")) -> list:
    """One line of goods: its name and amount, then how many at what price. ``bill_share``: the part of its
    discount that was given on the whole bill, and is printed there."""
    name = item.description
    if product is not None and product.sku:
        name = name.removeprefix(f"{product.sku} ") or name
    base = item.base_unit_name or (product.unit_name if product is not None else None)
    if item.unit_factor == 1:
        quantity = " ".join(filter(None, (_short_quantity(item.quantity), base)))
    else:
        quantity = f"{_short_quantity(item.quantity / item.unit_factor)} {item.unit_name}"
    price = f"{quantity} × {_money(item.unit_price)}"
    if item.discount_amount > bill_share:
        price += f"  ลด {_money(item.discount_amount - bill_share)}"
    return [_amount(name, _money(item.line_total + bill_share), s), _p(price, s["small"]), Spacer(1, 3)]


def _goods(invoice: Invoice, products: dict[int, Product], s: dict, shares: list[Decimal] | None = None) -> list:
    """What one paid invoice was for."""
    lines: list = []
    for item, share in zip(invoice.items, shares or [Decimal("0.00")] * len(invoice.items)):
        lines += _line(item, products.get(item.product_id), s, share)
    return lines[:-1]  # no space before the rule that follows


def _sums(invoice: Invoice, receipt: PaymentReceipt, s: dict, bill_discount: Decimal = Decimal("0.00")) -> list:
    """From the goods to the money received; nothing when the two are the same."""
    lines: list = []
    if bill_discount:
        lines += [_amount("รวม", _money(invoice.subtotal - invoice.discount_total + bill_discount), s),
                  _amount("ส่วนลดท้ายบิล", f"-{_money(bill_discount)}", s)]
    if invoice.vat_amount:
        rate = Decimal((invoice.seller_snapshot or {}).get("vat_rate") or "7").normalize()
        lines += [_amount("ยอดก่อน VAT", _money(invoice.vat_base), s),
                  _amount(f"VAT {rate:f}%", _money(invoice.vat_amount), s)]
    if receipt.amount_total != invoice.grand_total:
        lines.append(_amount("ยอดใบแจ้งหนี้", _money(invoice.grand_total), s))
        if receipt.wht_total and receipt.settled_total != invoice.grand_total:
            lines.append(_amount("ชำระครั้งนี้", _money(receipt.settled_total), s))
    return lines


def _heading(title: str, seller: dict | None, s: dict, logo: bytes | None) -> list:
    story: list = [_mark("ทดสอบ", s), Spacer(1, 7)] if settings.pdf_test_watermark else []
    story += _seller(seller or {}, s, logo)
    return [*story, _Rule(dashed=False, height=13), _p(title, s["title"]), Spacer(1, 4)]


def _total(label: str, amount: Decimal, s: dict) -> list:
    """The one amount that matters, between two thick rules."""
    row = Table([[_p(label, s["total"]), _p(_money(amount), s["total_right"])]], colWidths=[28 * mm, WIDTH - 28 * mm],
                style=TableStyle([*_TIGHT, ("TOPPADDING", (0, 0), (0, 0), 4.5)]))  # both on one baseline
    return [_Rule(dashed=False, thick=1.2, height=9), row, _Rule(dashed=False, thick=1.2, height=11)]


def _story(receipt: PaymentReceipt, invoices: dict[int, Invoice], products: dict[int, Product], s: dict,
           logo: bytes | None, cash: tuple[Decimal, Decimal] | None = None,
           shares: list[Decimal] | None = None) -> list:
    customer = receipt.customer_snapshot or {}
    # The goods are listed when the receipt pays one invoice (a counter sale). A receipt
    # for several invoices lists the invoices, like the A4 receipt.
    allocations = list(receipt.allocations)
    only = invoices.get(allocations[0].invoice_id) if len(allocations) == 1 else None

    story = _heading("ใบเสร็จรับเงิน", receipt.seller_snapshot, s, logo)
    if receipt.status == "VOID":
        story += [_mark("ยกเลิกแล้ว", s), Spacer(1, 6)]
    story += [_fact("เลขที่", receipt.receipt_number, s),
              _fact("วันที่", _date(receipt.received_date), s),
              _fact("ลูกค้า", customer.get("name") or "-", s),
              _fact("ชำระโดย", METHOD_LABELS.get(receipt.method, receipt.method).split(" / ")[0], s)]
    if only is not None:
        story.append(_fact("ใบแจ้งหนี้", only.invoice_number, s))
    story.append(_Rule())

    if only is not None:
        story += _goods(only, products, s, shares)
        sums = _sums(only, receipt, s, sum(shares or [], Decimal("0.00")))
    else:
        for allocation in allocations:
            invoice = invoices.get(allocation.invoice_id)
            label = invoice.invoice_number if invoice else f"#{allocation.invoice_id}"
            story.append(_amount(label, _money(allocation.amount + allocation.wht_amount), s))
        sums = [_amount("รวม", _money(receipt.settled_total), s)] if receipt.wht_total else []
    if receipt.wht_total:
        sums.append(_amount("หัก ณ ที่จ่าย", f"-{_money(receipt.wht_total)}", s))
    if sums:
        story += [_Rule(), *sums]
    part = only is not None and receipt.settled_total != only.grand_total
    story += _total("รับเงินครั้งนี้" if part else "รับเงินแล้ว", receipt.amount_total, s)
    if cash is not None:
        story += [_amount("เงินสดที่รับ", _money(cash[0]), s), _amount("เงินทอน", _money(cash[1]), s), Spacer(1, 6)]
    if receipt.notes:
        story += [_p(receipt.notes, s["small"]), Spacer(1, 5)]
    # The last line is always printed: a slip that lists goods and a tax id is easily taken for an
    # abbreviated tax invoice.
    story += [_p("ขอบคุณที่ใช้บริการ", s["thanks"]),
              _p("ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี", s["small_center"])]
    return story


def render_receipt_slip(receipt: PaymentReceipt, invoices: dict[int, Invoice],
                        products: dict[int, Product] | None = None, logo: bytes | None = None,
                        cash: tuple[Decimal, Decimal] | None = None, shares: list[Decimal] | None = None) -> bytes:
    """``cash``: the cash handed over at the counter and the change given back.
    ``shares``: of a discount on the whole bill, the part that is in each line."""
    story = _story(receipt, invoices, products or {}, _styles(), logo, cash, shares)
    return _page(story, f"Receipt {receipt.receipt_number}", receipt.seller_snapshot)


def render_refund_slip(note: AdjustmentNote, receipt_number: str, method: str, products: dict[int, Product],
                       logo: bytes | None = None) -> bytes:
    """Money given back at the counter. ``products``: by invoice line."""
    s = _styles()
    story = _heading("ใบคืนสินค้าและคืนเงิน", note.seller_snapshot, s, logo)
    story += [_fact("เลขที่", note.adjustment_number, s), _fact("วันที่", _date(note.issue_date), s),
              _fact("ลูกค้า", (note.customer_snapshot or {}).get("name") or "-", s),
              _fact("ใบเสร็จเดิม", receipt_number, s),
              _fact("คืนเงินโดย", METHOD_LABELS.get(method, method).split(" / ")[0], s),
              _fact("เหตุผล", note.reason, s), _Rule()]
    lines: list = []
    for item in note.items:
        lines += _line(item, products.get(item.invoice_item_id), s)
    story += [*lines[:-1], *_total("คืนเงินแล้ว", note.grand_total, s), Spacer(1, 30),
              _p("......................................................", s["small_center"]),
              _p("ผู้รับเงินคืน", s["small_center"])]
    return _page(story, f"Refund {note.adjustment_number}", note.seller_snapshot)


def _page(story: list, title: str, seller: dict | None) -> bytes:
    column = Table([[flowable] for flowable in story], colWidths=[WIDTH],
                   style=TableStyle([*_TIGHT, ("ALIGN", (0, 0), (-1, -1), "CENTER")]))
    _, tall = column.wrap(WIDTH, 0)
    height = max(tall + 2 * MARGIN, MIN_HEIGHT)
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(PAPER_WIDTH, height))
    canvas.setTitle(title)
    canvas.setAuthor((seller or {}).get("legal_name_en") or "")
    column.wrapOn(canvas, WIDTH, height)
    column.drawOn(canvas, MARGIN, height - MARGIN - tall)
    canvas.showPage()
    canvas.save()
    return buffer.getvalue()
