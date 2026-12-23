"""C1: individual (retail) customers, sales channels, and a ship-to per order."""
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.thai_address import AddressParts, compose_address
from app.models import AuditLog, SalesOrder
from tests import test_sales_order as sales
from tests.test_quotations import _act as quotation_act, _issued, customer, products  # noqa: F401
from tests.test_sales_order_fulfillment import advance
from tests.test_stock import _create_product

CUSTOMERS = "/api/v1/customers"
ORDERS = "/api/v1/sales-orders"

PERSON_ADDRESS = {"house_no": "99/1", "moo": "4", "subdistrict": "สุเทพ", "district": "เมืองเชียงใหม่",
                  "province": "เชียงใหม่", "postal_code": "50200"}


def _person(client, headers, **extra):
    body = {"customer_name": f"สมหญิง {uuid4().hex[:6]}", "customer_type": "INDIVIDUAL", "phone": "0812223333",
            "email": f"p{uuid4().hex[:6]}@example.com", "line_id": "  somying.shop ", "facebook": "Somying Jaidee",
            "address_parts": PERSON_ADDRESS, **extra}
    response = client.post(CUSTOMERS, headers=headers, json=body)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _order(client, headers, customer_id, product_id, **extra):
    body = {"customer_id": customer_id, "items": [{"product_id": product_id, "quantity": "1", "unit_price": "100"}],
            **extra}
    response = client.post(f"{ORDERS}/", headers=headers, json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]["sales_order_id"]


def _detail(client, headers, order_id):
    response = client.get(f"{ORDERS}/{order_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


# ---------------------------------------------------------------- customers


def test_a_person_is_saved_with_contact_handles(client, admin_headers):
    person = _person(client, admin_headers)
    assert person["customer_type"] == "INDIVIDUAL"
    assert (person["line_id"], person["facebook"]) == ("somying.shop", "Somying Jaidee")
    assert person["address"] == compose_address(AddressParts(**PERSON_ADDRESS))
    assert person["address"].startswith("99/1 ") and person["address"].endswith(" 50200")
    assert person["personal_data_hidden"] is False


def test_customers_stay_companies_unless_told_otherwise(client, admin_headers):
    created = sales._create_customer(client, admin_headers)
    assert created["customer_type"] == "JURISTIC"
    assert created["line_id"] is None and created["facebook"] is None


def test_a_person_has_no_branch_code(client, admin_headers):
    refused = client.post(CUSTOMERS, headers=admin_headers, json={
        "customer_name": f"x {uuid4().hex[:6]}", "customer_type": "INDIVIDUAL", "branch_code": "00000"})
    assert refused.status_code == 422
    assert "A branch code is for companies only" in refused.text

    company = client.post(CUSTOMERS, headers=admin_headers, json={
        "customer_name": f"บริษัท {uuid4().hex[:6]} จำกัด", "tax_id": "0105536092641", "branch_code": "00001"}).json()["data"]
    assert company["branch_code"] == "00001"
    # becoming a person drops the branch code (the form hides it)
    switched = client.put(f"{CUSTOMERS}/{company['id']}", headers=admin_headers, json={"customer_type": "INDIVIDUAL"})
    assert switched.status_code == 200, switched.text
    assert switched.json()["data"]["branch_code"] is None
    # and a person cannot be given one
    again = client.put(f"{CUSTOMERS}/{company['id']}", headers=admin_headers, json={"branch_code": "00002"})
    assert again.status_code == 422
    assert again.json()["message"] == "A branch code is for companies only"
    # an explicit null type keeps the current one
    kept = client.put(f"{CUSTOMERS}/{company['id']}", headers=admin_headers, json={"customer_type": None})
    assert kept.status_code == 200 and kept.json()["data"]["customer_type"] == "INDIVIDUAL"


@pytest.mark.parametrize("body", [
    {"customer_type": "PERSON"},
    {"line_id": "x" * 101},
    {"facebook": "x" * 151},
])
def test_bad_customer_values_are_refused(client, admin_headers, body):
    response = client.post(CUSTOMERS, headers=admin_headers, json={"customer_name": f"x {uuid4().hex[:6]}", **body})
    assert response.status_code == 422


def test_warehouse_staff_do_not_see_a_persons_contact_details(client, admin_headers, warehouse_headers):
    person = _person(client, admin_headers, tax_id="1101700203450")
    company = sales._create_customer(client, admin_headers)

    seen = client.get(f"{CUSTOMERS}/{person['id']}", headers=warehouse_headers).json()["data"]
    assert seen["customer_name"] == person["customer_name"] and seen["customer_type"] == "INDIVIDUAL"
    assert seen["personal_data_hidden"] is True
    for field in ("phone", "email", "address", "billing_address", "address_parts", "billing_address_parts",
                  "tax_id", "line_id", "facebook"):
        assert seen[field] is None, field

    listed = client.get(CUSTOMERS, headers=warehouse_headers, params={"search": person["customer_name"]})
    (row,) = listed.json()["data"]["items"]
    assert row["personal_data_hidden"] is True and row["phone"] is None

    # a company's contact details stay visible; an admin sees everything
    assert client.get(f"{CUSTOMERS}/{company['id']}", headers=warehouse_headers).json()["data"]["phone"] == "0812345678"
    full = client.get(f"{CUSTOMERS}/{person['id']}", headers=admin_headers).json()["data"]
    assert full["personal_data_hidden"] is False and full["tax_id"] == "1101700203450"


# ---------------------------------------------------------------- orders


@pytest.fixture
def product(client, admin_headers):
    return _create_product(client, admin_headers, initial_stock="10.000")


def test_an_order_copies_the_customer_as_its_ship_to(client, admin_headers, product):
    person = _person(client, admin_headers)
    order_id = _order(client, admin_headers, person["id"], product["id"])
    order = _detail(client, admin_headers, order_id)
    assert order["sales_channel"] == "DIRECT"
    assert order["ship_to"] == {"name": person["customer_name"], "phone": "0812223333", "address": person["address"],
                                "address_parts": person["address_parts"], "note": None, "source": "order",
                                "matches_customer": True}
    # moving the customer later does not move an order already taken
    client.put(f"{CUSTOMERS}/{person['id']}", headers=admin_headers,
               json={"address_parts": {**PERSON_ADDRESS, "house_no": "1"}})
    assert _detail(client, admin_headers, order_id)["ship_to"]["address"] == person["address"]


def test_a_line_order_ships_where_the_customer_asked(client, admin_headers, warehouse_headers, product):
    person = _person(client, admin_headers)
    ship_to = {"name": "  คุณแม่ สมหญิง ", "phone": "0899999999", "note": "ฝากป้อม รปภ.",
               "address_parts": {"house_no": "12", "road": "นิมมานเหมินท์", "subdistrict": "สุเทพ",
                                 "district": "เมืองเชียงใหม่", "province": "เชียงใหม่", "postal_code": "50200"}}
    order_id = _order(client, admin_headers, person["id"], product["id"], sales_channel="LINE", ship_to=ship_to)
    order = _detail(client, admin_headers, order_id)
    assert order["sales_channel"] == "LINE"
    assert order["ship_to"]["name"] == "คุณแม่ สมหญิง"
    assert order["ship_to"]["address"] == compose_address(AddressParts(**ship_to["address_parts"]))
    assert order["ship_to"]["address_parts"]["road"] == "นิมมานเหมินท์"

    # warehouse staff print the slip and the label with the order's ship-to
    slip = client.get(f"{ORDERS}/{order_id}/packing-slip-data", headers=warehouse_headers).json()["data"]["customer"]
    label = client.get(f"{ORDERS}/{order_id}/shipping-label-data", headers=warehouse_headers).json()["data"]["ship_to"]
    for printed in (slip, label):
        assert printed["name"] == "คุณแม่ สมหญิง" and printed["phone"] == "0899999999"
        assert printed["address"] == order["ship_to"]["address"] and printed["note"] == "ฝากป้อม รปภ."


@pytest.mark.parametrize("extra", [
    {"sales_channel": "TIKTOK"},
    {"ship_to": {"name": " "}},
    {"ship_to": {"name": "x", "email": "x@example.com"}},
    {"ship_to": {"name": "x", "address_parts": {"line": "x" * 300, "building": "y" * 150, "road": "z" * 100}}},
])
def test_bad_order_channels_and_ship_tos_are_refused(client, admin_headers, product, extra):
    person = _person(client, admin_headers)
    response = client.post(f"{ORDERS}/", headers=admin_headers, json={
        "customer_id": person["id"], "items": [{"product_id": product["id"], "quantity": "1", "unit_price": "1"}], **extra})
    assert response.status_code == 422, response.text


def test_orders_made_before_c1_ship_to_the_customers_current_details(client, admin_headers, db_session, product):
    company = sales._create_customer(client, admin_headers)
    order_id = _order(client, admin_headers, company["id"], product["id"])
    db_session.get(SalesOrder, order_id).ship_to = None
    db_session.commit()
    ship_to = _detail(client, admin_headers, order_id)["ship_to"]
    assert ship_to["source"] == "customer" and ship_to["name"] == company["customer_name"]
    assert ship_to["address"] == "Bangkok, Thailand"


def test_the_ship_to_can_change_until_the_order_ships(client, admin_headers, warehouse_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock="3.000")
    person = _person(client, admin_headers)
    order_id = _order(client, admin_headers, person["id"], product["id"], sales_channel="FACEBOOK")
    new = {"name": "สมหญิง (ที่ทำงาน)", "phone": "021234567",
           "address_parts": {"building": "อาคาร เอ", "floor": "5", "road": "สีลม", "subdistrict": "สีลม",
                             "district": "บางรัก", "province": "กรุงเทพมหานคร", "postal_code": "10500"}}

    assert client.put(f"{ORDERS}/{order_id}/ship-to", headers=warehouse_headers, json=new).status_code == 403
    changed = client.put(f"{ORDERS}/{order_id}/ship-to", headers=admin_headers, json=new)
    assert changed.status_code == 200, changed.text
    assert changed.json()["data"]["ship_to"]["address"] == (
        "อาคาร เอ ชั้น 5 ถนนสีลม แขวงสีลม เขตบางรัก กรุงเทพมหานคร 10500")
    audit = db_session.execute(select(AuditLog).where(AuditLog.table_name == "sales_orders",
                                                      AuditLog.record_id == order_id,
                                                      AuditLog.action == "UPDATE_SHIP_TO")).scalar_one()
    assert "สีลม" not in audit.description  # the audit says that it changed, not the address

    advance(client, admin_headers, order_id, "SHIPPED")
    late = client.put(f"{ORDERS}/{order_id}/ship-to", headers=admin_headers, json=new)
    assert late.status_code == 409
    assert client.put(f"{ORDERS}/999999999/ship-to", headers=admin_headers, json=new).status_code == 404


def test_orders_list_by_channel(client, admin_headers, product):
    person = _person(client, admin_headers)
    line_id = _order(client, admin_headers, person["id"], product["id"], sales_channel="LINE")
    store_id = _order(client, admin_headers, person["id"], product["id"], sales_channel="STORE")
    rows = client.get(f"{ORDERS}/", headers=admin_headers,
                      params={"search": person["customer_name"], "channel": "line"}).json()["data"]["items"]
    assert [(r["id"], r["sales_channel"]) for r in rows] == [(line_id, "LINE")]
    both = client.get(f"{ORDERS}/", headers=admin_headers,
                      params={"search": person["customer_name"], "channel": "LINE,STORE"}).json()["data"]["items"]
    assert {r["id"] for r in both} == {line_id, store_id}


def test_a_converted_quotation_ships_to_the_customer(client, admin_headers, customer, products):  # noqa: F811
    issued = _issued(client, admin_headers, customer, products)
    quotation_act(client, admin_headers, issued["id"], "accept")
    order_id = quotation_act(client, admin_headers, issued["id"], "convert").json()["data"]["sales_order_id"]
    order = _detail(client, admin_headers, order_id)
    assert order["sales_channel"] == "DIRECT"
    assert order["ship_to"]["source"] == "order" and order["ship_to"]["name"] == customer.customer_name
    assert order["ship_to"]["address"] == "1 ถนนสุขุมวิท กรุงเทพฯ"
