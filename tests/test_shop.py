"""The order page for customers: what it shows, and how an order gets to the shop."""
import io
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from alembic import command
from PIL import Image
from sqlalchemy import text

from app.models import ChatOrder, Product, SalesOrder, StockBalance
from tests.test_chat_orders import CHATS
from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_product_units import API, _carton, _customer, _data, _refused, _set, _unit, water  # noqa: F401
from tests.test_units_brands import _product

SHOP = f"{API}/shop"
ORDERS = f"{API}/public/shop-orders"


@pytest.fixture
def on_page(client, admin_headers, water):  # noqa: F811
    """Bottles at the product's price, packs of 6 at 55, cartons of 12 at 100."""
    return _put_on_page(client, admin_headers, water["id"])


def _put_on_page(client, headers, product_id: int, on: bool = True) -> dict:
    return _data(client.put(f"{API}/products/{product_id}", headers=headers, json={"sell_in_line": on}))


def _shown(client, product_id: int) -> dict | None:
    return next((p for p in _data(client.get(SHOP))["products"] if p["id"] == product_id), None)


def _wanted(product, quantity="2", **fields) -> dict:
    return {"product_id": product["id"], "unit_id": _carton(product)["unit_id"], "quantity": quantity,
            "unit_price": "100.00", **fields}


def _send(client, product, key=None, **fields):
    return client.post(ORDERS, json={
        "order_key": key or str(uuid4()), "name": "คุณตัวอย่าง", "phone": "081-111-1111", "address": "99/9 ถนนตัวอย่าง",
        "note": None, "lines": [_wanted(product)], **fields})


# --- what customers see -------------------------------------------------------------------

def test_only_what_the_shop_put_on_the_page_is_shown(client, admin_headers, warehouse_headers, water):  # noqa: F811
    assert water["sell_in_line"] is False and _shown(client, water["id"]) is None
    assert client.put(f"{API}/products/{water['id']}", headers=warehouse_headers,
                      json={"sell_in_line": True}).status_code == 403
    assert client.put(f"{API}/products/{water['id']}", headers=admin_headers,
                      json={"sell_in_line": None}).status_code == 422
    _put_on_page(client, admin_headers, water["id"])
    listed = client.get(f"{API}/products", params={"search": water["sku"]}, headers=warehouse_headers)
    assert _data(listed)["items"][0]["sell_in_line"] is True

    shown = _shown(client, water["id"])
    assert set(shown) == {"id", "name", "category", "has_image", "choices"}, "no stock, cost or SKU"
    assert [(c["unit_name"], c["factor"], c["price"]) for c in shown["choices"]] == [
        (water["unit_name"], None, water["price"]), (water["units"][0]["unit_name"], "6.000", "55.00"),
        (water["units"][1]["unit_name"], "12.000", "100.00")]

    # a save that says nothing about the page leaves it there
    _data(client.put(f"{API}/products/{water['id']}", headers=admin_headers, json={"price": "11.00"}))
    assert _shown(client, water["id"])["choices"][0]["price"] == "11.00"
    assert client.delete(f"{API}/products/{water['id']}", headers=admin_headers).status_code == 200
    assert _shown(client, water["id"]) is None


def test_a_new_product_can_start_on_the_page_and_needs_a_price(client, admin_headers, db_session):
    product = _product(client, admin_headers, sell_in_line=True)
    assert len(_shown(client, product["id"])["choices"]) == 1
    db_session.get(Product, product["id"]).price = None
    db_session.commit()
    assert _shown(client, product["id"]) is None


def test_pictures_are_small_and_only_of_products_on_the_page(client, admin_headers, on_page, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    picture = f"{SHOP}/images/{on_page['id']}"
    assert client.get(picture).status_code == 404
    raw = io.BytesIO()
    Image.new("RGB", (1200, 900), "red").save(raw, "PNG")
    assert client.post(f"{API}/products/{on_page['id']}/upload-image", headers=admin_headers,
                       files={"file": ("p.png", raw.getvalue(), "image/png")}).status_code == 200
    shown = client.get(picture)
    assert shown.status_code == 200 and shown.headers["content-type"] == "image/webp"
    assert Image.open(io.BytesIO(shown.content)).size == (480, 360)
    assert _shown(client, on_page["id"])["has_image"] is True
    (tmp_path / "uploads/products" / f"product_{on_page['id']}.png").unlink()
    assert client.get(picture).status_code == 404
    _put_on_page(client, admin_headers, on_page["id"], False)
    assert client.get(picture).status_code == 404


# --- an order -----------------------------------------------------------------------------

def test_an_order_waits_for_a_person_with_the_exact_products(client, admin_headers, db_session, on_page):
    before = db_session.query(SalesOrder).count(), db_session.query(StockBalance).count()
    bottles = {"product_id": on_page["id"], "unit_id": None, "quantity": "3", "unit_price": on_page["price"]}
    received = _data(_send(client, on_page, note="โทรก่อนส่ง", lines=[_wanted(on_page), bottles]), 201)
    assert received == {"id": received["id"], "repeated": False, "changed": False}
    assert before == (db_session.query(SalesOrder).count(), db_session.query(StockBalance).count())

    chat = _data(client.get(f"{CHATS}/{received['id']}", headers=admin_headers))
    assert (chat["status"], chat["channel"], chat["source"]) == ("NEW", "LINE", "LINE order page")
    assert (chat["sender_name"], chat["phone"], chat["address"], chat["note"]) == (
        "คุณตัวอย่าง", "081-111-1111", "99/9 ถนนตัวอย่าง", "โทรก่อนส่ง")
    carton = _carton(on_page)
    assert chat["message"].splitlines()[0] == f"{on_page['product_name']} 2 {carton['unit_name']} x 100.00 = 200.00"
    assert [(g["product_id"], g["unit_id"], g["quantity"], g["unit_price"]) for g in chat["guesses"]] == [
        (on_page["id"], carton["unit_id"], "2", "100.00"), (on_page["id"], None, "3", on_page["price"])]

    order = _data(client.post(f"{CHATS}/{received['id']}/sales-order", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "items": [{
            "product_id": on_page["id"], "quantity": "24.000", "unit_price": "100.00", "unit_id": carton["unit_id"],
            "unit_factor": "12.000"}]}), 201)
    assert order["status"] == "DRAFT" and order["total_amount"] == 200


def test_the_product_is_the_one_chosen_even_when_a_bar_code_looks_like_its_sku(client, admin_headers, on_page):
    _product(client, admin_headers, barcode=on_page["sku"])
    received = _data(_send(client, on_page), 201)
    chat = _data(client.get(f"{CHATS}/{received['id']}", headers=admin_headers))
    assert chat["guesses"][0]["product_id"] == on_page["id"]


def test_pickup_needs_no_address(client, admin_headers, on_page):
    received = _data(_send(client, on_page, pickup=True, note="มาตอนเย็น"), 201)
    chat = _data(client.get(f"{CHATS}/{received['id']}", headers=admin_headers))
    assert chat["address"] is None and chat["note"] == "มารับเองที่ร้าน · มาตอนเย็น"


def test_sending_again_makes_no_second_order(client, admin_headers, db_session, on_page):
    key = str(uuid4())
    first = _data(_send(client, on_page, key), 201)
    # the price goes up between the two: the answer was lost, the order was not
    _data(_set(client, admin_headers, on_page["id"], [_unit(_carton(on_page)["unit_id"], "12", "120.00")]))
    assert _data(_send(client, on_page, key)) == {"id": first["id"], "repeated": True, "changed": False}
    # another cart under the same key: the shop has the first one, and the customer is told
    for edited in ({"lines": [_wanted(on_page, "3")]}, {"address": "1 ถนนอื่น"}):
        assert _data(_send(client, on_page, key, **edited)) == {"id": first["id"], "repeated": True, "changed": True}
    assert db_session.query(ChatOrder).filter_by(message_id=f"shop:{key}").count() == 1


def test_two_taps_at_the_same_moment_are_one_order(client, db_session, on_page):
    key = str(uuid4())
    with ThreadPoolExecutor(4) as pool:
        answers = [_answer.json()["data"] for _answer in pool.map(lambda _: _send(client, on_page, key), range(4))]
    assert len({a["id"] for a in answers}) == 1 and [a["repeated"] for a in answers].count(False) == 1
    assert db_session.query(ChatOrder).filter_by(message_id=f"shop:{key}").count() == 1


def test_the_server_decides_the_price_and_the_unit(client, admin_headers, on_page, db_session):
    other = _product(client, admin_headers)
    count = db_session.query(ChatOrder).count()
    for line in (_wanted(on_page, unit_price="1.00"), _wanted(on_page, unit_id=None), _wanted(on_page, unit_id=999999),
                 {"product_id": other["id"], "quantity": "1", "unit_price": other["price"]},
                 {"product_id": 2_000_000_000, "quantity": "1", "unit_price": "1"}):
        _refused(_send(client, on_page, lines=[line]), "have changed")
    assert db_session.query(ChatOrder).count() == count


@pytest.mark.parametrize("fields", [
    {"order_key": "1"}, {"name": " "}, {"phone": "123"}, {"address": "  "}, {"lines": []}, {"note": "x" * 501},
    {"total": 5}, {"quantity": "0"}, {"quantity": "-1"}, {"quantity": "1.2345"}, {"quantity": "NaN"}, {"twice": True},
])
def test_what_makes_no_sense_is_refused(client, on_page, fields):
    line = _wanted(on_page, fields.pop("quantity", "2"))
    lines = [line, line] if fields.pop("twice", False) else [line]
    assert _send(client, on_page, **{"lines": lines, **fields}).status_code == 422


# --- the migration ------------------------------------------------------------------------

def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "ze1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO products (id, sku, product_name, stock_qty) VALUES (1, 'A', 'Tea', 0)"))
    _move(migration_engine, "zf1a00000001")
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT sell_in_line FROM products")).scalar() is False
        connection.execute(text("UPDATE products SET sell_in_line = true"))
    with pytest.raises(Exception, match="restore a backup"):
        _move(migration_engine, "ze1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE products SET sell_in_line = false"))
    _move(migration_engine, "ze1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
