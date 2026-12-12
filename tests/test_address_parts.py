"""UI pack 3b: addresses as separate parts (customers, suppliers, company profile)."""
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import text

from app.core.thai_address import ADDRESS_PARTS, AddressParts, address_parts_of, compose_address
from app.models import Customer

CUSTOMERS = "/api/v1/customers"
SUPPLIERS = "/api/v1/suppliers"
PROFILE = "/api/v1/company-profile"

CHIANG_MAI = {
    "line": "99/1 หมู่ 3 ถนนห้วยแก้ว",
    "subdistrict": "สุเทพ",
    "district": "เมืองเชียงใหม่",
    "province": "เชียงใหม่",
    "postal_code": "50200",
}
BANGKOK = {
    "line": "1 ถนนสุขุมวิท",
    "subdistrict": "คลองเตย",
    "district": "คลองเตย",
    "province": "กรุงเทพมหานคร",
    "postal_code": "10110",
}
BANGKOK_EN = {
    "line": "1 Sukhumvit Rd",
    "subdistrict": "Khlong Toei",
    "district": "Khlong Toei",
    "province": "Bangkok",
    "postal_code": "10110",
}

EMPTY = dict.fromkeys(ADDRESS_PARTS)


def full(parts: dict) -> dict:
    """The parts as the API returns them: every part key, unset ones None."""
    return {**EMPTY, **parts}


def _name(prefix: str) -> str:
    return f"{prefix} {uuid4().hex[:8]}"


# ---------------------------------------------------------------- composing


def test_thai_address_prints_with_full_prefixes():
    assert compose_address(AddressParts(**CHIANG_MAI)) == (
        "99/1 หมู่ 3 ถนนห้วยแก้ว ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200"
    )


def test_bangkok_prints_khwaeng_and_khet_and_no_province_prefix():
    assert compose_address(AddressParts(**BANGKOK)) == "1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110"


@pytest.mark.parametrize("province", ["กรุงเทพฯ", "กทม.", "จังหวัดกรุงเทพมหานคร"])
def test_bangkok_short_names_still_use_khwaeng_and_khet(province):
    printed = compose_address(AddressParts(**{**BANGKOK, "province": province}))
    assert "แขวงคลองเตย เขตคลองเตย" in printed


def test_prefix_the_user_already_typed_is_not_doubled():
    parts = AddressParts(line="5", subdistrict="ต.ช้างเผือก", district="อำเภอเมืองเชียงใหม่", province="จ.เชียงใหม่")
    assert compose_address(parts) == "5 ต.ช้างเผือก อำเภอเมืองเชียงใหม่ จ.เชียงใหม่"


def test_english_names_print_comma_separated():
    assert compose_address(AddressParts(**BANGKOK_EN)) == "1 Sukhumvit Rd, Khlong Toei, Khlong Toei, Bangkok 10110"
    # The company's Thai address always prints the Thai way, its English one the English way.
    assert compose_address(AddressParts(**BANGKOK_EN), "th").startswith("1 Sukhumvit Rd ตำบลKhlong Toei")
    assert compose_address(AddressParts(**BANGKOK), "en") == "1 ถนนสุขุมวิท, คลองเตย, คลองเตย, กรุงเทพมหานคร 10110"


EMPIRE_TH = {
    "house_no": "99/9", "building": "อาคารเอ็มไพร์ทาวเวอร์", "floor": "12", "room": "1203",
    "soi": "สุขุมวิท 21", "road": "สุขุมวิท",
    "subdistrict": "คลองเตยเหนือ", "district": "วัฒนา", "province": "กรุงเทพมหานคร", "postal_code": "10110",
}
EMPIRE_EN = {
    "house_no": "99/9", "building": "Empire Tower", "floor": "12", "room": "1203",
    "soi": "Sukhumvit 21", "road": "Sukhumvit",
    "subdistrict": "Khlong Toei Nuea", "district": "Watthana", "province": "Bangkok", "postal_code": "10110",
}


def test_detail_parts_print_in_form_order_with_thai_prefixes():
    assert compose_address(AddressParts(**EMPIRE_TH)) == (
        "99/9 อาคารเอ็มไพร์ทาวเวอร์ ชั้น 12 ห้อง 1203 ซอยสุขุมวิท 21 ถนนสุขุมวิท "
        "แขวงคลองเตยเหนือ เขตวัฒนา กรุงเทพมหานคร 10110"
    )
    village = AddressParts(house_no="45", building="หมู่บ้านสุขใจ", moo="3", road="ห้วยแก้ว",
                           line="ใกล้ตลาดเช้า", **{k: CHIANG_MAI[k] for k in ("subdistrict", "district", "province")})
    # More details (the 3b line) prints after the road, before the area names.
    assert compose_address(village) == (
        "45 หมู่บ้านสุขใจ หมู่ที่ 3 ถนนห้วยแก้ว ใกล้ตลาดเช้า ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่"
    )


def test_detail_parts_print_the_english_way():
    assert compose_address(AddressParts(**EMPIRE_EN)) == (
        "99/9 Empire Tower, Fl. 12, Rm. 1203, Soi Sukhumvit 21, Sukhumvit Rd., "
        "Khlong Toei Nuea, Watthana, Bangkok 10110"
    )
    assert compose_address(AddressParts(house_no="7", moo="2", province="Chiang Mai")) == "7 Moo 2, Chiang Mai"


@pytest.mark.parametrize(("part", "typed"), [
    ("moo", "หมู่ 4"), ("moo", "ม.4"), ("soi", "ซ.ร่วมฤดี"), ("soi", "ตรอกจันทน์"),
    ("road", "ถ.เพชรบุรี"), ("road", "ถนนเพชรบุรี"), ("floor", "ชั้น 3"), ("room", "ห้อง 12"),
])
def test_thai_prefix_the_user_already_typed_is_kept(part, typed):
    printed = compose_address(AddressParts(**{part: typed}, province="กรุงเทพมหานคร"))
    assert printed == f"{typed} กรุงเทพมหานคร"


@pytest.mark.parametrize(("part", "typed"), [
    ("soi", "Soi 5"), ("road", "Sukhumvit Road"), ("road", "Silom Rd"), ("floor", "Floor 3"), ("moo", "Moo 4"),
])
def test_english_prefix_the_user_already_typed_is_kept(part, typed):
    assert compose_address(AddressParts(**{part: typed}, province="Bangkok")) == f"{typed}, Bangkok"


def test_detail_parts_without_area_names_follow_their_own_script():
    assert compose_address(AddressParts(house_no="1", road="พระราม 4")) == "1 ถนนพระราม 4"
    assert compose_address(AddressParts(house_no="1", road="Rama 4")) == "1 Rama 4 Rd."


@pytest.mark.parametrize(("part", "limit"), [
    ("house_no", 30), ("building", 150), ("floor", 20), ("room", 20), ("moo", 10), ("soi", 100), ("road", 100),
])
def test_detail_parts_have_length_limits(part, limit):
    AddressParts(**{part: "1" * limit})
    with pytest.raises(ValidationError):
        AddressParts(**{part: "1" * (limit + 1)})


def test_missing_parts_are_skipped_and_empty_is_none():
    assert compose_address(AddressParts(line="12 ซอยร่วมฤดี", province="เชียงราย")) == "12 ซอยร่วมฤดี จังหวัดเชียงราย"
    assert compose_address(AddressParts(postal_code="10110")) == "10110"
    assert compose_address(AddressParts()) is None
    assert compose_address(None) is None


def test_parts_are_trimmed_and_blank_means_none():
    parts = AddressParts(line="  9   ถนนนิมมานเหมินท์ ", subdistrict=" ", postal_code=" ๕๐๒๐๐ ")
    assert parts.line == "9 ถนนนิมมานเหมินท์"
    assert parts.subdistrict is None
    assert parts.postal_code == "50200"


@pytest.mark.parametrize("bad", ["1011", "101100", "10-110", "abcde"])
def test_postal_code_must_be_five_digits(bad):
    with pytest.raises(ValidationError):
        AddressParts(postal_code=bad)


def test_unknown_part_is_rejected():
    with pytest.raises(ValidationError):
        AddressParts(line="1", country="TH")


def test_row_with_text_only_reads_as_the_street_line():
    row = Customer(customer_name="x", address="เลขที่ 7 ตลาดเก่า")
    assert address_parts_of(row, "address") == full({"line": "เลขที่ 7 ตลาดเก่า"})
    assert address_parts_of(row, "billing_address") is None


# ---------------------------------------------------------------- customers


def test_customer_saved_from_parts_prints_the_composed_address(client, admin_headers, db_session):
    response = client.post(CUSTOMERS, json={
        "customer_name": _name("ร้านป้าแดง"),
        "address_parts": CHIANG_MAI,
        "billing_address_parts": BANGKOK,
    }, headers=admin_headers)
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert data["address"] == "99/1 หมู่ 3 ถนนห้วยแก้ว ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200"
    assert data["address_parts"] == full(CHIANG_MAI)
    assert data["billing_address"] == "1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110"
    assert data["billing_address_parts"] == full(BANGKOK)

    row = db_session.execute(text(
        "SELECT address_line, address_subdistrict, address_district, address_province, address_postal_code, "
        "billing_address_postal_code FROM customers WHERE id = :id"
    ), {"id": data["id"]}).one()
    assert tuple(row) == ("99/1 หมู่ 3 ถนนห้วยแก้ว", "สุเทพ", "เมืองเชียงใหม่", "เชียงใหม่", "50200", "10110")


def test_customer_saved_with_detail_parts_stores_each_column(client, admin_headers, db_session):
    response = client.post(CUSTOMERS, json={"customer_name": _name("ร้านเอ็มไพร์"), "address_parts": EMPIRE_TH},
                           headers=admin_headers)
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert data["address"].startswith("99/9 อาคารเอ็มไพร์ทาวเวอร์ ชั้น 12 ห้อง 1203 ซอยสุขุมวิท 21 ถนนสุขุมวิท แขวง")
    assert data["address_parts"] == full(EMPIRE_TH)
    row = db_session.execute(text(
        "SELECT address_house_no, address_building, address_floor, address_room, address_moo, address_soi, "
        "address_road, address_line FROM customers WHERE id = :id"
    ), {"id": data["id"]}).one()
    assert tuple(row) == ("99/9", "อาคารเอ็มไพร์ทาวเวอร์", "12", "1203", None, "สุขุมวิท 21", "สุขุมวิท", None)


def test_customer_update_with_parts_and_partial_update_keeps_other_address(client, admin_headers):
    created = client.post(CUSTOMERS, json={
        "customer_name": _name("ร้านลุงดำ"), "address_parts": CHIANG_MAI, "billing_address_parts": BANGKOK,
    }, headers=admin_headers).json()["data"]

    changed = client.put(f"{CUSTOMERS}/{created['id']}", json={
        "address_parts": {**CHIANG_MAI, "line": "100 ถนนช้างคลาน", "subdistrict": "ช้างคลาน", "postal_code": "50100"},
    }, headers=admin_headers)
    assert changed.status_code == 200, changed.text
    data = changed.json()["data"]
    assert data["address"] == "100 ถนนช้างคลาน ตำบลช้างคลาน อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50100"
    # Billing address was not sent: unchanged.
    assert data["billing_address_parts"] == full(BANGKOK)

    renamed = client.put(f"{CUSTOMERS}/{created['id']}", json={"phone": "081-000-0000"}, headers=admin_headers)
    assert renamed.json()["data"]["address_parts"]["subdistrict"] == "ช้างคลาน"


def test_clearing_billing_parts_means_same_as_address(client, admin_headers):
    created = client.post(CUSTOMERS, json={
        "customer_name": _name("ร้านชัย"), "address_parts": CHIANG_MAI, "billing_address_parts": BANGKOK,
    }, headers=admin_headers).json()["data"]
    cleared = client.put(f"{CUSTOMERS}/{created['id']}", json={"billing_address_parts": None},
                         headers=admin_headers).json()["data"]
    assert cleared["billing_address"] is None
    assert cleared["billing_address_parts"] is None
    assert cleared["address_parts"] == full(CHIANG_MAI)


def test_customer_saved_the_old_way_keeps_its_text_as_the_street_line(client, admin_headers, db_session):
    created = client.post(CUSTOMERS, json={
        "customer_name": _name("ลูกค้าเก่า"), "address": "88 ถนนเพชรเกษม หาดใหญ่ สงขลา 90110",
    }, headers=admin_headers)
    assert created.status_code == 201, created.text
    data = created.json()["data"]
    assert data["address"] == "88 ถนนเพชรเกษม หาดใหญ่ สงขลา 90110"
    assert data["address_parts"]["line"] == "88 ถนนเพชรเกษม หาดใหญ่ สงขลา 90110"
    assert data["address_parts"]["province"] is None

    # An old-style update replaces the parts too, so text and parts never disagree.
    with_parts = client.put(f"{CUSTOMERS}/{data['id']}", json={"address_parts": CHIANG_MAI},
                            headers=admin_headers).json()["data"]
    assert with_parts["address_parts"]["province"] == "เชียงใหม่"
    old_way = client.put(f"{CUSTOMERS}/{data['id']}", json={"address": "1 ถนนใหม่"}, headers=admin_headers)
    assert old_way.json()["data"]["address_parts"] == full({"line": "1 ถนนใหม่"})
    province = db_session.execute(text("SELECT address_province FROM customers WHERE id = :id"),
                                  {"id": data["id"]}).scalar()
    assert province is None


def test_sending_text_and_parts_together_is_rejected(client, admin_headers):
    response = client.post(CUSTOMERS, json={
        "customer_name": _name("สองแบบ"), "address": "1", "address_parts": {"line": "1"},
    }, headers=admin_headers)
    assert response.status_code == 422


def test_bad_postal_code_is_a_field_error(client, admin_headers):
    response = client.post(CUSTOMERS, json={
        "customer_name": _name("รหัสผิด"), "address_parts": {**CHIANG_MAI, "postal_code": "5020"},
    }, headers=admin_headers)
    assert response.status_code == 422
    assert "postal_code" in response.text


def test_printed_address_must_fit_the_column(client, admin_headers):
    long_parts = {"line": "ก" * 300, "subdistrict": "ข" * 100, "district": "ค" * 100, "province": "ง" * 100}
    response = client.post(CUSTOMERS, json={"customer_name": _name("ยาว"), "address_parts": long_parts},
                           headers=admin_headers)
    assert response.status_code == 422
    assert "too long" in response.text
    # The billing address has room for 1,000 characters.
    ok = client.post(CUSTOMERS, json={"customer_name": _name("ยาว"), "billing_address_parts": long_parts},
                     headers=admin_headers)
    assert ok.status_code == 201, ok.text


def test_warehouse_role_still_cannot_write_customers(client, warehouse_headers):
    response = client.post(CUSTOMERS, json={"customer_name": _name("x"), "address_parts": CHIANG_MAI},
                           headers=warehouse_headers)
    assert response.status_code == 403


def test_quotation_snapshot_prints_the_composed_billing_address(client, admin_headers, db_session):
    from decimal import Decimal

    from app.models import Product

    customer = client.post(CUSTOMERS, json={
        "customer_name": _name("ลูกค้าใบเสนอราคา"), "address_parts": CHIANG_MAI, "billing_address_parts": BANGKOK,
    }, headers=admin_headers).json()["data"]
    product = Product(sku=f"AP-{uuid4().hex[:10]}", product_name="สินค้า", price=Decimal("10.00"), stock_qty=0)
    db_session.add(product)
    db_session.commit()
    draft = client.post("/api/v1/quotations", json={
        "customer_id": customer["id"], "items": [{"product_id": product.id, "quantity": "1", "unit_price": "10"}],
    }, headers=admin_headers).json()["data"]
    issued = client.post(f"/api/v1/quotations/{draft['id']}/issue", headers=admin_headers)
    assert issued.status_code == 200, issued.text
    snapshot = db_session.execute(text("SELECT customer_snapshot FROM quotations WHERE id = :id"),
                                  {"id": draft["id"]}).scalar()
    assert snapshot["address"] == "1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110"


# ---------------------------------------------------------------- suppliers


def test_supplier_address_parts_round_trip(client, admin_headers):
    created = client.post(SUPPLIERS, json={"supplier_name": _name("ผู้จำหน่าย"), "address_parts": BANGKOK_EN},
                          headers=admin_headers)
    assert created.status_code == 201, created.text
    data = created.json()["data"]
    assert data["address"] == "1 Sukhumvit Rd, Khlong Toei, Khlong Toei, Bangkok 10110"
    assert data["address_parts"] == full(BANGKOK_EN)

    updated = client.put(f"{SUPPLIERS}/{data['id']}", json={"address_parts": CHIANG_MAI}, headers=admin_headers)
    assert updated.status_code == 200, updated.text
    assert updated.json()["data"]["address"].endswith("จังหวัดเชียงใหม่ 50200")

    listed = client.get(SUPPLIERS, params={"search": data["supplier_name"]}, headers=admin_headers).json()
    items = listed["data"]["items"] if isinstance(listed["data"], dict) else listed["data"]
    assert any(item["address_parts"] == full(CHIANG_MAI) for item in items)


def test_supplier_text_and_parts_together_is_rejected(client, admin_headers):
    response = client.post(SUPPLIERS, json={
        "supplier_name": _name("ผู้จำหน่าย"), "address": "1", "address_parts": {"line": "1"},
    }, headers=admin_headers)
    assert response.status_code == 422


# ---------------------------------------------------------------- company profile


def test_company_addresses_from_parts_print_in_their_language(client, admin_headers):
    saved = client.put(PROFILE, json={
        "legal_name_th": "บริษัท ทดสอบที่อยู่ จำกัด",
        "address_th_parts": BANGKOK,
        "address_en_parts": BANGKOK_EN,
    }, headers=admin_headers)
    assert saved.status_code == 200, saved.text
    data = saved.json()["data"]
    assert data["address_th"] == "1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110"
    assert data["address_en"] == "1 Sukhumvit Rd, Khlong Toei, Khlong Toei, Bangkok 10110"
    assert data["address_th_parts"] == full(BANGKOK)
    assert data["address_en_parts"] == full(BANGKOK_EN)


def test_company_put_without_an_address_clears_it(client, admin_headers):
    client.put(PROFILE, json={"address_th_parts": BANGKOK}, headers=admin_headers)
    cleared = client.put(PROFILE, json={"legal_name_th": "บริษัท ทดสอบ จำกัด"}, headers=admin_headers).json()["data"]
    assert cleared["address_th"] is None
    assert cleared["address_th_parts"] is None


def test_company_old_style_text_still_saves(client, admin_headers):
    saved = client.put(PROFILE, json={"address_th": "99 ถนนพระราม 9 กรุงเทพฯ 10310"}, headers=admin_headers)
    data = saved.json()["data"]
    assert data["address_th"] == "99 ถนนพระราม 9 กรุงเทพฯ 10310"
    assert data["address_th_parts"]["line"] == "99 ถนนพระราม 9 กรุงเทพฯ 10310"


def test_company_text_and_parts_together_is_rejected(client, admin_headers):
    response = client.put(PROFILE, json={"address_en": "x", "address_en_parts": {"line": "x"}}, headers=admin_headers)
    assert response.status_code == 422


def test_company_audit_line_names_each_address_once(client, admin_headers, db_session):
    # 3c: 12 part columns per address; listing each one overflowed the 500-character audit line.
    first = client.put(PROFILE, json={"legal_name_th": "บริษัท ตรวจบันทึก จำกัด",
                                      "address_th_parts": EMPIRE_TH, "address_en_parts": EMPIRE_EN},
                       headers=admin_headers)
    assert first.status_code == 200, first.text
    moved = {**CHIANG_MAI, "house_no": "1", "building": "อาคารบี", "floor": "2", "room": "3", "moo": "4",
             "soi": "5", "road": "ห้วยแก้ว"}
    moved_en = {**BANGKOK_EN, "house_no": "1", "building": "B", "floor": "2", "room": "3", "moo": "4",
                "soi": "5", "road": "Huay Kaew"}
    second = client.put(PROFILE, json={"legal_name_th": "บริษัท ตรวจบันทึก จำกัด",
                                       "address_th_parts": moved, "address_en_parts": moved_en},
                        headers=admin_headers)
    assert second.status_code == 200, second.text
    description = db_session.execute(text(
        "SELECT description FROM audit_logs WHERE table_name = 'company_profile' ORDER BY id DESC LIMIT 1"
    )).scalar()
    assert description == "Changed: address_en, address_th"
