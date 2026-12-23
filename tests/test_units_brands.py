"""Units and brands: the two lists, and the products and files that use them."""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import AuditLog, Brand, Product, ProductUnitConversion, Unit
from tests.test_data_import import _commit, _preview, _xlsx

API = "/api/v1"
KINDS = [("units", "base_unit_id", "unit_name", "Unit"), ("brands", "brand_id", "brand_name", "Brand")]


def _name(word="ชื่อ"):
    return f"{word} {uuid4().hex[:8]}"


def _add(client, headers, path, name):
    response = client.post(f"{API}/{path}", json={"name": name}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _product(client, headers, **fields):
    response = client.post(f"{API}/products", headers=headers, json={
        "sku": f"UB-{uuid4().hex[:10]}", "product_name": "น้ำดื่ม", "price": "10.00", **fields})
    assert response.status_code == 201, response.text
    return response.json()["data"]


@pytest.mark.parametrize("path, field, name_field, label", KINDS)
def test_add_rename_and_delete(client, admin_headers, db_session, path, field, name_field, label):
    tail = f"k{uuid4().hex[:7]}"  # with a letter: eight digits have no capitals, so the rename below would change nothing
    row = _add(client, admin_headers, path, f"  กล่อง   ใหญ่ {tail}")
    assert row == {"id": row["id"], "name": f"กล่อง ใหญ่ {tail}", "product_count": 0}

    again = client.post(f"{API}/{path}", json={"name": f"กล่อง ใหญ่ {tail.upper()}"}, headers=admin_headers)
    assert (again.status_code, again.json()["message"]) == (409, f"{label} already exists")
    for bad in ("", "   ", "x" * 101):
        assert client.post(f"{API}/{path}", json={"name": bad}, headers=admin_headers).status_code == 422

    other = _add(client, admin_headers, path, _name())
    url = f"{API}/{path}/{row['id']}"
    assert client.put(url, json={"name": other["name"]}, headers=admin_headers).status_code == 409
    upper = client.put(url, json={"name": row["name"].upper()}, headers=admin_headers)  # its own name in capitals
    assert upper.status_code == 200 and upper.json()["data"]["name"] == row["name"].upper()

    found = client.get(f"{API}/{path}", params={"search": tail.upper()}, headers=admin_headers).json()["data"]
    assert [item["id"] for item in found["items"]] == [row["id"]] and found["pagination"]["total_items"] == 1

    names = [_add(client, admin_headers, path, f"{word} {tail}")["name"] for word in ("b", "a", "c")]
    by_name = client.get(f"{API}/{path}", params={"search": tail}, headers=admin_headers).json()["data"]["items"]
    assert [item["name"] for item in by_name][:3] == sorted(names)  # A to Z unless asked otherwise

    assert client.delete(url, headers=admin_headers).status_code == 200
    assert client.delete(url, headers=admin_headers).status_code == 404
    assert client.put(url, json={"name": "x"}, headers=admin_headers).status_code == 404
    actions = [a for (a,) in db_session.query(AuditLog.action).filter_by(table_name=path, record_id=row["id"]).order_by(AuditLog.id)]
    assert actions == [f"{verb}_{label.upper()}" for verb in ("CREATE", "UPDATE", "DELETE")]


@pytest.mark.parametrize("path, field, name_field, label", KINDS)
def test_warehouse_reads_but_does_not_change(client, warehouse_headers, admin_headers, path, field, name_field, label):
    row = _add(client, admin_headers, path, _name())
    assert client.get(f"{API}/{path}", headers=warehouse_headers).status_code == 200
    url = f"{API}/{path}/{row['id']}"
    for response in (client.post(f"{API}/{path}", json={"name": _name()}, headers=warehouse_headers),
                     client.put(url, json={"name": _name()}, headers=warehouse_headers),
                     client.delete(url, headers=warehouse_headers)):
        assert response.status_code == 403


@pytest.mark.parametrize("path, field, name_field, label", KINDS)
def test_a_product_names_one_and_keeps_it_from_deletion(client, admin_headers, path, field, name_field, label):
    row = _add(client, admin_headers, path, _name())
    url = f"{API}/{path}/{row['id']}"
    product = _product(client, admin_headers, **{field: row["id"]})
    assert (product[field], product[name_field]) == (row["id"], row["name"])
    listed = client.get(f"{API}/products", params={"search": product["sku"]}, headers=admin_headers).json()["data"]["items"]
    assert [(p[field], p[name_field]) for p in listed] == [(row["id"], row["name"])]

    product_url = f"{API}/products/{product['id']}"
    missing = client.put(product_url, json={field: 999999999}, headers=admin_headers)
    assert (missing.status_code, missing.json()["message"]) == (404, f"{label} not found")
    untouched = client.put(product_url, json={"product_name": "ใหม่"}, headers=admin_headers).json()["data"]
    assert untouched[field] == row["id"]

    # A deactivated product still counts: it can come back.
    assert client.delete(product_url, headers=admin_headers).status_code == 200
    assert client.delete(url, headers=admin_headers).status_code == 409
    assert client.put(f"{API}/products/{product['id']}/restore", headers=admin_headers).status_code == 200
    cleared = client.put(product_url, json={field: None}, headers=admin_headers).json()["data"]
    assert (cleared[field], cleared[name_field]) == (None, None)
    assert client.delete(url, headers=admin_headers).status_code == 200


def test_a_unit_in_a_conversion_stays(client, admin_headers, db_session):
    box, piece = (_add(client, admin_headers, "units", _name()) for _ in range(2))
    product = _product(client, admin_headers, base_unit_id=piece["id"])
    db_session.add(ProductUnitConversion(product_id=product["id"], from_unit_id=box["id"], to_unit_id=piece["id"],
                                         conversion_factor=Decimal("12")))
    db_session.commit()
    for unit in (box, piece):
        assert client.delete(f"{API}/units/{unit['id']}", headers=admin_headers).status_code == 409
        listed = client.get(f"{API}/units", params={"search": unit["name"]}, headers=admin_headers).json()["data"]["items"]
        assert [row["product_count"] for row in listed] == [1]


def test_a_very_long_product_name_can_still_be_edited(client, admin_headers):
    """The audit text (old and new names, unit, brand) is cut to its column."""
    unit, brand = _add(client, admin_headers, "units", _name("ห" * 90)), _add(client, admin_headers, "brands", _name("ย" * 90))
    product = _product(client, admin_headers, product_name="ก" * 255, base_unit_id=unit["id"], brand_id=brand["id"])
    response = client.put(f"{API}/products/{product['id']}", json={"product_name": "ข" * 255}, headers=admin_headers)
    assert response.status_code == 200, response.text


def test_the_product_file_creates_missing_units_and_brands_once(client, admin_headers, db_session):
    uid = uuid4().hex[:8]
    known = _add(client, admin_headers, "units", f"ขวด {uid}")
    content = _xlsx(["sku", "product_name", "price", "unit", "brand"], [
        [f"UB-{uid}-1", "น้ำ", 10, f" ขวด {uid.upper()}", f"ตราน้ำ {uid}"],
        [f"UB-{uid}-2", "ข้าว", 20, f"ถุง {uid}", f"ตราน้ำ  {uid}"],
        [f"UB-{uid}-3", "เกลือ", 5, f"ถุง {uid}", None],
    ])
    summary = _preview(client, admin_headers, "products", content).json()["data"]["summary"]
    assert (summary["new_units"], summary["new_brands"]) == ([f"ถุง {uid}"], [f"ตราน้ำ {uid}"])
    assert _commit(client, admin_headers, "products", content).status_code == 200
    db_session.expire_all()
    products = db_session.query(Product).filter(Product.sku.like(f"UB-{uid}-%")).order_by(Product.sku).all()
    assert [(p.unit_name, p.brand_name) for p in products] == [
        (f"ขวด {uid}", f"ตราน้ำ {uid}"), (f"ถุง {uid}", f"ตราน้ำ {uid}"), (f"ถุง {uid}", None)]
    assert products[0].base_unit_id == known["id"]
    assert db_session.query(Unit).filter(Unit.name.like(f"%{uid}")).count() == 2
    assert db_session.query(Brand).filter(Brand.brand_name.like(f"%{uid}")).count() == 1
