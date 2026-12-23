from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient


def _decimal(value) -> Decimal:
    return Decimal(str(value))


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
                f"Sales Test Customer {unique_value}"
            ),
            "phone": "0812345678",
            "email": (
                f"sales_customer_"
                f"{unique_value.lower()}@example.com"
            ),
            "address": "Bangkok, Thailand",
        },
    )

    assert response.status_code in {200, 201}

    return response.json()["data"]


def _create_product(
    client: TestClient,
    admin_headers: dict[str, str],
) -> dict:
    unique_value = uuid4().hex[:10].upper()

    response = client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={
            "sku": f"SALE-{unique_value}",
            "barcode": f"884{unique_value}",
            "product_name": (
                f"Sales Test Product {unique_value}"
            ),
            "price": 100.00,
            "stock_qty": 0,
            "category_id": None,
            "track_batch": True,
            "track_expiry": True,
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
    mfg_date = date.today()

    response = client.post(
        "/api/v1/batches",
        headers=admin_headers,
        json={
            "product_id": product_id,
            "lot_no": (
                f"SO-LOT-"
                f"{uuid4().hex[:12].upper()}"
            ),
            "mfg_date": (
                mfg_date.isoformat()
            ),
            "expiry_date": (
                mfg_date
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
    *,
    quantity: int,
    unit_price: float,
) -> dict:
    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": customer_id,
            "items": [
                {
                    "product_id": product_id,
                    "quantity": quantity,
                    "unit_price": unit_price,
                }
            ],
        },
    )

    assert response.status_code == 200

    body = response.json()

    assert body["success"] is True
    assert body["message"] == (
        "Sales Order Created"
    )

    return body["data"]


def _ship_sales_order(
    client: TestClient,
    admin_headers: dict[str, str],
    sales_order_id: int,
) -> dict:
    response = client.post(
        (
            "/api/v1/sales-orders/"
            f"{sales_order_id}/ship"
        ),
        headers=admin_headers,
    )

    assert response.status_code == 200

    body = response.json()

    assert body["success"] is True
    assert body["message"] == (
        "Sales Order Shipped"
    )

    return body["data"]


def _get_product(
    client: TestClient,
    admin_headers: dict[str, str],
    product_id: int,
) -> dict:
    response = client.get(
        f"/api/v1/products/{product_id}",
        headers=admin_headers,
    )

    assert response.status_code == 200

    return response.json()["data"]


def _get_batches(
    client: TestClient,
) -> list[dict]:
    response = client.get(
        "/api/v1/batches"
    )

    assert response.status_code == 200

    return response.json()["data"]["items"]


def _get_batch(
    client: TestClient,
    batch_id: int,
) -> dict:
    batches = _get_batches(
        client
    )

    batch = next(
        (
            item
            for item in batches
            if item["id"] == batch_id
        ),
        None,
    )

    assert batch is not None

    return batch


def test_create_sales_order_success(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=20,
        expiry_days=90,
    )

    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": customer["id"],
            "items": [
                {
                    "product_id": product["id"],
                    "quantity": 5,
                    "unit_price": 125.50,
                }
            ],
        },
    )

    assert response.status_code == 200

    body = response.json()

    assert body["success"] is True
    assert body["message"] == (
        "Sales Order Created"
    )

    data = body["data"]

    assert data["sales_order_id"] > 0
    assert data["so_number"].startswith(
        "SO-"
    )
    assert data["status"] == "DRAFT"
    assert data["total_amount"] == 627.50

    # Creating a draft has no inventory effect.
    # Physical stock must not decrease yet.
    product_after = _get_product(
        client,
        admin_headers,
        product["id"],
    )

    assert _decimal(
        product_after["stock_qty"]
    ) == Decimal("20.000")


def test_sales_order_uses_fefo(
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

    later_batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=365,
    )

    earlier_batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=8,
        expiry_days=30,
    )

    sales_order = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=12,
        unit_price=100,
    )
    _confirm_sales_order(warehouse_client, admin_headers, sales_order['sales_order_id'])

    detail_response = warehouse_client.get(
        (
            "/api/v1/sales-orders/"
            f"{sales_order['sales_order_id']}"
        )
    )

    assert (
        detail_response.status_code
        == 200
    )

    detail = (
        detail_response.json()["data"]
    )

    allocations = (
        detail["items"][0][
            "batch_allocations"
        ]
    )

    assert len(allocations) == 2

    assert (
        allocations[0]["batch_id"]
        == earlier_batch["id"]
    )
    # The lots a person can read, next to the row ids.
    assert [a["lot_no"] for a in detail["items"][0]["fulfillment_allocations"]] == [
        earlier_batch["lot_no"], later_batch["lot_no"],
    ]

    assert _decimal(
        allocations[0]["quantity"]
    ) == Decimal("8.000")

    assert (
        allocations[1]["batch_id"]
        == later_batch["id"]
    )

    assert _decimal(
        allocations[1]["quantity"]
    ) == Decimal("4.000")

    # Allocation reserves stock only.
    # Batch physical quantities remain unchanged.
    earlier_after = _get_batch(
        warehouse_client,
        earlier_batch["id"],
    )

    later_after = _get_batch(
        warehouse_client,
        later_batch["id"],
    )

    assert _decimal(
        earlier_after["quantity"]
    ) == Decimal("8.000")

    assert _decimal(
        later_after["quantity"]
    ) == Decimal("10.000")


def test_create_sales_order_customer_not_found(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": 999999999,
            "items": [
                {
                    "product_id": product["id"],
                    "quantity": 1,
                    "unit_price": 100,
                }
            ],
        },
    )

    assert response.status_code == 404

    assert response.json()["message"] == (
        "Customer not found"
    )


def test_create_sales_order_insufficient_stock(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=3,
        expiry_days=90,
    )

    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": customer["id"],
            "items": [
                {
                    "product_id": product["id"],
                    "quantity": 10,
                    "unit_price": 100,
                }
            ],
        },
    )

    assert response.status_code == 200
    order_id = response.json()["data"]["sales_order_id"]
    response = client.post(f"/api/v1/sales-orders/{order_id}/confirm", headers=admin_headers)
    assert response.status_code == 409

    body = response.json()

    assert body["success"] is False

    assert body["message"] == (
        f"Not enough stock: {product['sku']} {product['product_name']} (needs 10, has 3)"
    )


def test_duplicate_product_validation(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    response = client.post(
        "/api/v1/sales-orders/",
        headers=admin_headers,
        json={
            "customer_id": customer["id"],
            "items": [
                {
                    "product_id": product["id"],
                    "quantity": 1,
                    "unit_price": 100,
                },
                {
                    "product_id": product["id"],
                    "quantity": 1,
                    "unit_price": 100,
                },
            ],
        },
    )

    assert response.status_code == 422


def test_get_sales_orders_and_detail(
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

    created = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=2,
        unit_price=199,
    )
    _confirm_sales_order(warehouse_client, admin_headers, created['sales_order_id'])

    list_response = warehouse_client.get(
        "/api/v1/sales-orders/"
    )

    assert list_response.status_code == 200

    list_body = list_response.json()

    assert list_body["success"] is True
    assert "items" in list_body["data"]

    sales_order_ids = [
        item["id"]
        for item in (
            list_body["data"]["items"]
        )
    ]

    assert created["sales_order_id"] in (
        sales_order_ids
    )

    detail_response = warehouse_client.get(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
        )
    )

    assert (
        detail_response.status_code
        == 200
    )

    detail = (
        detail_response.json()["data"]
    )

    assert detail["id"] == (
        created["sales_order_id"]
    )

    assert detail["total_amount"] == 398
    assert len(detail["items"]) == 1


def test_cancel_sales_order_restores_stock(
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

    batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    created = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=4,
        unit_price=100,
    )
    _confirm_sales_order(warehouse_client, admin_headers, created['sales_order_id'])

    cancel_response = warehouse_client.put(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
            "/cancel"
        ),
        headers=admin_headers,
    )

    assert (
        cancel_response.status_code
        == 200
    )

    data = (
        cancel_response.json()["data"]
    )

    assert data["status"] == "CANCELLED"

    product_after = _get_product(
        warehouse_client,
        admin_headers,
        product["id"],
    )

    batch_after = _get_batch(
        warehouse_client,
        batch["id"],
    )

    # Cancelling a CONFIRMED order releases
    # reservation only. Physical stock was
    # never deducted.
    assert _decimal(
        product_after["stock_qty"]
    ) == Decimal("10.000")

    assert _decimal(
        batch_after["quantity"]
    ) == Decimal("10.000")


def test_cancel_sales_order_twice(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    created = _create_sales_order(
        client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=2,
        unit_price=100,
    )
    _confirm_sales_order(client, admin_headers, created['sales_order_id'])

    url = (
        "/api/v1/sales-orders/"
        f"{created['sales_order_id']}"
        "/cancel"
    )

    first_response = client.put(
        url,
        headers=admin_headers,
    )

    assert (
        first_response.status_code
        == 200
    )

    second_response = client.put(
        url,
        headers=admin_headers,
    )

    assert (
        second_response.status_code
        == 409
    )

    assert (
        second_response.json()["message"]
        == "Sales Order already cancelled"
    )


def test_partial_sales_return(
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

    batch = _create_batch(
        warehouse_client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    created = _create_sales_order(
        warehouse_client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=6,
        unit_price=100,
    )
    _confirm_sales_order(warehouse_client, admin_headers, created['sales_order_id'])

    # Return is allowed only after shipment.
    _ready_sales_order(
        warehouse_client,
        admin_headers,
        created["sales_order_id"],
    )
    _ship_sales_order(
        warehouse_client,
        admin_headers,
        created["sales_order_id"],
    )

    response = warehouse_client.post(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
            "/return"
        ),
        headers={**admin_headers, "Idempotency-Key": uuid4().hex},
        json={
            "items": [
                {
                    "product_id": (
                        product["id"]
                    ),
                    "quantity": 2,
                    "reason": (
                        "Damaged package"
                    ),
                }
            ]
        },
    )

    assert response.status_code == 200

    body = response.json()

    assert body["success"] is True

    assert body["message"] == (
        "Sales return completed"
    )

    returned = (
        body["data"]["returned_items"][0]
    )

    assert _decimal(
        returned["returned_quantity"]
    ) == Decimal("2.000")

    assert _decimal(
        returned["total_returned"]
    ) == Decimal("2.000")

    assert _decimal(
        returned["remaining_returnable"]
    ) == Decimal("4.000")

    product_after = _get_product(
        warehouse_client,
        admin_headers,
        product["id"],
    )

    batch_after = _get_batch(
        warehouse_client,
        batch["id"],
    )

    # 10 initial
    # -6 shipment
    # +2 return
    # =6
    assert _decimal(
        product_after["stock_qty"]
    ) == Decimal("6.000")

    assert _decimal(
        batch_after["quantity"]
    ) == Decimal("6.000")


def test_return_quantity_exceeds_remaining(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=5,
        expiry_days=90,
    )

    created = _create_sales_order(
        client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=3,
        unit_price=100,
    )
    _confirm_sales_order(client, admin_headers, created['sales_order_id'])

    # Order must be completed before return.
    _ready_sales_order(
        client,
        admin_headers,
        created["sales_order_id"],
    )
    _ship_sales_order(
        client,
        admin_headers,
        created["sales_order_id"],
    )

    response = client.post(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
            "/return"
        ),
        headers={**admin_headers, "Idempotency-Key": uuid4().hex},
        json={
            "items": [
                {
                    "product_id": (
                        product["id"]
                    ),
                    "quantity": 4,
                    "reason": (
                        "Invalid return"
                    ),
                }
            ]
        },
    )

    assert response.status_code == 409

    assert (
        response.json()["message"]
        .startswith(
            "Return quantity exceeds"
        )
    )


def test_cancel_after_return_fails(
    client: TestClient,
    admin_headers: dict[str, str],
) -> None:
    customer = _create_customer(
        client,
        admin_headers,
    )

    product = _create_product(
        client,
        admin_headers,
    )

    _create_batch(
        client,
        admin_headers,
        product["id"],
        quantity=10,
        expiry_days=90,
    )

    created = _create_sales_order(
        client,
        admin_headers,
        customer["id"],
        product["id"],
        quantity=4,
        unit_price=100,
    )
    _confirm_sales_order(client, admin_headers, created['sales_order_id'])

    # Complete the order before returning.
    _ready_sales_order(
        client,
        admin_headers,
        created["sales_order_id"],
    )
    _ship_sales_order(
        client,
        admin_headers,
        created["sales_order_id"],
    )

    return_response = client.post(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
            "/return"
        ),
        headers={**admin_headers, "Idempotency-Key": uuid4().hex},
        json={
            "items": [
                {
                    "product_id": (
                        product["id"]
                    ),
                    "quantity": 1,
                    "reason": (
                        "Test return"
                    ),
                }
            ]
        },
    )

    assert (
        return_response.status_code
        == 200
    )

    cancel_response = client.put(
        (
            "/api/v1/sales-orders/"
            f"{created['sales_order_id']}"
            "/cancel"
        ),
        headers=admin_headers,
    )

    assert (
        cancel_response.status_code
        == 409
    )

    assert (
        cancel_response.json()["message"]
        ==
        "Completed Sales Order cannot "
        "be cancelled. "
        "Use sales return instead."
    )


def test_create_sales_order_without_token(
    client: TestClient,
) -> None:
    response = client.post(
        "/api/v1/sales-orders/",
        json={
            "customer_id": 1,
            "items": [
                {
                    "product_id": 1,
                    "quantity": 1,
                    "unit_price": 100,
                }
            ],
        },
    )

    assert response.status_code == 401


def test_old_sales_order_invoice_endpoint_is_gone(
    warehouse_client: TestClient,
) -> None:
    # F3a: the on-the-fly SO "invoice" PDF was replaced by real invoices (/api/v1/invoices).
    response = warehouse_client.get("/api/v1/sales-orders/1/invoice")
    assert response.status_code in (404, 405)


def _confirm_sales_order(client, headers, order_id):
    response = client.post(f"/api/v1/sales-orders/{order_id}/confirm", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _fulfillment_payload(client, headers, order_id):
    response = client.get(f"/api/v1/sales-orders/{order_id}", headers=headers)
    assert response.status_code == 200
    return {"allocations": [{"allocation_id": a["id"], "quantity": a["quantity"]}
                            for i in response.json()["data"]["items"] for a in i["fulfillment_allocations"]]}


def _scan_fulfillment_to_full(client, headers, order_id, *, packing=False):
    """Drive every allocation counter to its required quantity via real scans.

    Completion is now scan-authoritative (Phase 12C Amendment 4): complete-picking
    / complete-packing only transition state, they never fill quantities. Test
    helpers must therefore scan each allocation to full before completing.
    """
    endpoint = "scan-pack" if packing else "scan-pick"
    counter = "packed_quantity" if packing else "picked_quantity"
    detail = client.get(f"/api/v1/sales-orders/{order_id}", headers=headers).json()["data"]
    for item in detail["items"]:
        product = client.get(f"/api/v1/products/{item['product_id']}", headers=headers).json()["data"]
        for allocation in item["fulfillment_allocations"]:
            remaining = _decimal(allocation["quantity"]) - _decimal(allocation[counter] or 0)
            if remaining <= 0:
                continue
            response = client.post(
                f"/api/v1/sales-orders/{order_id}/{endpoint}",
                headers=headers,
                json={"barcode": product["barcode"], "allocation_id": allocation["id"],
                      "quantity": format(remaining, "f")},
            )
            assert response.status_code == 200, response.text


def _ready_sales_order(client, headers, order_id):
    response = client.post(f"/api/v1/sales-orders/{order_id}/start-picking", headers=headers)
    assert response.status_code == 200, response.text
    _scan_fulfillment_to_full(client, headers, order_id, packing=False)
    payload = _fulfillment_payload(client, headers, order_id)
    response = client.post(f"/api/v1/sales-orders/{order_id}/complete-picking", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    _scan_fulfillment_to_full(client, headers, order_id, packing=True)
    response = client.post(f"/api/v1/sales-orders/{order_id}/complete-packing", headers=headers, json=payload)
    assert response.status_code == 200, response.text


def test_packing_slip_and_label_carry_our_company_as_sender(
    client: TestClient, admin_headers: dict[str, str], warehouse_headers: dict[str, str],
) -> None:
    # UI pack 3c: warehouse papers show who sends the parcel (today's company profile).
    saved = client.put("/api/v1/company-profile", headers=admin_headers, json={
        "legal_name_th": "บริษัท ผู้ส่งทดสอบ จำกัด",
        "address_th_parts": {"house_no": "9", "road": "ห้วยแก้ว", "subdistrict": "สุเทพ",
                             "district": "เมืองเชียงใหม่", "province": "เชียงใหม่", "postal_code": "50200"},
        "phone": "053-000-000",
    })
    assert saved.status_code == 200, saved.text
    customer = _create_customer(client, admin_headers)
    product = _create_product(client, admin_headers)
    _create_batch(client, admin_headers, product["id"], quantity=5, expiry_days=90)
    order = _create_sales_order(client, admin_headers, customer["id"], product["id"], quantity=1, unit_price=10)

    sender = {"name": "บริษัท ผู้ส่งทดสอบ จำกัด",
              "address": "9 ถนนห้วยแก้ว ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200",
              "phone": "053-000-000"}
    slip = client.get(f"/api/v1/sales-orders/{order['sales_order_id']}/packing-slip-data", headers=warehouse_headers)
    assert slip.status_code == 200, slip.text
    assert slip.json()["data"]["sender"] == sender
    label = client.get(f"/api/v1/sales-orders/{order['sales_order_id']}/shipping-label-data", headers=warehouse_headers)
    assert label.status_code == 200, label.text
    assert label.json()["data"]["ship_from"] == sender
    assert label.json()["data"]["ship_to"]["name"] == customer["customer_name"]
