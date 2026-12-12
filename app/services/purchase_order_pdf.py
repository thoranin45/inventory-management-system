"""UI pack 3c: purchase order PDF (A4, Thai + English), same layout as the invoice PDF.

Our company is the header (with the current logo), the supplier is the boxed
party. A confirmed order prints from the snapshots taken when it was
confirmed; a draft, or an order confirmed before 3c, prints today's company
profile and supplier, and a draft carries the "ร่าง / DRAFT" watermark.
Rendered on the fly, never written to disk. Not a tax document.
"""
from decimal import Decimal

from reportlab.lib.units import mm
from reportlab.platypus import Table

from app.core.money import round_money
from app.models import PurchaseOrder
from app.services.invoice_pdf import _LINE_STYLE, _build, _styles
from app.services.quotation_pdf import DRAFT_NUMBER, _date, _money, _p, _qty

STATUS_LABELS = {
    "DRAFT": "ร่าง / Draft",
    "CONFIRMED": "ยืนยันแล้ว / Confirmed",
    "PARTIALLY_RECEIVED": "รับบางส่วน / Partially received",
    "RECEIVED": "รับครบแล้ว / Received",
    "CANCELLED": "ยกเลิกแล้ว / Cancelled",
}


def render_purchase_order_pdf(po: PurchaseOrder, items: list, products: dict[int, object],
                              seller: dict, supplier: dict, logo: bytes | None = None) -> bytes:
    """``items`` are the order lines; ``products`` maps product id -> Product (name, SKU, unit)."""
    s = _styles("po")
    head = [f"เลขที่ / No. {po.po_number or DRAFT_NUMBER}",
            f"วันที่ / Date {_date(po.created_at.date() if po.created_at else None)}",
            f"สถานะ / Status {STATUS_LABELS.get(po.status, po.status)}"]
    rows = [[_p("#", s["bold"]), _p("รายการ / Description", s["bold"]), _p("จำนวน / Qty", s["right"]),
             _p("ราคาต่อหน่วย / Unit price", s["right"]), _p("จำนวนเงิน / Amount", s["right"])]]
    total = Decimal("0")
    for index, item in enumerate(sorted(items, key=lambda i: i.id), start=1):
        product = products.get(item.product_id)
        name = getattr(product, "product_name", None) or f"#{item.product_id}"
        sku = getattr(product, "sku", None)
        unit = getattr(getattr(product, "base_unit", None), "name", None)
        amount = round_money(Decimal(item.quantity) * Decimal(item.unit_price))
        total += amount
        quantity = _qty(item.quantity) + (f" {unit}" if unit else "")
        rows.append([_p(index, s["body"]), _p(f"{sku}  {name}" if sku else name, s["body"]),
                     _p(quantity, s["right"]), _p(_money(item.unit_price), s["right"]), _p(_money(amount), s["right"])])
    lines = Table(rows, colWidths=[10 * mm, 82 * mm, 28 * mm, 30 * mm, 30 * mm], repeatRows=1)
    lines.setStyle(_LINE_STYLE)
    totals = [[_p("รวมเป็นเงิน / Total (THB)", s["right_bold"]), _p(_money(total), s["right_bold"])]]
    return _build("ใบสั่งซื้อ / PURCHASE ORDER", head, seller, supplier, lines, totals, total, None,
                  ("ผู้สั่งซื้อ / Ordered by", "ผู้อนุมัติ / Approved by"), s,
                  f"Purchase order {po.po_number or 'draft'}", party_label="ผู้จำหน่าย / Supplier",
                  sales_document=False, logo=logo, draft=po.status == "DRAFT")
