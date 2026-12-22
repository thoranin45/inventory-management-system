"""The packing slip (A4) and the shipping label (100 x 150 mm) of a sales order."""
import re
from decimal import Decimal

import pytest
from reportlab.lib.units import mm
from reportlab.platypus import KeepInFrame, Paragraph, Table

from app.core.config import settings
from app.models import CompanyProfile, Product, ProductBatch, SalesOrder, SalesOrderBatchAllocation, SalesOrderItem, Unit
from app.repositories.sales_order_repository import SalesOrderRepository
from app.services import shipping_papers
from app.services.sales_order_service import get_sales_order_service
from tests.test_invoices import customer, make_order  # noqa: F401

URL = "/api/v1/sales-orders"
SHIP_TO = {"name": "คุณสมหญิง ใจดี", "address": "99/1 ถนนสุขุมวิท\nเขตคลองเตย กรุงเทพฯ 10110", "phone": "081-000-0000",
           "note": "ฝากไว้ที่ป้อมยาม"}


def _texts(flowables) -> list[str]:
    """Every printed paragraph in order (shaped Thai can't be read back from a PDF)."""
    found = []
    for flowable in flowables:
        if isinstance(flowable, Paragraph):
            found.append(flowable.getPlainText())
        elif isinstance(flowable, Table):
            for row in flowable._cellvalues:
                for cell in row:
                    found += _texts(cell if isinstance(cell, (list, tuple)) else [cell])
    return found


def _pages(pdf: bytes) -> list[tuple[float, float]]:
    return [(float(w), float(h)) for w, h in re.findall(rb"/MediaBox \[ 0 0 ([\d.]+) ([\d.]+) \]", pdf)]


def _order(db, order) -> dict:
    db.expire_all()
    return get_sales_order_service(sales_order_repo=SalesOrderRepository(db), sales_order_id=order.id)


@pytest.fixture
def shipped(db_session, make_order):  # noqa: F811
    """A shipped order with its own delivery address; the gloves have a unit and came from two lots."""
    order = make_order()
    db_session.get(Product, order.products[1].id).base_unit = Unit(code=f"U-{order.id}", name="คู่", unit_type="GENERAL")
    order.ship_to, order.shipment_number = dict(SHIP_TO), f"SHP-{order.id}"
    line = db_session.query(SalesOrderItem).filter_by(sales_order_id=order.id, product_id=order.products[1].id).one()
    for lot, quantity in (("LOT-A", "1.000"), ("LOT-B", "2.000")):
        batch = ProductBatch(product_id=line.product_id, lot_no=lot, quantity=Decimal("0"))
        db_session.add(batch)
        db_session.flush()
        db_session.add(SalesOrderBatchAllocation(sales_order_id=order.id, sales_order_item_id=line.id, batch_id=batch.id,
                                                 quantity=Decimal(quantity)))
    db_session.commit()
    return order


@pytest.mark.parametrize("paper, size", [("packing-slip", (210, 297)), ("shipping-label", (100, 150))])
def test_both_roles_can_print_one_page_of_the_right_size(client, admin_headers, warehouse_headers, shipped, paper, size):
    for headers in (admin_headers, warehouse_headers):
        response = client.get(f"{URL}/{shipped.id}/{paper}/pdf", headers=headers)
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "application/pdf" and response.headers["cache-control"] == "no-store"
        assert response.headers["content-disposition"].startswith(f'inline; filename="{shipped.so_number}-')
        (page,) = _pages(response.content)
        assert page == pytest.approx([side * mm for side in size], abs=0.1)
    assert client.get(f"{URL}/999999999/{paper}/pdf", headers=admin_headers).status_code == 404
    client.cookies.clear()
    assert client.get(f"{URL}/{shipped.id}/{paper}/pdf").status_code == 401


def test_a_cancelled_order_has_no_papers(client, admin_headers, make_order):  # noqa: F811
    order = make_order("CANCELLED")
    for paper in ("packing-slip", "shipping-label"):
        assert client.get(f"{URL}/{order.id}/{paper}/pdf", headers=admin_headers).status_code == 409


def test_the_slip_lists_goods_and_lots_without_prices(db_session, shipped):
    order = _order(db_session, shipped)
    rows = shipping_papers._slip_rows(db_session, order)
    texts = _texts(shipping_papers._slip_story(order, rows, {"name": "ร้านทดสอบ", "address": "1 ถนนใหญ่", "phone": "02-000-0000"}, None))
    at = texts.index("ถุงมือ")
    assert texts[at - 1] == shipped.products[1].sku
    assert texts[at + 1:at + 4] == ["ล็อต / Lot LOT-A x 1.000", "ล็อต / Lot LOT-B x 2.000", "3.000 คู่"]
    assert "1.125" in texts and f"ใบสั่งขาย / Order {shipped.so_number}" in texts
    assert f"เลขที่จัดส่ง / Shipment {shipped.shipment_number}" in texts and "คุณสมหญิง ใจดี" in texts
    assert "หมายเหตุ / Note ฝากไว้ที่ป้อมยาม" in texts
    assert not [t for t in texts if "10.01" in t or "250.00" in t or "761.26" in t]


def test_a_long_order_continues_on_more_pages(client, admin_headers, db_session, shipped):
    products = [Product(sku=f"SP-{shipped.id}-{n}", product_name=f"สินค้า {n}", price=Decimal("1"), stock_qty=0) for n in range(60)]
    db_session.add_all(products)
    db_session.flush()
    db_session.add_all([SalesOrderItem(sales_order_id=shipped.id, product_id=product.id, quantity=Decimal("1"),
                                       unit_price=Decimal("1"), total_price=Decimal("1")) for product in products])
    db_session.commit()
    assert len(_pages(client.get(f"{URL}/{shipped.id}/packing-slip/pdf", headers=admin_headers).content)) >= 2


def test_the_label_shows_who_where_and_a_bar_code(db_session, shipped):
    order = _order(db_session, shipped)
    texts = _texts(shipping_papers._label_story(order, {"name": "ร้านทดสอบ", "address": "1 ถนนใหญ่", "phone": "02-000-0000"}))
    assert texts[:4] == ["ผู้ส่ง / From", "ร้านทดสอบ", "1 ถนนใหญ่", "โทร / Tel 02-000-0000"]
    assert texts[4:6] == ["ผู้รับ / To", "คุณสมหญิง ใจดี"] and "โทร 081-000-0000" in texts
    assert "TEST" not in " ".join(texts)
    code, *foot = shipping_papers._label_foot(order)
    assert code.value == shipped.so_number and code.width <= shipping_papers.LABEL_WIDTH
    assert _texts(foot) == [shipped.so_number, f"จัดส่ง / Shipment {shipped.shipment_number} · รายการสินค้า / Items 2"]


def test_a_very_long_address_still_fits_on_one_label(client, admin_headers, db_session, shipped, monkeypatch):
    order = db_session.get(SalesOrder, shipped.id)
    order.ship_to = {**SHIP_TO, "name": "บริษัท " + "ยาวมาก " * 30, "address": "\n".join(["99/1 ถนนสุขุมวิท เขตคลองเตย"] * 20),
                     "note": "โทรก่อนส่ง " * 30}
    db_session.commit()
    heights = []
    draw = KeepInFrame.drawOn
    monkeypatch.setattr(KeepInFrame, "drawOn", lambda self, canvas, x, y, *a, **k: (heights.append(y), draw(self, canvas, x, y, *a, **k))[1])
    pdf = client.get(f"{URL}/{shipped.id}/shipping-label/pdf", headers=admin_headers).content
    assert len(_pages(pdf)) == 1
    assert heights[0] >= shipping_papers.LABEL_MARGIN + shipping_papers.LABEL_FOOT - 0.5  # never over the bar code


def test_a_test_system_says_so_on_the_label(db_session, shipped, monkeypatch):
    monkeypatch.setattr(settings, "pdf_test_watermark", True)
    order = _order(db_session, shipped)
    assert _texts(shipping_papers._label_story(order, {"name": "ร้าน"}))[0] == "ทดสอบ / TEST"


def test_an_order_without_a_customer_or_company_profile_still_prints(client, admin_headers, db_session, make_order):  # noqa: F811
    order = make_order("READY_TO_SHIP")
    db_session.query(CompanyProfile).delete()
    db_session.get(SalesOrder, order.id).customer_id = None
    db_session.commit()
    for paper in ("packing-slip", "shipping-label"):
        assert client.get(f"{URL}/{order.id}/{paper}/pdf", headers=admin_headers).status_code == 200
