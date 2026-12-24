"""Orders written in a chat: handed in with a key, checked by a person, made into a draft sales order."""
import random
import string
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import text

from app.models import ApiKey, AuditLog, ChatOrder, Customer, Product, SalesOrder, SalesOrderItem, StockBalance
from app.services.chat_order_service import read_message
from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_product_units import API, _carton, _customer, _data, _line, _refused, _set, _unit, water  # noqa: F401
from tests.test_units_brands import _add, _product

HAND_IN = f"{API}/public/chat-orders"
KEYS = f"{API}/integrations/api-keys"
CHATS = f"{API}/chat-orders"


@pytest.fixture
def key(client, admin_headers) -> dict:
    return _data(client.post(KEYS, headers=admin_headers, json={"name": "n8n"}), 201)


def _hand_in(client, key, **fields):
    body = {"channel": "LINE", "message_id": uuid4().hex, "message": "สวัสดีครับ", **fields}
    return client.post(HAND_IN, headers={"Authorization": f"Bearer {key['key']}"}, json=body)


def _received(client, key, headers, **fields) -> dict:
    order_id = _data(_hand_in(client, key, **fields), 201)["id"]
    return _data(client.get(f"{CHATS}/{order_id}", headers=headers))


def _letters(word: str) -> str:
    return word + "".join(random.choices(string.ascii_lowercase, k=10))


# --- the key ------------------------------------------------------------------------------

def test_a_key_is_shown_once_and_kept_as_a_hash(client, admin_headers, warehouse_headers, db_session, key):
    assert key["key"].startswith("ims_") and len(key["key"]) > 40
    listed = client.get(KEYS, headers=admin_headers)
    row = next(k for k in _data(listed) if k["id"] == key["id"])
    assert row["name"] == "n8n" and row["last_characters"] == key["key"][-4:] and row["last_used_at"] is None
    assert key["key"] not in listed.text
    stored = db_session.get(ApiKey, key["id"])
    assert key["key"] not in (stored.key_hash, stored.name)
    assert client.get(KEYS, headers=warehouse_headers).status_code == 403
    assert client.post(KEYS, headers=admin_headers, json={"name": "  "}).status_code == 422

    _data(_hand_in(client, key), 201)
    assert next(k for k in _data(client.get(KEYS, headers=admin_headers)) if k["id"] == key["id"])["last_used_at"]

    assert client.delete(f"{KEYS}/{key['id']}", headers=admin_headers).status_code == 200
    assert _hand_in(client, key).status_code == 401
    assert client.delete(f"{KEYS}/{key['id']}", headers=admin_headers).status_code == 404
    actions = [a for (a,) in db_session.query(AuditLog.action).filter_by(table_name="api_keys", record_id=key["id"])
               .order_by(AuditLog.id)]
    assert actions == ["CREATE_API_KEY", "DELETE_API_KEY"]


def test_only_a_key_hands_in_and_a_key_does_nothing_else(client, admin_headers, key):
    body = {"channel": "LINE", "message_id": uuid4().hex, "message": "x"}
    for headers in ({}, admin_headers, {"Authorization": "Bearer ims_wrong"}, {"Authorization": key["key"]},
                    {"Authorization": f"Bearer {key['key']}x"}):
        response = client.post(HAND_IN, headers=headers, json=body)
        assert response.status_code == 401, headers.keys()
        assert response.headers["www-authenticate"] == "Bearer"
    for pasted in (f"Bearer   {key['key']}  ", f"bearer Bearer {key['key']}"):
        assert client.post(HAND_IN, headers={"Authorization": pasted}, json={**body, "message_id": uuid4().hex}
                           ).status_code == 201, "a key pasted by hand"
    as_key = {"Authorization": f"Bearer {key['key']}"}
    for method, path in (("GET", CHATS), ("GET", f"{API}/products"), ("GET", f"{API}/customers"),
                         ("GET", f"{API}/sales-orders"), ("POST", f"{API}/sales-orders/"), ("GET", KEYS)):
        assert client.request(method, path, headers=as_key).status_code == 401, path


def test_the_same_message_twice_is_one_order(client, admin_headers, db_session, key):
    message_id = uuid4().hex
    first = _data(_hand_in(client, key, message_id=message_id, message="น้ำ 2 ลัง"), 201)
    again = _data(_hand_in(client, key, message_id=message_id, message="something else"), 200)
    assert (first["repeated"], again) == (False, {"id": first["id"], "repeated": True})
    assert db_session.get(ChatOrder, first["id"]).message == "น้ำ 2 ลัง"
    # another chat app may use the same id
    assert _data(_hand_in(client, key, message_id=message_id, channel="FACEBOOK"), 201)["id"] != first["id"]


@pytest.mark.parametrize("fields", [
    {"channel": "TELEGRAM"}, {"message_id": " "}, {"message": "  "}, {"message": "x" * 4001}, {"price": 5},
    {"lines": [{"text": "x", "quantity": 0}]}, {"lines": [{"text": "x", "quantity": "1.2345"}]},
    {"lines": [{"quantity": 1}]}, {"lines": [{"text": "x"}] * 51},
])
def test_what_makes_no_sense_is_refused(client, key, fields):
    assert _hand_in(client, key, **fields).status_code == 422


# --- what the system makes of it ----------------------------------------------------------

def test_lines_find_the_product_its_unit_and_its_price(client, admin_headers, water, key):
    carton = _carton(water)
    lines = [
        {"text": "น้ำ", "quantity": 2, "unit": carton["unit_name"], "code": water["sku"].lower()},
        {"text": "น้ำ", "quantity": "3", "unit": water["unit_name"], "code": water["barcode"]},
        {"text": "น้ำ", "quantity": 1, "code": carton["barcode"]},  # the bar code on the carton says carton
        {"text": water["product_name"], "quantity": "1.5"},
        {"text": water["sku"], "quantity": 4, "unit": "พาเลท"},  # not a unit of it: the number is left to the person
        {"text": f"ไม่มีสินค้านี้ {uuid4().hex}", "quantity": 1},
    ]
    found = _received(client, key, admin_headers, lines=lines)["guesses"]
    assert [(g["product_id"], g["unit_id"], g["unit_factor"], g["quantity"], g["unit_price"]) for g in found] == [
        (water["id"], carton["unit_id"], "12.000", "2", "100.00"),
        (water["id"], None, "1.000", "3", water["price"]),
        (water["id"], carton["unit_id"], "12.000", "1", "100.00"),
        (water["id"], None, "1.000", "1.5", water["price"]),
        (water["id"], None, "1.000", None, water["price"]),
        (None, None, "1.000", None, None)]
    assert found[0]["written"] == f"น้ำ 2 {carton['unit_name']}" and found[4]["written"].endswith("4 พาเลท")


def test_a_name_that_fits_two_products_is_left_to_the_person(client, admin_headers, db_session, key):
    word = _letters("สบู่")
    small, _ = (_product(client, admin_headers, product_name=f"{word} {size}") for size in ("ก้อนเล็ก", "ก้อนใหญ่"))
    found = _received(client, key, admin_headers, lines=[{"text": word, "quantity": 1},
                                                         {"text": f"ก้อนเล็ก {word}", "quantity": 1}])["guesses"]
    assert [g["product_id"] for g in found] == [None, small["id"]]
    db_session.get(Product, small["id"]).is_active = False
    db_session.commit()
    gone = _received(client, key, admin_headers, lines=[{"text": f"ก้อนเล็ก {word}", "quantity": 1}])["guesses"]
    assert gone[0]["product_id"] is None


def test_a_plain_message_is_read_without_ai(client, admin_headers, key):
    bottle, carton = (_add(client, admin_headers, "units", _letters(word))["id"] for word in ("ขวด", "ลัง"))
    name = f"{_letters('น้ำดื่ม')} 600 มล."
    product = _product(client, admin_headers, product_name=name, base_unit_id=bottle)
    units = _data(_set(client, admin_headers, product["id"], [_unit(carton, "12", "100.00")]))["units"]
    message = f"สวัสดีค่ะ\n1. ขอสั่ง{name} 2 {units[0]['unit_name']}ค่ะ\nส่งบ้านเลขที่ 99/1 หมู่ 3\nโทร 0812345678"
    chat = _received(client, key, admin_headers, message=message)
    assert chat["lines"] == [] and chat["message"] == message
    assert [(g["product_id"], g["quantity"], g["unit_factor"]) for g in chat["guesses"]] == [
        (product["id"], "2", "12.000")]


@pytest.mark.parametrize("message,lines", [
    ("ขอสั่งน้ำดื่ม 600 มล. 2 ลังครับ", [("น้ำดื่ม 600 มล.", "2", "ลัง")]),
    ("โค้ก 1.25 ลิตร x3 ขวด, สบู่ 2", [("โค้ก 1.25 ลิตร", "3", "ขวด"), ("สบู่", "2", None)]),
    ("- Matrix 1,200 ชิ้นนะคะ\n2) กระดาษ A4 0.5 รีม และ ปากกา 10",
     [("Matrix", "1200", "ชิ้น"), ("กระดาษ A4", "0.5", "รีม"), ("ปากกา", "10", None)]),
    ("0812345678", []), ("มีของไหมครับ", []), ("น้ำ 0 ขวด", []),
])
def test_reading_a_message(message, lines):
    assert [(line["text"], line["quantity"], line["unit"]) for line in read_message(message)] == lines


def test_who_it_is(client, admin_headers, db_session, key, water):
    line_user = "U" + uuid4().hex
    phone = f"08{random.randrange(10**7, 10**8)}"
    by_phone = Customer(customer_name=f"P {uuid4().hex[:8]}", phone=f"{phone[:3]}-{phone[3:6]}-{phone[6:]}")
    linked = Customer(customer_name=f"L {uuid4().hex[:8]}", line_user_id=line_user)
    db_session.add_all([by_phone, linked])
    db_session.commit()

    def customer(**fields):
        found = _received(client, key, admin_headers, **fields)["customer"]
        return found and (found["id"], found["why"])

    assert customer(phone=f"+66 {phone[1:3]} {phone[3:]}") == (by_phone.id, "PHONE")
    assert customer(sender_id=line_user, phone=phone) == (linked.id, "LINE")
    assert customer(sender_id=line_user, channel="FACEBOOK") is None
    assert customer(phone="1234") is None

    # whom they ordered as last time
    sender = uuid4().hex
    chat = _received(client, key, admin_headers, channel="FACEBOOK", sender_id=sender)
    buyer = _customer(client, admin_headers)
    _data(client.post(f"{CHATS}/{chat['id']}/sales-order", headers=admin_headers,
                      json={"customer_id": buyer, "items": [_line(water, 1)]}), 201)
    assert customer(channel="FACEBOOK", sender_id=sender, phone=phone) == (buyer, "BEFORE")

    # two customers with one number: a person decides
    db_session.add(Customer(customer_name=f"P2 {uuid4().hex[:8]}", phone=phone))
    db_session.commit()
    assert customer(phone=phone) is None


# --- what a person makes of it ------------------------------------------------------------

def test_it_becomes_one_draft_order_and_holds_no_stock(client, admin_headers, db_session, key, water):
    chat = _received(client, key, admin_headers, message="2 ลัง", sender_name="คุณเอ")
    assert (chat["status"], chat["source"], chat["sales_order_id"]) == ("NEW", "n8n", None)
    before = db_session.query(StockBalance).filter_by(product_id=water["id"]).count()
    body = {"customer_id": _customer(client, admin_headers), "sales_channel": "LINE", "items": [_line(water, 2)],
            "ship_to": {"name": "คุณเอ", "phone": "0812345678"}}
    url = f"{CHATS}/{chat['id']}/sales-order"

    # a line that can't be sold leaves the message waiting
    assert client.post(url, headers=admin_headers, json={**body, "items": [
        {"product_id": 999999999, "quantity": "1", "unit_price": "1.00"}]}).status_code == 404
    assert _data(client.get(f"{CHATS}/{chat['id']}", headers=admin_headers))["status"] == "NEW"

    made = _data(client.post(url, headers=admin_headers, json=body), 201)
    assert made["status"] == "DRAFT" and made["total_amount"] == 200.0
    order = db_session.get(SalesOrder, made["sales_order_id"])
    assert (order.sales_channel, order.ship_to["name"], str(order.total_amount)) == ("LINE", "คุณเอ", "200.00")
    assert db_session.query(SalesOrderItem).filter_by(sales_order_id=order.id).one().quantity == 24
    assert db_session.query(StockBalance).filter_by(product_id=water["id"]).count() == before
    history = db_session.query(AuditLog.description).filter_by(action="CREATE_SALES_ORDER", record_id=order.id).scalar()
    assert history.endswith(f"From chat order {chat['id']}")

    done = _data(client.get(f"{CHATS}/{chat['id']}", headers=admin_headers))
    assert (done["status"], done["so_number"], done["sales_order_status"]) == ("ORDERED", made["so_number"], "DRAFT")
    assert done["handled_by"] and done["handled_at"] and done["guesses"] == [] and done["customer"] is None
    _refused(client.post(url, headers=admin_headers, json=body), "already handled")
    _refused(client.post(f"{CHATS}/{chat['id']}/dismiss", headers=admin_headers), "already handled")


def test_the_customers_note_is_kept_apart_from_the_goods(client, admin_headers, key):
    chat = _received(client, key, admin_headers, note=" ฝากไว้ที่ป้อม รปภ. ")
    assert (chat["note"], chat["message"], chat["guesses"]) == ("ฝากไว้ที่ป้อม รปภ.", "สวัสดีครับ", [])
    assert _received(client, key, admin_headers, note=" ")["note"] is None
    assert _received(client, key, admin_headers)["note"] is None
    assert _hand_in(client, key, note="ก" * 1001).status_code == 422
    assert _hand_in(client, key, message=None, note="ฝากป้อม").status_code == 422  # a note alone orders nothing


def test_set_aside_and_back(client, admin_headers, warehouse_headers, db_session, key):
    chat = _received(client, key, admin_headers, message="ราคาเท่าไหร่ครับ", sender_name="คุณบี")
    url = f"{CHATS}/{chat['id']}"
    for path in (CHATS, url):
        assert client.get(path, headers=warehouse_headers).status_code == 403
    _refused(client.post(f"{url}/reopen", headers=admin_headers), "not set aside")
    assert _data(client.post(f"{url}/dismiss", headers=admin_headers))["status"] == "DISMISSED"
    assert _data(client.get(url, headers=admin_headers))["handled_by"]
    assert _data(client.post(f"{url}/reopen", headers=admin_headers))["status"] == "NEW"
    again = _data(client.get(url, headers=admin_headers))
    assert (again["status"], again["handled_by"], again["handled_at"]) == ("NEW", None, None)
    texts = [d for (d,) in db_session.query(AuditLog.description).filter_by(table_name="chat_orders", record_id=chat["id"])]
    assert texts == [f"Chat order {chat['id']} from คุณบี"] * 2
    assert client.post(f"{CHATS}/999999999/dismiss", headers=admin_headers).status_code == 404


def test_the_list_and_the_bell(client, admin_headers, key):
    def waiting():
        items = _data(client.get(f"{API}/attention/bell", headers=admin_headers))["items"]
        return next((i["count"] for i in items if i["code"] == "CHAT_ORDERS"), 0)

    before, name = waiting(), f"คุณ{uuid4().hex}"
    first, second = (_received(client, key, admin_headers, sender_name=name, message=m)["id"] for m in ("50%_x", "b"))
    assert waiting() == before + 2
    client.post(f"{CHATS}/{first}/dismiss", headers=admin_headers)
    assert waiting() == before + 1

    def listed(**params):
        return [i["id"] for i in _data(client.get(CHATS, headers=admin_headers, params=params))["items"]]

    assert listed(search=name) == [second, first]  # newest first
    assert listed(search=name, status="NEW") == [second]
    assert listed(search="50%_x")[0] == first
    assert client.get(CHATS, headers=admin_headers, params={"sort_by": "phone"}).status_code == 422


def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "z01a00000001")
    before = _objects(migration_engine)
    _move(migration_engine, "za1a00000001")
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO chat_orders (channel, message_id, source, message) "
                                "VALUES ('LINE', '1', 'n8n', 'x')"))
    with pytest.raises(Exception, match="ck_chat_orders_status"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE chat_orders SET status = 'ORDERED'"))
    with pytest.raises(RuntimeError, match="chat orders are kept"):
        _move(migration_engine, "z01a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM chat_orders"))
    _move(migration_engine, "z01a00000001", command.downgrade)
    assert _objects(migration_engine) == before


def test_a_kept_note_stops_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "za1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO chat_orders (channel, message_id, source, message) "
                                "VALUES ('LINE', '1', 'n8n', 'x')"))
    _move(migration_engine, "zb1a00000001")
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE chat_orders SET note = 'ฝากที่ป้อม'"))
    with pytest.raises(RuntimeError, match="notes of chat orders are kept"):
        _move(migration_engine, "za1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE chat_orders SET note = NULL"))
    _move(migration_engine, "za1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
