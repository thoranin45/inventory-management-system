"""F4b: payment voucher PDF (A4, Thai + English), same layout as the receipt PDF.

Rendered on the fly from the voucher's own snapshots; never written to disk.
The withholding-tax certificate (50 ทวิ) is NOT generated here.
"""
from reportlab.lib.units import mm
from reportlab.platypus import Table

from app.models import PaymentVoucher
from app.services.invoice_pdf import _LINE_STYLE, _build, _styles
from app.services.payment_pdf import METHOD_LABELS
from app.services.quotation_pdf import _money, _date, _p


def render_voucher_pdf(voucher: PaymentVoucher, bills: dict[int, object]) -> bytes:
    s = _styles("pv")
    seller = voucher.seller_snapshot or {}
    head = [f"เลขที่ / No. {voucher.voucher_number}", f"วันที่จ่าย / Paid {_date(voucher.paid_date)}",
            f"จ่ายโดย / Paid by {METHOD_LABELS.get(voucher.method, voucher.method)}"]
    if voucher.reference:
        head.append(f"อ้างอิง / Ref. {voucher.reference}")
    if voucher.status == "VOID":
        head.append("ยกเลิกแล้ว / VOID")
    has_wht = bool(voucher.wht_total)
    header = [_p("#", s["bold"]), _p("บิล / Bill", s["bold"]), _p("ใบแจ้งหนี้ผู้จำหน่าย / Supplier invoice", s["bold"])]
    widths = [10 * mm, 50 * mm, 56 * mm, 64 * mm]
    if has_wht:
        header += [_p("จ่ายเงิน / Paid", s["right"]), _p("หัก ณ ที่จ่าย / WHT", s["right"])]
        widths = [10 * mm, 40 * mm, 40 * mm, 30 * mm, 30 * mm, 30 * mm]
    header.append(_p("ชำระหนี้ / Settled", s["right"]))
    rows = [header]
    for a in voucher.allocations:
        bill = bills.get(a.supplier_bill_id)
        row = [_p(a.line_no, s["body"]),
               _p(getattr(bill, "bill_number", None) or f"#{a.supplier_bill_id}", s["body"]),
               _p(getattr(bill, "supplier_invoice_no", None) or "-", s["body"])]
        if has_wht:
            certificate = f" ({a.wht_certificate_no})" if a.wht_certificate_no else ""
            row += [_p(_money(a.amount), s["right"]), _p(_money(a.wht_amount) + certificate, s["right"])]
        row.append(_p(_money(a.amount + a.wht_amount), s["right"]))
        rows.append(row)
    lines = Table(rows, colWidths=widths, repeatRows=1)
    lines.setStyle(_LINE_STYLE)
    totals = []
    if has_wht:
        totals += [[_p("ชำระหนี้รวม / Total settled", s["right"]), _p(_money(voucher.settled_total), s["right"])],
                   [_p("หัก ณ ที่จ่าย / Withholding tax", s["right"]), _p(_money(voucher.wht_total), s["right"])]]
    totals.append([_p("จ่ายเงินสุทธิ / Amount paid (THB)", s["right_bold"]),
                   _p(_money(voucher.amount_total), s["right_bold"])])
    return _build("ใบสำคัญจ่าย / PAYMENT VOUCHER", head, seller, voucher.supplier_snapshot or {}, lines, totals,
                  voucher.amount_total, voucher.notes, ("ผู้จ่ายเงิน / Paid by", "ผู้รับเงิน / Received by"),
                  s, f"Payment voucher {voucher.voucher_number}", party_label="ผู้รับเงิน / Payee",
                  sales_document=False)
