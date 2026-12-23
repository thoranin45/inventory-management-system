"""Add, change and switch off warehouses and locations."""
from uuid import uuid4

import pytest

from app.models import AuditLog
from tests.test_stock import _create_product

URL = "/api/v1/warehouses"


def _code() -> str:
    return f"W{uuid4().hex[:8]}".upper()


def _new(client, headers, **extra) -> dict:
    response = client.post(URL, headers=headers, json={
        "warehouse_code": _code(), "warehouse_name": "คลังสอง", **extra})
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _put(client, headers, warehouse: dict, **changes):
    body = {k: warehouse[k] for k in ("warehouse_code", "warehouse_name", "address", "is_active")}
    return client.put(f"{URL}/{warehouse['id']}", headers=headers, json={**body, **changes})


def _put_location(client, headers, warehouse: dict, location: dict, **changes):
    body = {k: location[k] for k in ("location_code", "location_name", "is_active")}
    return client.put(f"{URL}/{warehouse['id']}/locations/{location['id']}", headers=headers, json={**body, **changes})


def _main(client, headers) -> dict:
    return next(w for w in client.get(URL, headers=headers).json()["data"] if w["warehouse_code"] == "MAIN")


def _refused(response, text: str):
    assert response.status_code == 409, response.text
    assert text in response.json()["message"]


def test_a_new_warehouse_is_ready_to_receive_stock(client, admin_headers, warehouse_headers, db_session):
    code = _code()
    created = _new(client, admin_headers, warehouse_code=f" {code.lower()} ", warehouse_name="  คลัง   สอง ", address=" ")
    assert (created["warehouse_code"], created["warehouse_name"], created["address"]) == (code, "คลัง สอง", None)
    assert [(loc["location_code"], loc["product_count"]) for loc in created["locations"]] == [("DEFAULT", 0)]

    added = client.post(f"{URL}/{created['id']}/locations", headers=admin_headers,
                        json={"location_code": "a-01", "location_name": "ชั้น 1"})
    assert added.status_code == 201, added.text
    location = next(loc for loc in added.json()["data"]["locations"] if loc["location_code"] == "A-01")

    product = _create_product(client, admin_headers)
    stock_in = client.post("/api/v1/stock/in", headers=warehouse_headers, json={
        "product_id": product["id"], "quantity": "2.5",
        "warehouse_id": created["id"], "location_id": location["id"]})
    assert stock_in.status_code == 200, stock_in.text
    listed = next(w for w in client.get(URL, headers=warehouse_headers).json()["data"] if w["id"] == created["id"])
    assert {loc["location_code"]: loc["product_count"] for loc in listed["locations"]} == {"A-01": 1, "DEFAULT": 0}
    assert db_session.query(AuditLog).filter_by(action="CREATE_WAREHOUSE", record_id=created["id"]).count() == 1
    assert db_session.query(AuditLog).filter_by(action="CREATE_LOCATION", record_id=location["id"]).count() == 1


def test_codes_are_unique_and_checked(client, admin_headers):
    warehouse = _new(client, admin_headers)
    other = _new(client, admin_headers)
    _refused(client.post(URL, headers=admin_headers, json={
        "warehouse_code": warehouse["warehouse_code"].lower(), "warehouse_name": "ซ้ำ"}), "already used")
    _refused(_put(client, admin_headers, other, warehouse_code=warehouse["warehouse_code"]), "already used")
    _refused(client.post(f"{URL}/{warehouse['id']}/locations", headers=admin_headers,
                         json={"location_code": "default"}), "already used")
    # the same location code in another warehouse is fine
    for w in (warehouse, other):
        assert client.post(f"{URL}/{w['id']}/locations", headers=admin_headers,
                           json={"location_code": "B-1"}).status_code == 201
    for bad in ("", "  ", "A 1", "__TRANSIT__", "X" * 51):
        assert client.post(URL, headers=admin_headers, json={
            "warehouse_code": bad, "warehouse_name": "x"}).status_code == 422, bad


def test_changes_are_written_to_the_history_once(client, admin_headers, db_session):
    warehouse = _new(client, admin_headers)
    renamed = _put(client, admin_headers, warehouse, warehouse_name="คลังบางนา", address="ถ.บางนา")
    assert renamed.status_code == 200, renamed.text
    assert _put(client, admin_headers, renamed.json()["data"]).status_code == 200  # nothing differs
    row = db_session.query(AuditLog).filter_by(action="UPDATE_WAREHOUSE", record_id=warehouse["id"]).one()
    assert "warehouse_name: คลังสอง -> คลังบางนา" in row.description and "is_active" not in row.description


def test_storage_with_stock_stays_on(client, admin_headers):
    warehouse = _new(client, admin_headers)
    location = warehouse["locations"][0]
    product = _create_product(client, admin_headers)
    assert client.post("/api/v1/stock/in", headers=admin_headers, json={
        "product_id": product["id"], "quantity": "1",
        "warehouse_id": warehouse["id"], "location_id": location["id"]}).status_code == 200

    _refused(_put(client, admin_headers, warehouse, is_active=False), "still stock")
    _refused(_put_location(client, admin_headers, warehouse, location, is_active=False), "still stock")


def test_an_open_transfer_keeps_its_places_on(client, admin_headers):
    warehouse = _new(client, admin_headers)
    main = _main(client, admin_headers)
    product = _create_product(client, admin_headers, initial_stock=5)
    created = client.post("/api/v1/inventory-transfers", headers=admin_headers, json={
        "source_warehouse_id": main["id"], "destination_warehouse_id": warehouse["id"],
        "items": [{"product_id": product["id"], "quantity": "2",
                   "from_location_id": next(loc["id"] for loc in main["locations"] if loc["is_default"]),
                   "to_location_id": warehouse["locations"][0]["id"]}]})
    assert created.status_code in (200, 201), created.text
    _refused(_put(client, admin_headers, warehouse, is_active=False), "open transfer")


def test_an_empty_warehouse_can_be_switched_off_and_on(client, admin_headers):
    warehouse = _new(client, admin_headers)
    location = warehouse["locations"][0]
    off = _put(client, admin_headers, warehouse, is_active=False)
    assert off.status_code == 200, off.text
    assert warehouse["id"] not in [w["id"] for w in client.get(URL, headers=admin_headers).json()["data"]]
    product = _create_product(client, admin_headers)
    body = {"product_id": product["id"], "quantity": "1", "warehouse_id": warehouse["id"], "location_id": location["id"]}
    assert client.post("/api/v1/stock/in", headers=admin_headers, json=body).status_code == 404
    assert _put(client, admin_headers, warehouse, is_active=True).status_code == 200
    assert client.post("/api/v1/stock/in", headers=admin_headers, json=body).status_code == 200


def test_main_default_keeps_its_code_and_stays_on(client, admin_headers):
    main = _main(client, admin_headers)
    default = next(loc for loc in main["locations"] if loc["is_default"])
    assert main["is_default"] is True
    _refused(_put(client, admin_headers, main, warehouse_code="MAIN2"), "stays on")
    _refused(_put(client, admin_headers, main, is_active=False), "stays on")
    _refused(_put_location(client, admin_headers, main, default, location_code="D"), "stays on")
    _refused(_put_location(client, admin_headers, main, default, is_active=False), "stays on")
    assert _put(client, admin_headers, main, warehouse_name=main["warehouse_name"]).status_code == 200


@pytest.mark.parametrize("transit", [True, False])
def test_storage_that_is_not_there_or_belongs_to_the_system(client, admin_headers, db_session, transit):
    from app.models import Warehouse
    row = db_session.query(Warehouse).filter_by(warehouse_code="__TRANSIT__").first() if transit else None
    warehouse_id = row.id if row else 999_999
    response = client.put(f"{URL}/{warehouse_id}", headers=admin_headers, json={
        "warehouse_code": "X1", "warehouse_name": "x"})
    assert response.status_code == 404


def test_a_location_belongs_to_its_warehouse(client, admin_headers):
    first, second = _new(client, admin_headers), _new(client, admin_headers)
    assert _put_location(client, admin_headers, first, second["locations"][0]).status_code == 404


def test_only_an_admin_changes_them(client, warehouse_headers, admin_headers):
    warehouse = _new(client, admin_headers)
    location = warehouse["locations"][0]
    assert client.post(URL, headers=warehouse_headers, json={"warehouse_code": "X", "warehouse_name": "x"}).status_code == 403
    assert _put(client, warehouse_headers, warehouse).status_code == 403
    assert client.post(f"{URL}/{warehouse['id']}/locations", headers=warehouse_headers,
                       json={"location_code": "X"}).status_code == 403
    assert _put_location(client, warehouse_headers, warehouse, location).status_code == 403
