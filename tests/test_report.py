import pytest
import io
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy.orm import Session

from app.models import ProductBatch, StockTransaction
from tests.test_invoices import customer, make_order  # noqa: F401 - fixtures


def _create_product(
    client: TestClient,
    admin_headers: dict[str, str],
    *,
    stock_qty: int = 0,
    price: float = 100.00,
) -> dict:
    unique_value = uuid4().hex[:10].upper()

    response = client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={
            "sku": f"REPORT-{unique_value}",
            "barcode": f"881{unique_value}",
            "product_name": (
                f"Report Product {unique_value}"
            ),
            "price": price,
            "stock_qty": 0,
            "category_id": None,
        },
    )

    assert response.status_code in {200, 201}

    product = response.json()["data"]
    if stock_qty:
        # Non-batch opening receipt (batch tests use _create_batch instead).
        stock = client.post("/api/v1/stock/in", headers=admin_headers, json={
            "product_id": product["id"], "quantity": stock_qty, "remark": "Test opening receipt",
        })
        assert stock.status_code == 200
        product = client.get(f"/api/v1/products/{product['id']}", headers=admin_headers).json()["data"]
    return product


def _create_customer(
    client: TestClient,
    admin_headers: dict[str, str],
) -> dict:
    unique_value = uuid4().hex[:10].upper()

    response = client.post(
        "/api/v1/customers",
        headers=admin_headers,
        json={
            "customer_name": (
                f"Report Customer {unique_value}"
            ),
            "phone": "0812345678",
            "email": (
                f"report_{unique_value.lower()}"
                "@example.com"
            ),
            "address": "Bangkok",
        },
    )

    assert response.status_code in {200, 201}

    return response.json()["data"]


def _create_batch(
    client: TestClient,
    admin_headers: dict[str, str],
    product_id: int,
    *,
    quantity: int,
    expiry_days: int,
) -> dict:
    manufacturing_date = date.today()

    # Batch inbound requires a batch-tracked product (server invariant).
    client.put(
        f"/api/v1/products/{product_id}",
        headers=admin_headers,
        json={"track_batch": True, "track_expiry": True},
    )

    response = client.post(
        "/api/v1/batches",
        headers=admin_headers,
        json={
            "product_id": product_id,
            "lot_no": (
                f"REPORT-LOT-"
                f"{uuid4().hex[:12].upper()}"
            ),
            "mfg_date": (
                manufacturing_date.isoformat()
            ),
            "expiry_date": (
                manufacturing_date
                + timedelta(days=expiry_days)
            ).isoformat(),
            "quantity": quantity,
        },
    )

    assert response.status_code == 201

    return response.json()["data"]["batch"]


def _create_sales_order(
    client: TestClient,
    admin_headers: dict[str, str],
    customer_id: int,
    product_id: int,
) -> dict:
    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": customer_id,
            "items": [
                {
                    "product_id": product_id,
                    "quantity": 2,
                    "unit_price": 150,
                }
            ],
        },
    )

    assert response.status_code == 200

    return response.json()["data"]


def test_stock_balance_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    product = _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=8,
        price=12.50,
    )

    response = warehouse_client.get(
        "/api/v1/reports/stock-balance"
    )

    assert response.status_code == 200

    data = response.json()

    item = next(
        (
            row
            for row in data
            if row["product_id"] == product["id"]
        ),
        None,
    )

    assert item is not None
    assert item["sku"] == product["sku"]
    assert item["stock_qty"] == 8
    assert float(item["price"]) == 12.50
    assert float(item["stock_value"]) == 100.00


def test_the_sales_report_counts_sales_only_in_the_days_asked_for(
    warehouse_client, make_order, customer, db_session,  # noqa: F811 - fixtures
) -> None:
    """Drafts and cancelled orders are listed but are not sales; days are Bangkok days."""
    orders = {status: make_order(status) for status in ("DRAFT", "CANCELLED", "CONFIRMED", "COMPLETED", "SHIPPED")}
    # stored in UTC: 17:00 is midnight in Bangkok, so two sales on the 4th (00:00 and 23:00) and one on the 5th
    times = {"DRAFT": (4, 3), "CANCELLED": (4, 3), "CONFIRMED": (3, 17), "COMPLETED": (4, 16), "SHIPPED": (4, 17)}
    for status, (day, hour) in times.items():
        orders[status].created_at = datetime(2001, 5, day, hour)
    db_session.commit()
    amount = orders["DRAFT"].total_amount

    def get(path, **params):
        return warehouse_client.get(f"/api/v1/reports/{path}", params=params)

    may4 = {"date_from": "2001-05-04", "date_to": "2001-05-04"}
    assert get("sales-summary", **may4).json() == {"total_orders": 2, "total_sales_amount": float(2 * amount)}
    both = {"date_from": "2001-05-04", "date_to": "2001-05-05"}
    assert get("sales-summary", **both).json() == {"total_orders": 3, "total_sales_amount": float(3 * amount)}
    assert get("chart/sales", **both).json() == [
        {"date": "2001-05-04", "orders": 2, "sales": float(2 * amount)}, {"date": "2001-05-05", "orders": 1, "sales": float(amount)}]
    # the list and the workbook have every status, and follow the same filters
    listed = get("sales", **both, page_size=100).json()["data"]["items"]
    assert {r["id"] for r in listed} == {o.id for o in orders.values()}
    one = orders["SHIPPED"]
    assert get("sales-summary", **both, search=one.so_number).json()["total_orders"] == 1
    assert get("sales-summary", **both, status="CANCELLED").json()["total_orders"] == 0
    sheet = load_workbook(io.BytesIO(get("export/sales", **both, status="SHIPPED,DRAFT").content))["Sales Report"]
    assert [c.value for c in sheet[1]][1] == "Customer"
    rows = {r[0]: r for r in sheet.iter_rows(min_row=2, values_only=True)}
    assert set(rows) == {one.so_number, orders["DRAFT"].so_number}
    assert rows[one.so_number][1:] == (customer.customer_name, "SHIPPED", float(amount), datetime(2001, 5, 5, 0, 0))

    for path in ("sales-summary", "chart/sales", "sales", "export/sales"):
        assert get(path, date_from="2001-05-05", date_to="2001-05-04").status_code == 422


def test_sales_summary_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    before = warehouse_client.get(
        "/api/v1/reports/sales-summary"
    )

    assert before.status_code == 200

    before_data = before.json()

    customer = _create_customer(
        warehouse_client,
        admin_headers,
    )

    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    order = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
    )
    confirmed = warehouse_client.post(
        f"/api/v1/sales-orders/{order['sales_order_id']}/confirm", headers=admin_headers)
    assert confirmed.status_code == 200, confirmed.text

    after = warehouse_client.get(
        "/api/v1/reports/sales-summary"
    )

    assert after.status_code == 200

    after_data = after.json()

    assert after_data["total_orders"] == (
        before_data["total_orders"] + 1
    )

    # `total_sales_amount` is a running float total across every order in the
    # suite; compare the delta with tolerance, not an exact float ==.
    assert round(after_data["total_sales_amount"] - before_data["total_sales_amount"], 2) == 300


def test_the_last_day_of_the_movement_report_is_in_it(warehouse_client, make_order, db_session):  # noqa: F811
    product = make_order("DRAFT").products[0]
    # stored in UTC: 00:00 and 23:59 of 4 May in Bangkok, then the first minute of the 5th
    moves = [StockTransaction(product_id=product.id, transaction_type="OUT", quantity=Decimal("1"), created_at=at)
             for at in (datetime(2001, 5, 3, 17), datetime(2001, 5, 4, 16, 59), datetime(2001, 5, 4, 17))]
    db_session.add_all(moves)
    db_session.commit()

    def ids(**params):
        rows = warehouse_client.get("/api/v1/reports/stock-movement", params=params).json()["data"]["items"]
        return [r["id"] for r in reversed(rows)]

    first, second, third = (m.id for m in moves)
    assert ids(date_from="2001-05-04", date_to="2001-05-04") == [first, second]
    assert ids(date_from="2001-05-04", date_to="2001-05-05") == [first, second, third]
    # an instant still means that instant
    assert ids(date_from="2001-05-04T00:00:01", date_to="2001-05-04T17:00:00") == [second, third]


def test_stock_movement_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    stock_response = warehouse_client.post(
        "/api/v1/stock/in",
        headers=admin_headers,
        json={
            "product_id": product["id"],
            "quantity": 7,
            "remark": "Report movement test",
        },
    )

    assert stock_response.status_code == 200

    response = warehouse_client.get(
        "/api/v1/reports/stock-movement"
    )

    assert response.status_code == 200

    transactions = response.json()["data"]["items"]

    transaction = next(
        (
            row
            for row in transactions
            if (
                row["product_id"] == product["id"]
                and row["remark"]
                == "Report movement test"
            )
        ),
        None,
    )

    assert transaction is not None
    assert transaction["transaction_type"] == "IN"
    from decimal import Decimal as _D
    assert _D(str(transaction["quantity"])) == 7


def test_low_stock_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    low_product = _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=4,
    )

    high_product = _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=20,
    )

    response = warehouse_client.get(
        "/api/v1/reports/low-stock?threshold=10"
    )

    assert response.status_code == 200

    data = response.json()

    product_ids = [
        item["product_id"]
        for item in data
    ]

    assert low_product["id"] in product_ids
    assert high_product["id"] not in product_ids

    for item in data:
        assert item["stock_qty"] <= 10
        assert item["threshold"] == 10


def test_expiring_report_excludes_expired(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
    db_session: Session,
) -> None:
    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    expiring_batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=30,
    )

    future_batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=180,
    )

    expired_batch = ProductBatch(
        product_id=product["id"],
        lot_no=(
            f"REPORT-EXPIRED-"
            f"{uuid4().hex[:10].upper()}"
        ),
        mfg_date=(
            date.today() - timedelta(days=365)
        ),
        expiry_date=(
            date.today() - timedelta(days=1)
        ),
        quantity=5,
    )

    db_session.add(expired_batch)
    db_session.commit()
    db_session.refresh(expired_batch)

    response = warehouse_client.get(
        "/api/v1/reports/expiring?days=90"
    )

    assert response.status_code == 200

    data = response.json()

    batch_ids = [
        item["batch_id"]
        for item in data
    ]

    assert expiring_batch["id"] in batch_ids
    assert future_batch["id"] not in batch_ids
    assert expired_batch.id not in batch_ids


def test_sales_chart(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        warehouse_client,
        admin_headers,
    )

    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    order = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
    )
    confirmed = warehouse_client.post(
        f"/api/v1/sales-orders/{order['sales_order_id']}/confirm", headers=admin_headers)
    assert confirmed.status_code == 200, confirmed.text

    response = warehouse_client.get(
        "/api/v1/reports/chart/sales"
    )

    assert response.status_code == 200

    data = response.json()

    assert isinstance(data, list)
    assert len(data) >= 1

    for item in data:
        assert "date" in item
        assert "orders" in item
        assert "sales" in item


def test_stock_chart_sorted_descending(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=5,
    )

    _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=25,
    )

    response = warehouse_client.get(
        "/api/v1/reports/chart/stock"
    )

    assert response.status_code == 200

    data = response.json()

    quantities = [
        Decimal(str(item["stock_qty"]))
        for item in data
    ]

    assert quantities == sorted(
        quantities,
        reverse=True,
    )


def test_expiry_chart_sorted_ascending(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=60,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=20,
    )

    response = warehouse_client.get(
        "/api/v1/reports/chart/expiry"
    )

    assert response.status_code == 200

    data = response.json()

    expiry_dates = [
        item["expiry_date"]
        for item in data
    ]

    assert expiry_dates == sorted(expiry_dates)


def _assert_excel_response(
    response,
    expected_filename: str,
) -> None:
    assert response.status_code == 200

    content_type = response.headers.get(
        "content-type",
        "",
    )

    assert (
        "spreadsheetml" in content_type
        or "application/octet-stream"
        in content_type
    )

    disposition = response.headers.get(
        "content-disposition",
        "",
    )

    assert expected_filename in disposition

    assert response.content.startswith(b"PK")


def test_export_stock_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=5,
        price=25,
    )

    response = warehouse_client.get(
        "/api/v1/reports/export/stock"
    )

    _assert_excel_response(
        response,
        "stock_report.xlsx",
    )

    # Phase 9: no shared on-disk file; the export streams back and is deleted.
    assert not Path("exports/stock_report.xlsx").exists()

    workbook = load_workbook(io.BytesIO(response.content))
    worksheet = workbook["Stock Report"]

    assert worksheet.max_row >= 2
    assert worksheet["A1"].value == "Product ID"

    workbook.close()


def test_export_sales_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        warehouse_client,
        admin_headers,
    )

    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
    )

    response = warehouse_client.get(
        "/api/v1/reports/export/sales"
    )

    _assert_excel_response(
        response,
        "sales_report.xlsx",
    )

    workbook = load_workbook(io.BytesIO(response.content))
    worksheet = workbook["Sales Report"]

    assert worksheet.max_row >= 2
    assert worksheet["A1"].value == "SO Number"

    workbook.close()


def test_export_low_stock_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    _create_product(
        warehouse_client,
        admin_headers,
        stock_qty=3,
    )

    response = warehouse_client.get(
        (
            "/api/v1/reports/"
            "export/low-stock?threshold=10"
        )
    )

    _assert_excel_response(
        response,
        "low_stock_report.xlsx",
    )

    workbook = load_workbook(io.BytesIO(response.content))
    worksheet = workbook[
        "Low Stock Report"
    ]

    assert worksheet.max_row >= 2
    assert worksheet["E1"].value == "Threshold"

    workbook.close()


def test_export_expiring_report(
    warehouse_client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    product = _create_product(
        warehouse_client,
        admin_headers,
    )

    _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=30,
    )

    response = warehouse_client.get(
        (
            "/api/v1/reports/"
            "export/expiring?days=90"
        )
    )

    _assert_excel_response(
        response,
        "expiring_report.xlsx",
    )

    workbook = load_workbook(io.BytesIO(response.content))
    worksheet = workbook[
        "Expiring Report"
    ]

    assert worksheet.max_row >= 2
    assert worksheet["A1"].value == "Batch ID"
    assert worksheet["G1"].value == "Days Left"

    workbook.close()


@pytest.mark.parametrize(
    "path, first, qty_col",
    [
        ("export/stock", "รหัสสินค้า (ID)", "D1"),
        ("export/sales", "เลขที่ใบสั่งขาย", None),
        ("export/low-stock?threshold=10", "รหัสสินค้า (ID)", "D1"),
        ("export/expiring", "รหัสล็อต (ID)", "D1"),
    ],
)
def test_export_headers_follow_lang_th(client, admin_headers, path, first, qty_col):
    sep = "&" if "?" in path else "?"
    response = client.get(f"/api/v1/reports/{path}{sep}lang=th", headers=admin_headers)
    assert response.status_code == 200
    worksheet = load_workbook(io.BytesIO(response.content)).active
    assert worksheet["A1"].value == first
    if qty_col:
        assert worksheet[qty_col].value in ("จำนวนคงเหลือ", "จำนวน")


def test_export_rejects_unknown_lang(client, admin_headers):
    response = client.get("/api/v1/reports/export/stock?lang=fr", headers=admin_headers)
    assert response.status_code == 422
