"""The two warehouse papers of a sales order: the packing slip (A4) and the shipping label.

- The packing slip goes in the box: what was sent and how much, with lots, no prices.
- The label is one 100 x 150 mm page (the usual courier label). Everything fits
  on that one page: a long address prints smaller, it never runs onto a second label.

Both show the order as it is now (warehouse papers, not tax documents), are the
same for every reader of the order, and are never written to disk.
"""
from __future__ import annotations

from datetime import datetime, timezone
from io import BytesIO
from typing import Any

from reportlab.graphics.barcode.code128 import Code128
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import KeepInFrame, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core import batch_eligibility
from app.core.config import settings
from app.core.exceptions import AppException
from app.core.pdf_fonts import build_document, thai_style
from app.models import Product, ProductBatch
from app.services.company_profile_service import get_company_logo_png, sender_block
from app.services.quotation_pdf import _date, _p, _qty, document_marks, logo_flowable, quantity_texts

LABEL_SIZE = (100 * mm, 150 * mm)
LABEL_MARGIN = 5 * mm
LABEL_WIDTH = LABEL_SIZE[0] - 2 * LABEL_MARGIN
BARCODE_HEIGHT = 14 * mm
# The part of the label under the addresses: the bar code and the numbers.
LABEL_FOOT = 34 * mm

_FLUSH = [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
          ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
          ("VALIGN", (0, 0), (-1, -1), "TOP")]


def _printable(order: dict[str, Any]) -> None:
    if order["status"] == "CANCELLED":
        raise AppException(message="This order is cancelled; there is nothing to send", status_code=409)


def _day(instant: datetime | None) -> str:
    """The business day of a stored time. Order times without a zone are UTC."""
    if instant is None:
        return "-"
    zone = batch_eligibility.business_timezone()
    return _date((instant if instant.tzinfo else instant.replace(tzinfo=timezone.utc)).astimezone(zone).date())


def _barcode(value: str, width: float) -> Code128:
    """Code 128 as wide as ``width`` allows, with bars no thinner than a label printer can draw."""
    module = 0.5 * mm
    while Code128(value, barWidth=module, barHeight=BARCODE_HEIGHT, quiet=1).width > width and module > 0.2 * mm:
        module -= 0.02 * mm
    code = Code128(value, barWidth=module, barHeight=BARCODE_HEIGHT, quiet=1)
    code.hAlign = "CENTER"
    return code


# ================================================================ packing slip


def _slip_rows(db: Session, order: dict[str, Any]) -> list[dict[str, Any]]:
    """The order's lines with the names a person packs by, and the lots taken for each."""
    products = {p.id: p for p in db.execute(select(Product).options(selectinload(Product.base_unit)).where(
        Product.id.in_({i["product_id"] for i in order["items"]}))).scalars()}
    lots = dict(db.execute(select(ProductBatch.id, ProductBatch.lot_no).where(ProductBatch.id.in_(
        {a["batch_id"] for i in order["items"] for a in i["batch_allocations"]}))).all())
    return [{
        "sku": products[i["product_id"]].sku if i["product_id"] in products else "",
        "name": products[i["product_id"]].product_name if i["product_id"] in products else f"#{i['product_id']}",
        "lots": [(lots.get(a["batch_id"]) or f"#{a['batch_id']}", a["quantity"]) for a in i["batch_allocations"]],
        "quantity": quantity_texts(
            i["quantity"], i["unit_name"], i["unit_factor"],
            i["base_unit_name"] or (products[i["product_id"]].unit_name if i["product_id"] in products else None)),
    } for i in order["items"]]


def _slip_story(order: dict[str, Any], rows: list[dict[str, Any]], sender: dict, logo: bytes | None) -> list:
    body = thai_style("ps-body", fontSize=10, leading=15)
    small = thai_style("ps-small", fontSize=8.5, leading=12, textColor=colors.HexColor("#555555"))
    bold = thai_style("ps-bold", bold=True, fontSize=10, leading=15)
    right = thai_style("ps-right", fontSize=10, leading=15, alignment=TA_RIGHT)
    right_bold = thai_style("ps-right-bold", bold=True, fontSize=10, leading=15, alignment=TA_RIGHT)
    title = thai_style("ps-title", bold=True, fontSize=16, leading=22, alignment=TA_RIGHT)
    from_name = thai_style("ps-from", bold=True, fontSize=12, leading=17)

    image = logo_flowable(logo)
    left: list = [image, Spacer(1, 3)] if image is not None else []
    left.append(_p(sender.get("name") or "-", from_name))
    if sender.get("address"):
        left.append(_p(sender["address"], small))
    if sender.get("phone"):
        left.append(_p(f"โทร / Tel {sender['phone']}", small))
    head = [_p("ใบแพ็กสินค้า / PACKING SLIP", title), Spacer(1, 4),
            _p(f"ใบสั่งขาย / Order {order['so_number']}", right),
            _p(f"วันที่สั่ง / Order date {_day(order['created_at'])}", right)]
    if order.get("shipment_number"):
        head.append(_p(f"เลขที่จัดส่ง / Shipment {order['shipment_number']}", right))
    if order.get("shipped_at"):
        head.append(_p(f"วันที่ส่ง / Shipped {_day(order['shipped_at'])}", right))
    elif order.get("promised_date"):
        head.append(_p(f"นัดส่ง / Promised {_date(order['promised_date'])}", right))
    if order.get("customer_reference"):
        head.append(_p(f"PO ลูกค้า / Customer PO {order['customer_reference']}", right))
    if order.get("carrier") or order.get("tracking_number"):
        head.append(_p("ขนส่ง / Carrier " + " ".join(filter(None, (order.get("carrier"), order.get("tracking_number")))), right))
    header = Table([[left, head]], colWidths=[100 * mm, 80 * mm], style=TableStyle(_FLUSH))

    to = order.get("ship_to") or {}
    ship_to = [_p("ผู้รับ / Ship to", small), _p(to.get("name") or "-", bold)]
    if to.get("address"):
        ship_to.append(_p(to["address"], body))
    if to.get("phone"):
        ship_to.append(_p(f"โทร / Tel {to['phone']}", body))
    if to.get("note"):
        ship_to.append(_p(f"หมายเหตุ / Note {to['note']}", body))
    party = Table([[ship_to]], colWidths=[180 * mm], style=TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#999999")), ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))

    table = [[_p("#", bold), _p("SKU", bold), _p("สินค้า / Item", bold), _p("จำนวน / Qty", right_bold),
              _p("ตรวจ / Check", right_bold)]]
    for number, row in enumerate(rows, start=1):
        item = [_p(row["name"], body)] + [_p(f"ล็อต / Lot {lot}  x {_qty(quantity)}", small)
                                          for lot, quantity in row["lots"]]
        table.append([_p(number, body), _p(row["sku"], body), item,
                      [_p(text, right) for text in row["quantity"]], ""])
    boxes = [("BOX", (4, i), (4, i), 0.6, colors.HexColor("#999999")) for i in range(1, len(table))]
    lines = Table(table, colWidths=[10 * mm, 34 * mm, 78 * mm, 28 * mm, 30 * mm], repeatRows=1)
    lines.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 0.8, colors.black), ("LINEBELOW", (0, 0), (-1, 0), 0.6, colors.black),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, colors.HexColor("#CCCCCC")),
        ("LINEBELOW", (0, -1), (-1, -1), 0.8, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F2F2")), *boxes]))

    def sign(words: str) -> list:
        return [Spacer(1, 18), _p("................................", body), _p(words, small)]

    signatures = Table([[sign("ผู้แพ็ก / Packed by"), sign("ผู้ตรวจ / Checked by"), sign("ผู้รับ / Received by")]],
                       colWidths=[60 * mm] * 3)
    return [header, Spacer(1, 8), party, Spacer(1, 8), lines, Spacer(1, 14), signatures]


def packing_slip_pdf(db: Session, order: dict[str, Any]) -> bytes:
    _printable(order)
    sender = sender_block(db)
    buffer = BytesIO()
    template = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
        title=f"Packing slip {order['so_number']}", author=sender.get("name") or "")
    build_document(template, _slip_story(order, _slip_rows(db, order), sender, get_company_logo_png(db)),
                   *document_marks(draft=False))
    return buffer.getvalue()


# ================================================================ shipping label


def _label_story(order: dict[str, Any], sender: dict) -> list:
    small = thai_style("sl-small", fontSize=9, leading=13)
    from_name = thai_style("sl-from", bold=True, fontSize=10, leading=14.5)
    name = thai_style("sl-name", bold=True, fontSize=17, leading=25)
    address = thai_style("sl-address", fontSize=14, leading=21)
    phone = thai_style("sl-phone", bold=True, fontSize=15, leading=22)
    test = thai_style("sl-test", bold=True, fontSize=11, leading=16, alignment=TA_CENTER)

    story: list = [_p("ทดสอบ / TEST", test)] if settings.pdf_test_watermark else []
    story += [_p("ผู้ส่ง / From", small), _p(sender.get("name") or "-", from_name)]
    if sender.get("address"):
        story.append(_p(sender["address"], small))
    if sender.get("phone"):
        story.append(_p(f"โทร / Tel {sender['phone']}", small))
    to = order.get("ship_to") or {}
    box = [_p("ผู้รับ / To", small), _p(to.get("name") or "-", name)]
    if to.get("address"):
        box.append(_p(to["address"], address))
    if to.get("phone"):
        box.append(_p(f"โทร {to['phone']}", phone))
    if to.get("note"):
        box.append(_p(f"หมายเหตุ / Note {to['note']}", small))
    story += [Spacer(1, 6), Table([[box]], colWidths=[LABEL_WIDTH], style=TableStyle([
        ("BOX", (0, 0), (-1, -1), 1.4, colors.black), ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7), ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))]
    return story


def _label_foot(order: dict[str, Any]) -> list:
    center = thai_style("sl-center", bold=True, fontSize=12, leading=17, alignment=TA_CENTER)
    small = thai_style("sl-foot", fontSize=9, leading=13, alignment=TA_CENTER)
    numbers = [f"จัดส่ง / Shipment {order['shipment_number']}"] if order.get("shipment_number") else []
    # Lines, not a sum of quantities: one order can mix pieces and kilograms.
    numbers.append(f"รายการสินค้า / Items {len(order['items'])}")
    return [_barcode(order["so_number"], LABEL_WIDTH), Spacer(1, 2), _p(order["so_number"], center),
            _p(" · ".join(numbers), small)]


def shipping_label_pdf(db: Session, order: dict[str, Any]) -> bytes:
    _printable(order)
    sender = sender_block(db)
    height = LABEL_SIZE[1] - 2 * LABEL_MARGIN
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=LABEL_SIZE)
    canvas.setTitle(f"Shipping label {order['so_number']}")
    canvas.setAuthor(sender.get("name") or "")
    top = KeepInFrame(LABEL_WIDTH, height - LABEL_FOOT, _label_story(order, sender), mode="shrink")
    _, tall = top.wrapOn(canvas, LABEL_WIDTH, height - LABEL_FOOT)
    top.drawOn(canvas, LABEL_MARGIN, LABEL_SIZE[1] - LABEL_MARGIN - tall)
    foot = Table([[f] for f in _label_foot(order)], colWidths=[LABEL_WIDTH],
                 style=TableStyle([*_FLUSH, ("ALIGN", (0, 0), (-1, -1), "CENTER")]))
    foot.wrapOn(canvas, LABEL_WIDTH, LABEL_FOOT)
    foot.drawOn(canvas, LABEL_MARGIN, LABEL_MARGIN)
    canvas.showPage()
    canvas.save()
    return buffer.getvalue()
