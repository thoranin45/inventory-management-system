"""I4: the payment receipt on an 80 mm roll (GET /payment-receipts/{id}/pdf?paper=80mm)."""
import re
from decimal import Decimal

import pytest
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Table

from app.core.config import settings
from app.models import CompanyProfile, Invoice, PaymentReceipt
from app.services import receipt_slip_pdf
from tests.test_invoices import _issued, customer, make_order  # noqa: F401
from tests.test_payments import RC, _paid


def _lines(db, receipt_id: int) -> list[str]:
    """The printed text line by line, the cells of a row joined with " | " (shaped Thai can't be read back from a PDF)."""
    db.expire_all()
    receipt = db.get(PaymentReceipt, receipt_id)
    invoices = {a.invoice_id: db.get(Invoice, a.invoice_id) for a in receipt.allocations}
    lines = []
    for flowable in receipt_slip_pdf._story(receipt, invoices, receipt_slip_pdf._styles(), None):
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
    assert _page(taller.content)[1] > height + 40 * 11

    a4 = client.get(url, headers=admin_headers)
    assert _page(a4.content)[0] == pytest.approx(210 * mm, abs=0.1)
    assert client.get(url, params={"paper": "58mm"}, headers=admin_headers).status_code == 422
    assert client.get(f"{RC}/999999999/pdf", params={"paper": "80mm"}, headers=admin_headers).status_code == 404


def test_one_invoice_lists_its_goods(client, admin_headers, make_order, customer, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "761.26")], reference="KBank 1234", notes="ขอบคุณ")
    lines = _lines(db_session, receipt["id"])
    assert f"เลขที่ / No. {receipt['receipt_number']}" in lines and "อ้างอิง / Ref. KBank 1234" in lines
    at = lines.index(f"ใบแจ้งหนี้ / Invoice {invoice['invoice_number']}")
    water, gloves = (item["description"] for item in invoice["items"])
    assert gloves.endswith("ถุงมือ")
    assert lines[at + 1:at + 7] == [
        water, "1.125 x 10.01 | 11.26", gloves, "3.000 x 250.00 | 750.00",
        "ยอดใบแจ้งหนี้ / Invoice total | 761.26", "รับเงิน / Received | 761.26"]
    assert "ขอบคุณ" in lines and "ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี" in lines
    assert not [line for line in lines if "VAT" in line or "ชำระครั้งนี้" in line or "TEST" in line or "VOID" in line]


def test_part_payment_with_withholding_tax(client, admin_headers, make_order, customer, db_session):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id,
                    [(invoice["id"], "390.00", {"wht_amount": "10.00", "wht_certificate_no": "WHT-2026-0118"})])
    lines = _lines(db_session, receipt["id"])
    at = lines.index("ยอดใบแจ้งหนี้ / Invoice total | 761.26")
    assert lines[at + 1:at + 5] == ["ชำระครั้งนี้ / This payment | 400.00", "หัก ณ ที่จ่าย / WHT | -10.00",
                                    "หนังสือรับรอง / Certificate WHT-2026-0118", "รับเงิน / Received | 390.00"]


def test_several_invoices_are_listed_without_their_goods(client, admin_headers, make_order, customer,  # noqa: F811
                                                         db_session):
    first, second = _issued(client, admin_headers, make_order()), _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(first["id"], "761.26"), (second["id"], "100.00")])
    lines = _lines(db_session, receipt["id"])
    assert [line.split(" | ")[1] for line in lines if line.startswith("INV-")] == ["761.26", "100.00"]
    assert "ชำระหนี้รวม / Total settled | 861.26" in lines and "รับเงิน / Received | 861.26" in lines
    assert not [line for line in lines if "ถุงมือ" in line]


def test_vat_void_and_test_marks(client, admin_headers, make_order, customer, db_session, monkeypatch):  # noqa: F811
    db_session.merge(CompanyProfile(id=1, legal_name_th="บริษัท ทดสอบ จำกัด", tax_id="0105560000000", branch_code="00000",
                                    vat_registered=True, vat_rate=Decimal("7.00")))
    db_session.commit()
    invoice = _issued(client, admin_headers, make_order())
    assert invoice["grand_total"] == "814.55"
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "814.55")])
    lines = _lines(db_session, receipt["id"])
    assert "ก่อนภาษี / Before VAT | 761.26" in lines and "ภาษีมูลค่าเพิ่ม / VAT 7.00% | 53.29" in lines
    assert "เลขประจำตัวผู้เสียภาษี / Tax ID 0105560000000" in lines and "สำนักงานใหญ่ / Head office" in lines
    # a VAT company's slip must not pass for an abbreviated tax invoice either
    assert "ใบเสร็จรับเงินเท่านั้น ไม่ใช่ใบกำกับภาษี" in lines

    client.post(f"{RC}/{receipt['id']}/void", json={"reason": "ผิดใบ"}, headers=admin_headers)
    monkeypatch.setattr(settings, "pdf_test_watermark", True)
    lines = _lines(db_session, receipt["id"])
    assert lines[0] == "ทดสอบ / TEST" and "ยกเลิกแล้ว / VOID" in lines
    response = client.get(f"{RC}/{receipt['id']}/pdf", params={"paper": "80mm"}, headers=admin_headers)
    assert response.status_code == 200
