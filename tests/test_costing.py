"""F4a: cost capture at PO receipt, COGS snapshot at shipment, gross-profit report."""
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO
from uuid import uuid4

from openpyxl import load_workbook

from app.core.batch_eligibility import business_today
from app.models import Product, ProductBatch, SalesOrderBatchAllocation
from tests import test_purchase_order as purchase
from tests import test_sales_order as sales

URL = "/api/v1/invoices"
GP = f"{URL}/gross-profit"


def _key(headers):
    return {**headers, "Idempotency-Key": uuid4().hex}


def _product(client, headers, *, batch: bool, standard_cost: str | None = None) -> dict:
    tag = uuid4().hex[:10].upper()
    body = {"sku": f"F4-{tag}", "barcode": f"887{tag}", "product_name": f"F4 cost {tag}", "price": "100.00",
            "track_batch": batch, "track_expiry": batch}
    if standard_cost is not None:
        body["standard_cost"] = standard_cost
    response = client.post("/api/v1/products", headers=headers, json=body)
    assert response.status_code in {200, 201}, response.text
    return response.json()["data"]


def _dates():
    today = date.today()
    return {"mfg_date": (today - timedelta(days=5)).isoformat(), "expiry_date": (today + timedelta(days=200)).isoformat()}


def _receive(client, headers, product: dict, quantity: str, price: str, lot: str | None = None) -> int:
    supplier = purchase._create_supplier(client, headers)
    po = client.post("/api/v1/purchase-orders", headers=_key(headers), json={
        "supplier_id": supplier["id"], "items": [{"product_id": product["id"], "quantity": quantity,
                                                  "unit_price": price}]})
    assert po.status_code == 201, po.text
    po_id = po.json()["data"]["id"]
    purchase._confirm_purchase_order(client, headers, po_id)
    line = {"product_id": product["id"], "quantity": quantity}
    if lot:
        line.update(lot_no=lot, **_dates())
    received = client.post(f"/api/v1/purchase-orders/{po_id}/receive", headers=_key(headers),
                           json={"items": [line]})
    assert received.status_code == 200, received.text
    return po_id


def _ship(client, headers, customer_id: int, product_id: int, quantity: int, unit_price: float) -> dict:
    order = sales._create_sales_order(client, headers, customer_id, product_id, quantity=quantity,
                                      unit_price=unit_price)
    order_id = order["sales_order_id"]
    sales._confirm_sales_order(client, headers, order_id)
    sales._ready_sales_order(client, headers, order_id)
    sales._ship_sales_order(client, headers, order_id)
    return order


def _invoice(client, headers, order_id: int) -> dict:
    draft = client.post(URL, json={"sales_order_id": order_id}, headers=headers)
    assert draft.status_code == 201, draft.text
    issued = client.post(f"{URL}/{draft.json()['data']['id']}/issue", headers=headers)
    assert issued.status_code == 200, issued.text
    return issued.json()["data"]


def _report(client, headers, **params) -> dict:
    today = business_today().isoformat()  # the app's (Bangkok) date, not the container's
    response = client.get(GP, headers=headers, params={"date_from": today, "date_to": today, **params})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _row(report: dict, key) -> dict:
    return next(r for r in report["rows"] if r["key"] == str(key))


# ---------------------------------------------------------------- capture


def test_po_receipt_sets_lot_cost_and_moving_average(client, admin_headers, db_session):
    lot_product = _product(client, admin_headers, batch=True)
    _receive(client, admin_headers, lot_product, "10", "12.50", lot="L-1")
    batch = db_session.query(ProductBatch).filter_by(product_id=lot_product["id"], lot_no="L-1").one()
    assert batch.unit_cost == Decimal("12.5000")

    plain = _product(client, admin_headers, batch=False)
    _receive(client, admin_headers, plain, "10", "10.00")
    _receive(client, admin_headers, plain, "5", "13.00")
    db_session.expire_all()
    # (10 x 10.00 + 5 x 13.00) / 15 = 11.0000
    assert db_session.get(Product, plain["id"]).average_cost == Decimal("11.0000")
    _receive(client, admin_headers, plain, "3", "7.77")
    db_session.expire_all()
    # (15 x 11 + 3 x 7.77) / 18 = 10.4616666 -> 10.4617
    assert db_session.get(Product, plain["id"]).average_cost == Decimal("10.4617")


def test_average_restarts_from_the_price_when_stock_is_empty(client, admin_headers, db_session):
    plain = _product(client, admin_headers, batch=False)
    customer = sales._create_customer(client, admin_headers)
    _receive(client, admin_headers, plain, "4", "10.00")
    _ship(client, admin_headers, customer["id"], plain["id"], 4, 30)
    _receive(client, admin_headers, plain, "2", "16.00")
    db_session.expire_all()
    assert db_session.get(Product, plain["id"]).average_cost == Decimal("16.0000")


# ---------------------------------------------------------------- snapshot and report


def test_shipment_freezes_cost_and_report_shows_profit(client, admin_headers, db_session):
    customer = sales._create_customer(client, admin_headers)
    product = _product(client, admin_headers, batch=True)
    _receive(client, admin_headers, product, "3", "20.00", lot="A")
    _receive(client, admin_headers, product, "5", "26.00", lot="B")
    order = _ship(client, admin_headers, customer["id"], product["id"], 5, 50)

    rows = db_session.query(SalesOrderBatchAllocation).filter_by(
        sales_order_id=order["sales_order_id"]).order_by(SalesOrderBatchAllocation.id).all()
    assert [(r.quantity, r.unit_cost, r.cost_source) for r in rows] == [
        (Decimal("3.000"), Decimal("20.0000"), "PO"), (Decimal("2.000"), Decimal("26.0000"), "PO")]

    invoice = _invoice(client, admin_headers, order["sales_order_id"])
    assert invoice["cost_summary"] == {"revenue": "250.00", "cogs": "112.00", "gross_profit": "138.00",
                                       "margin_percent": "55.20", "cost_missing_quantity": "0.000",
                                       "cost_complete": True}
    assert invoice["items"][0]["cost_total"] == "112.00"

    # A later change to the lot cost does not rewrite past profit.
    db_session.query(ProductBatch).filter_by(product_id=product["id"]).update({"unit_cost": Decimal("99")})
    db_session.commit()
    row = _row(_report(client, admin_headers, group_by="invoice"), invoice["id"])
    assert row == {**row, "label": invoice["invoice_number"], "revenue": "250.00", "cogs": "112.00",
                   "gross_profit": "138.00", "quantity": "5.000", "cost_missing_quantity": "0.000"}
    assert _row(_report(client, admin_headers, group_by="product"), product["id"])["sku"] == product["sku"]
    month = _report(client, admin_headers, group_by="month")
    assert _row(month, business_today().strftime("%Y-%m"))["invoice_count"] >= 1
    assert _row(_report(client, admin_headers, group_by="customer"), customer["id"])["revenue"] == "250.00"


def test_return_reverses_cost_and_adjustment_lowers_revenue(client, admin_headers):
    customer = sales._create_customer(client, admin_headers)
    product = _product(client, admin_headers, batch=True)
    _receive(client, admin_headers, product, "2", "10.00", lot="R-1")
    _receive(client, admin_headers, product, "4", "16.00", lot="R-2")
    order = _ship(client, admin_headers, customer["id"], product["id"], 5, 40)  # 2 x 10 + 3 x 16 = 68
    invoice = _invoice(client, admin_headers, order["sales_order_id"])

    # Returns take from the first allocation first, like the stock return does: 2 x 10.
    returned = client.post(f"/api/v1/sales-orders/{order['sales_order_id']}/return", headers=_key(admin_headers),
                           json={"items": [{"product_id": product["id"], "quantity": 2, "reason": "ชำรุด"}]})
    assert returned.status_code == 200, returned.text
    row = _row(_report(client, admin_headers, group_by="invoice"), invoice["id"])
    assert (row["quantity"], row["revenue"], row["cogs"], row["gross_profit"]) == ("3.000", "200.00", "48.00",
                                                                                   "152.00")
    note = client.post("/api/v1/adjustment-notes", headers=admin_headers, json={
        "invoice_id": invoice["id"], "sales_return_receipt_id": None, "reason": "คืนสินค้า",
        "items": [{"invoice_item_id": invoice["items"][0]["id"], "quantity": "2", "unit_price": "40.00"}]})
    assert note.status_code == 201, note.text
    issued = client.post(f"/api/v1/adjustment-notes/{note.json()['data']['id']}/issue", headers=admin_headers)
    assert issued.status_code == 200, issued.text
    row = _row(_report(client, admin_headers, group_by="invoice"), invoice["id"])
    assert (row["revenue"], row["cogs"], row["gross_profit"], row["margin_percent"]) == ("120.00", "48.00",
                                                                                         "72.00", "60.00")


def test_unknown_and_standard_cost(client, admin_headers, db_session):
    customer = sales._create_customer(client, admin_headers)
    unknown = sales._create_product(client, admin_headers)  # batch made by hand, standard cost 0
    sales._create_batch(client, admin_headers, unknown["id"], quantity=5, expiry_days=90)
    order = _ship(client, admin_headers, customer["id"], unknown["id"], 2, 10)
    invoice = _invoice(client, admin_headers, order["sales_order_id"])
    assert invoice["cost_summary"]["cost_complete"] is False
    assert invoice["cost_summary"]["cost_missing_quantity"] == "2.000"
    assert invoice["items"][0]["cost_missing_quantity"] == "2.000"
    row = _row(_report(client, admin_headers, group_by="invoice"), invoice["id"])
    assert (row["cogs"], row["cost_missing_quantity"]) == ("0.00", "2.000")

    standard = sales._create_product(client, admin_headers)
    db_session.get(Product, standard["id"]).standard_cost = Decimal("4.25")
    db_session.commit()
    sales._create_batch(client, admin_headers, standard["id"], quantity=5, expiry_days=90)
    order = _ship(client, admin_headers, customer["id"], standard["id"], 2, 10)
    allocation = db_session.query(SalesOrderBatchAllocation).filter_by(sales_order_id=order["sales_order_id"]).one()
    assert (allocation.unit_cost, allocation.cost_source) == (Decimal("4.2500"), "STANDARD")
    invoice = _invoice(client, admin_headers, order["sales_order_id"])
    assert invoice["cost_summary"]["cogs"] == "8.50"


def test_export_validation_and_admin_only(client, admin_headers, warehouse_headers):
    today = date.today()
    response = client.get(f"{GP}/export", headers=admin_headers,
                          params={"group_by": "product", "lang": "th", "date_from": today.isoformat()})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/vnd.openxmlformats")
    sheet = load_workbook(BytesIO(response.content)).active
    assert sheet["A1"].value == "กำไรขั้นต้น"
    assert [c.value for c in sheet[2]][:4] == ["สินค้า", "รหัสสินค้า", "จำนวนใบ", "จำนวนที่ขาย"]

    bad = client.get(GP, headers=admin_headers, params={"date_from": today.isoformat(),
                                                         "date_to": (today - timedelta(days=1)).isoformat()})
    assert bad.status_code == 422
    assert client.get(GP, headers=admin_headers, params={"group_by": "warehouse"}).status_code == 422
    assert client.get(GP, headers=warehouse_headers).status_code == 403
    assert client.get(f"{GP}/export", headers=warehouse_headers).status_code == 403
