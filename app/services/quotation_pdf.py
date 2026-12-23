"""F1a: quotation PDF (A4, Thai + English labels, shaped Thai text).

Rendered on the fly from the quotation's own snapshots (seller, customer,
lines, totals), never from live master data, and never written to disk.
"""
from datetime import date
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from xml.sax.saxutils import escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import inch, mm
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.core.config import settings
from app.core.pdf_fonts import DRAFT_WATERMARK, TEST_WATERMARK, build_document, doc_paragraph, thai_style
from app.models import Quotation

# UI pack 3c: a draft has no number yet; its preview prints this instead.
DRAFT_NUMBER = "ร่าง / DRAFT"


def document_marks(draft: bool) -> tuple:
    """The watermarks for one document: "ร่าง" on a draft preview, "ทดสอบ" on the test system."""
    return (DRAFT_WATERMARK if draft else None, TEST_WATERMARK if settings.pdf_test_watermark else None)

_DIGITS = ["", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"]
_PLACES = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"]


def _read_under_million(number: int, has_higher: bool = False) -> str:
    text = ""
    digits = str(number)
    size = len(digits)
    for index, char in enumerate(digits):
        digit = int(char)
        place = size - index - 1
        if digit == 0:
            continue
        if place == 0 and digit == 1 and (size > 1 or has_higher):
            text += "เอ็ด"
        elif place == 1 and digit == 2:
            text += "ยี่สิบ"
        elif place == 1 and digit == 1:
            text += "สิบ"
        else:
            text += _DIGITS[digit] + _PLACES[place]
    return text


def _read_number(number: int) -> str:
    if number == 0:
        return "ศูนย์"
    millions, rest = divmod(number, 1_000_000)
    text = _read_number(millions) + "ล้าน" if millions else ""
    return text + (_read_under_million(rest, has_higher=bool(millions)) if rest else "")


def baht_text(amount: Decimal) -> str:
    """Thai words for an amount in baht, e.g. 1021.50 -> หนึ่งพันยี่สิบเอ็ดบาทห้าสิบสตางค์."""
    cents_total = int((amount * 100).to_integral_value())
    if cents_total < 0:
        raise ValueError("amount must not be negative")
    baht, satang = divmod(cents_total, 100)
    if baht == 0 and satang == 0:
        return "ศูนย์บาทถ้วน"
    text = _read_number(baht) + "บาท" if baht else ""
    return text + (_read_number(satang) + "สตางค์" if satang else "ถ้วน")


def _money(value) -> str:
    return f"{Decimal(value):,.2f}"


def _qty(value) -> str:
    """A printed quantity with 3 decimals and thousands separators, like the app (UAT U13): 5182 -> 5,182.000."""
    return format(Decimal(value).quantize(Decimal("0.001")), ",f")


def quantity_texts(quantity, unit_name: str | None, unit_factor, base_unit_name: str | None) -> list[str]:
    """How a line's quantity is printed: ["24 ขวด"], or ["2 ลัง", "(24 ขวด)"] for cartons of 12."""
    pieces = " ".join(filter(None, (_qty(quantity), base_unit_name)))
    if unit_factor == 1:
        return [pieces]
    return [f"{_qty(Decimal(quantity) / unit_factor)} {unit_name}", f"({pieces})"]


def quantity_cell(line, style, note_style, base_unit_name: str | None = None) -> list:
    """The quantity of a document line; ``base_unit_name`` is for lines from before units were kept."""
    texts = quantity_texts(line.quantity, line.unit_name, line.unit_factor, line.base_unit_name or base_unit_name)
    return [_p(text, note_style if index else style) for index, text in enumerate(texts)]


# Printed dates use the Buddhist-era year, like the Thai screens (Owner decision,
# UAT U7, 2026-12-08). Document numbers keep their Gregorian year (INV-2026-0001).
BUDDHIST_ERA_OFFSET = 543


def _date(value: date | None) -> str:
    """A printed document date: DD/MM/YYYY with the Buddhist-era year (2026-12-08 -> 08/12/2569)."""
    return f"{value.day:02d}/{value.month:02d}/{value.year + BUDDHIST_ERA_OFFSET}" if value else "-"


def _p(text, style) -> Paragraph:
    return doc_paragraph(escape(str(text or "")).replace("\n", "<br/>"), style)


# UI pack 3b: the company logo sits above the seller name, inside this box.
LOGO_MAX_WIDTH = 45 * mm
LOGO_MAX_HEIGHT = 16 * mm


# Pixels per inch kept for the printed logo: sharp on a laser printer, small in the file.
LOGO_PRINT_DPI = 300


@lru_cache(maxsize=4)
def logo_for_print(png: bytes) -> tuple[bytes, int, int]:
    """The stored logo shrunk to what the logo box needs at ``LOGO_PRINT_DPI``.

    UAT rc.14: a 1200 px logo was embedded at full size in every PDF (about
    1.4 MB a document and 0.7 s to build). The box is 45 x 16 mm, so at most
    about 531 x 189 px are ever printed. Proportions and transparency are
    kept; a logo already small enough is returned unchanged. Also returns the
    original width and height, so the drawn size keeps the exact proportions
    (whole pixels after shrinking can be a hair off). Cached, because every
    document prints the same logo until it is replaced.
    """
    box_w = round(LOGO_MAX_WIDTH / inch * LOGO_PRINT_DPI)
    box_h = round(LOGO_MAX_HEIGHT / inch * LOGO_PRINT_DPI)
    with PILImage.open(BytesIO(png)) as source:
        source.load()
        original = (source.width, source.height)
        scale = min(box_w / source.width, box_h / source.height)
        if scale >= 1:
            return png, *original
        image = source if source.mode in ("RGB", "RGBA") else source.convert("RGBA")
        size = (max(1, round(source.width * scale)), max(1, round(source.height * scale)))
        out = BytesIO()
        image.resize(size, PILImage.Resampling.LANCZOS).save(out, format="PNG")
    return out.getvalue(), *original


def logo_flowable(png: bytes | None) -> Image | None:
    """The logo scaled to fit the logo box, keeping its proportions, or None.

    A logo that cannot be read is left out rather than failing the document.
    """
    if not png:
        return None
    try:
        printed, width, height = logo_for_print(png)
        scale = min(LOGO_MAX_WIDTH / width, LOGO_MAX_HEIGHT / height)
        image = Image(BytesIO(printed), width=width * scale, height=height * scale)
    except Exception:  # noqa: BLE001 - a broken logo must never block printing
        return None
    image.hAlign = "LEFT"
    return image


def seller_lines(seller: dict, body, small, name_style, logo: bytes | None = None) -> list:
    """The seller block (top left), from a document's seller snapshot.

    ``logo`` is the CURRENT company logo (not part of the snapshot): a reprint
    shows today's logo (Owner decision 2026-12-11).
    """
    lines = []
    image = logo_flowable(logo)
    if image is not None:
        lines += [image, Spacer(1, 3)]
    lines.append(_p(seller.get("legal_name_th") or seller.get("legal_name_en") or "-", name_style))
    if seller.get("legal_name_th") and seller.get("legal_name_en"):
        lines.append(_p(seller["legal_name_en"], body))
    for key in ("address_th", "address_en"):
        if seller.get(key):
            lines.append(_p(seller[key], small))
    contact = "  ".join(filter(None, [
        f"โทร / Tel {seller['phone']}" if seller.get("phone") else None,
        seller.get("email"),
    ]))
    if contact:
        lines.append(_p(contact, small))
    if seller.get("tax_id"):
        branch = seller.get("branch_code")
        branch_text = "สำนักงานใหญ่ / Head office" if branch in (None, "00000") else f"สาขา / Branch {branch}"
        lines.append(_p(f"เลขประจำตัวผู้เสียภาษี / Tax ID {seller['tax_id']}  {branch_text}", small))
    return lines


def customer_box(customer: dict, body, small, bold, label: str = "ลูกค้า / Customer") -> Table:
    """The boxed customer (or payee) block, from a document's party snapshot."""
    lines = [_p(label, small), _p(customer.get("name") or "-", bold)]
    if customer.get("address"):
        lines.append(_p(customer["address"], body))
    if customer.get("tax_id"):
        branch = customer.get("branch_code")
        branch_text = "" if branch is None else (
            "  สำนักงานใหญ่ / Head office" if branch == "00000" else f"  สาขา / Branch {branch}")
        lines.append(_p(f"เลขประจำตัวผู้เสียภาษี / Tax ID {customer['tax_id']}{branch_text}", small))
    box = Table([[lines]], colWidths=[180 * mm])
    box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#999999")),
                             ("LEFTPADDING", (0, 0), (-1, -1), 6), ("TOPPADDING", (0, 0), (-1, -1), 4),
                             ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return box


def render_quotation_pdf(quotation: Quotation, logo: bytes | None = None,
                         parties: tuple[dict, dict] | None = None) -> bytes:
    """``parties`` (seller, customer) is given for a draft preview, which has no snapshots yet."""
    body = thai_style("qt-body", fontSize=9.5, leading=14)
    small = thai_style("qt-small", fontSize=8.5, leading=12, textColor=colors.HexColor("#555555"))
    bold = thai_style("qt-bold", bold=True, fontSize=9.5, leading=14)
    right = thai_style("qt-right", fontSize=9.5, leading=14, alignment=TA_RIGHT)
    small_right = thai_style("qt-small-right", fontSize=8.5, leading=12, alignment=TA_RIGHT,
                             textColor=colors.HexColor("#555555"))
    right_bold = thai_style("qt-right-bold", bold=True, fontSize=10.5, leading=15, alignment=TA_RIGHT)
    title = thai_style("qt-title", bold=True, fontSize=16, leading=22, alignment=TA_RIGHT)
    seller_name_style = thai_style("qt-seller", bold=True, fontSize=12, leading=17)

    seller, customer = parties or (quotation.seller_snapshot or {}, quotation.customer_snapshot or {})
    draft = quotation.status == "DRAFT"
    seller_block = seller_lines(seller, body, small, seller_name_style, logo)

    head_right = [
        _p("ใบเสนอราคา / QUOTATION", title),
        Spacer(1, 4),
        _p(f"เลขที่ / No. {quotation.quotation_number or DRAFT_NUMBER}", right),
        _p(f"วันที่ / Date {_date(quotation.issue_date)}", right),
        _p(f"ยืนราคาถึง / Valid until {_date(quotation.valid_until)}", right),
    ]
    header = Table([[seller_block, head_right]], colWidths=[105 * mm, 75 * mm])
    header.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))

    customer_block = customer_box(customer, body, small, bold)

    rows = [[_p("#", bold), _p("รายการ / Description", bold), _p("จำนวน / Qty", right),
             _p("ราคาต่อหน่วย / Unit price", right), _p("จำนวนเงิน / Amount", right)]]
    for item in quotation.items:
        rows.append([_p(item.line_no, body), _p(item.description, body), quantity_cell(item, right, small_right),
                     _p(_money(item.unit_price), right), _p(_money(item.line_total), right)])
    lines = Table(rows, colWidths=[10 * mm, 78 * mm, 28 * mm, 32 * mm, 32 * mm], repeatRows=1)
    lines.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 0.8, colors.black),
        ("LINEBELOW", (0, 0), (-1, 0), 0.6, colors.black),
        ("LINEBELOW", (0, -1), (-1, -1), 0.8, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F2F2")),
    ]))

    vat_on = bool(seller.get("vat_registered"))
    totals = [[_p("รวมเป็นเงิน / Subtotal", right), _p(_money(quotation.subtotal), right)]]
    if vat_on:
        rate = seller.get("vat_rate") or "7.00"
        totals += [[_p("มูลค่าก่อนภาษี / Amount before VAT", right), _p(_money(quotation.vat_base), right)],
                   [_p(f"ภาษีมูลค่าเพิ่ม / VAT {rate}%", right), _p(_money(quotation.vat_amount), right)]]
    totals.append([_p("ยอดรวมทั้งสิ้น / Grand total (THB)", right_bold), _p(_money(quotation.grand_total), right_bold)])
    totals_table = Table(totals, colWidths=[148 * mm, 32 * mm])
    totals_table.setStyle(TableStyle([("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black),
                                      ("LINEBELOW", (0, -1), (-1, -1), 1.2, colors.black)]))

    story = [header, Spacer(1, 8), customer_block, Spacer(1, 8), lines, Spacer(1, 4), totals_table,
             Spacer(1, 4), _p(f"({baht_text(Decimal(quotation.grand_total))})", right), Spacer(1, 10)]
    if quotation.notes:
        story += [_p("หมายเหตุ / Notes", bold), _p(quotation.notes, body), Spacer(1, 8)]
    if not vat_on:
        story.append(_p("เอกสารนี้ไม่ใช่ใบกำกับภาษี / This document is not a tax invoice.", small))

    signatures = Table([[
        [Spacer(1, 18), _p("......................................", body), _p("ผู้เสนอราคา / Authorized by", small)],
        [Spacer(1, 18), _p("......................................", body), _p("ผู้อนุมัติซื้อ / Accepted by", small)],
    ]], colWidths=[90 * mm, 90 * mm])
    story += [Spacer(1, 18), signatures]

    buffer = BytesIO()
    template = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
        title=f"Quotation {quotation.quotation_number or 'draft'}", author=seller.get("legal_name_en") or "",
    )
    build_document(template, story, *document_marks(draft))
    return buffer.getvalue()
