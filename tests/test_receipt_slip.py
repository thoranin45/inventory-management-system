"""I4: the payment receipt on an 80 mm roll (GET /payment-receipts/{id}/pdf?paper=80mm)."""
import re
from decimal import Decimal

import pytest
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Table

from app.core.config import settings
from app.models import CompanyProfile, Invoice, InvoiceItem, PaymentReceipt, Product
from app.services import receipt_slip_pdf
from tests.test_invoices import _issued, customer, make_order  # noqa: F401
from tests.test_payments import RC, _paid


def _lines(db, receipt_id: int) -> list[str]:
    """The printed text line by line, the cells of a row joined with " | " (shaped Thai can't be read back from a PDF)."""
    db.expire_all()
    receipt = db.get(PaymentReceipt, receipt_id)
    invoices = {a.invoice_id: db.get(Invoice, a.invoice_id) for a in receipt.allocations}
    sold = {item.product_id for invoice in invoices.values() for item in invoice.items} - {None}
    products = {product_id: db.get(Product, product_id) for product_id in sold}
    lines = []
    for flowable in receipt_slip_pdf._story(receipt, invoices, products, receipt_slip_pdf._styles(), None):
        if isinstance(flowable, Paragraph):
            lines.append(flowable.getPlainText())
        elif isinstance(flowable, Table):
            lines.append(" | ".join(cell.getPlainText() for cell in flowable._cellvalues[0]))
    return lines


def _page(pdf: bytes) -> tuple[float, float]:
    boxes = re.findall(rb"/MediaBox \[ 0 0 ([\d.]+) ([\d.]+) \]", pdf)
    assert len(boxes) == 1  # one page: the printer cuts once
    return float(boxes[0][0]), float(boxes[0][1])


def test_slip_is_one_page_of_80_mm_and_as_tall_as_its_content(client, admin_headers, make_order, customer):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "761.26")])
    url = f"{RC}/{receipt['id']}/pdf"
    response = client.get(url, params={"paper": "80mm"}, headers=admin_headers)
    assert response.status_code == 200 and response.content.startswith(b"%PDF")
    assert f'{receipt["receipt_number"]}-80mm.pdf' in response.headers["content-disposition"]
    width, height = _page(response.content)
    assert width == pytest.approx(80 * mm, abs=0.01) and height >= 100 * mm

    long_note = _paid(client, admin_headers, customer.id, [(_issued(client, admin_headers, make_order())["id"], "761.26")],
                      notes="บรรทัด\n" * 40)
    taller = client.get(f"{RC}/{long_note['id']}/pdf", params={"paper": "80mm"}, headers=admin_headers)
    assert _page(taller.content)[1] > height + 40 * 10

    a4 = client.get(url, headers=admin_headers)
    assert _page(a4.content)[0] == pytest.approx(210 * mm, abs=0.1)
    assert client.get(url, params={"paper": "58mm"}, headers=admin_headers).status_code == 422
    assert client.get(f"{RC}/999999999/pdf", params={"paper": "80mm"}, headers=admin_headers).status_code == 404


def test_one_invoice_lists_its_goods(client, admin_headers, make_order, customer, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "761.26")], reference="KBank 1234", notes="ขอบคุณ")
    lines = _lines(db_session, receipt["id"])
    assert f"เลขที่ | {receipt['receipt_number']}" in lines and "ชำระโดย | โอนเงิน" in lines
    at = lines.index(f"ใบแจ้งหนี้ | {invoice['invoice_number']}")
    water, gloves = (item["description"].split(" ", 1)[1] for item in invoice["items"])  # without the product code
    assert gloves == "ถุงมือ"
    # paid in full and no VAT: the total follows the goods
    assert lines[at + 1:at + 6] == [f"{water} | 11.26", "1.125 × 10.01", f"{gloves} | 750.00", "3 × 250.00",
                                    "รับเงินแล้ว | 761.26"]
    assert "ขอบคุณ" in lines and lines[-1] == "ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี"
    # what the A4 receipt has and the slip leaves out
    assert not [line for line in lines if "KBank 1234" in line or " / " in line or "VAT" in line]


def test_part_payment_with_withholding_tax(client, admin_headers, make_order, customer, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id,
                    [(invoice["id"], "390.00", {"wht_amount": "10.00", "wht_certificate_no": "WHT-2026-0118"})])
    lines = _lines(db_session, receipt["id"])
    at = lines.index("ยอดใบแจ้งหนี้ | 761.26")
    assert lines[at + 1:at + 4] == ["ชำระครั้งนี้ | 400.00", "หัก ณ ที่จ่าย | -10.00", "รับเงินครั้งนี้ | 390.00"]


def test_a_part_payment_and_a_carton(client, admin_headers, make_order, customer, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "300.00")])
    line = db_session.query(InvoiceItem).filter_by(invoice_id=invoice["id"], line_no=2).one()
    line.quantity, line.unit_name, line.unit_factor, line.base_unit_name = Decimal("24"), "ลัง", Decimal("12"), "คู่"
    db_session.commit()
    lines = _lines(db_session, receipt["id"])
    assert "2 ลัง × 250.00" in lines
    assert lines[lines.index("ยอดใบแจ้งหนี้ | 761.26") + 1] == "รับเงินครั้งนี้ | 300.00"


def test_an_address_leaves_no_single_word_on_its_last_line():
    s = receipt_slip_pdf._styles()
    address = "28 หมู่ที่1 ตำบลนาอุดม อำเภอนิคมคำสร้อย จังหวัดมุกดาหาร 49130"
    paragraph = receipt_slip_pdf._balanced(address, s["small_center"])
    paragraph.wrap(receipt_slip_pdf.WIDTH, 0)
    assert len(paragraph.blPara.lines) == 2
    last = "".join(str(word) for word in paragraph.blPara.lines[-1][1]) if isinstance(paragraph.blPara.lines[-1], tuple) \
        else "".join(fragment.text for fragment in paragraph.blPara.lines[-1].words)
    assert "มุกดาหาร" in last and "49130" in last


def test_several_invoices_are_listed_without_their_goods(client, admin_headers, make_order, customer,  # noqa: F811
                                                         db_session):
    first, second = _issued(client, admin_headers, make_order()), _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(first["id"], "761.26"), (second["id"], "100.00")])
    lines = _lines(db_session, receipt["id"])
    assert [line.split(" | ")[1] for line in lines if line.startswith("INV-")] == ["761.26", "100.00"]
    assert "รับเงินแล้ว | 861.26" in lines
    assert not [line for line in lines if "ถุงมือ" in line]


def test_vat_void_and_test_marks(client, admin_headers, make_order, customer, db_session, monkeypatch):  # noqa: F811
    db_session.merge(CompanyProfile(id=1, legal_name_th="บริษัท ทดสอบ จำกัด", tax_id="0105560000000", branch_code="00000",
                                    vat_registered=True, vat_rate=Decimal("7.00")))
    db_session.commit()
    invoice = _issued(client, admin_headers, make_order())
    assert invoice["grand_total"] == "814.55"
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "814.55")])
    lines = _lines(db_session, receipt["id"])
    at = lines.index("ยอดก่อน VAT | 761.26")
    assert lines[at + 1:at + 3] == ["VAT 7% | 53.29", "รับเงินแล้ว | 814.55"]
    assert "เลขประจำตัวผู้เสียภาษี 0105560000000 (สำนักงานใหญ่)" in lines
    # a VAT company's slip must not pass for an abbreviated tax invoice either
    assert "ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี" in lines

    client.post(f"{RC}/{receipt['id']}/void", json={"reason": "ผิดใบ"}, headers=admin_headers)
    monkeypatch.setattr(settings, "pdf_test_watermark", True)
    lines = _lines(db_session, receipt["id"])
    assert lines[0] == "ทดสอบ" and "ยกเลิกแล้ว" in lines
    response = client.get(f"{RC}/{receipt['id']}/pdf", params={"paper": "80mm"}, headers=admin_headers)
    assert response.status_code == 200
