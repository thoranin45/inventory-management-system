"""An order from LINE: who sent it, what the customer is told, and what they can look up."""
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import select, text

from app.core.config import settings
from app.models import AuditLog, ChatOrder, Customer, OutboxMessage, SalesOrder
from app.services import line_login_service as login
from app.services import customer_chat, line_order_service, outbox_dispatcher as dispatcher
from tests.conftest import TestingSessionLocal
from tests.test_chat_orders import CHATS
from tests.test_general_ledger_migration import _move, _objects
from tests.test_line_oa import OTHER_USER, USER, Transport, clean_outbox, line, live  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_phase9_config import _settings
from tests.test_product_units import API, _customer, _data, _line, _refused, _water
from tests.test_shop import ORDERS, SHOP, _put_on_page

ORDER_PAGES = f"{API}/sales-orders"
LOGIN = f"{API}/public/line-login"


@pytest.fixture(autouse=True)
def nobody_is_linked():
    """Customers and orders outlive each test: one that blocked the shop, or many orders in one day, would
    silence the next."""
    with TestingSessionLocal() as db:
        db.execute(text("UPDATE chat_orders SET received_at = received_at - interval '2 days'"))
        db.execute(text("UPDATE customers SET line_user_id = NULL, line_linked_at = NULL, line_unfollowed_at = NULL"))
        db.commit()


@pytest.fixture
def line_login(monkeypatch):
    for name, value in {"line_login_channel_id": "1234567890", "line_login_channel_secret": "login-secret-for-tests",
                        "public_base_url": "https://shop.example.com"}.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def goods(client, admin_headers):
    """240 bottles in stock, sold by the carton of 12 at 100 baht."""
    return _put_on_page(client, admin_headers, _water(client, admin_headers, stock="240")["id"])


def _session(user=USER) -> dict:
    return {"X-Shop-Session": login._signed("ims-line-session", user, 60)}


def _sent(client, product, user=USER, code=201, **fields) -> dict:
    """An order from the page, by a customer signed in with LINE."""
    body = {"order_key": str(uuid4()), "name": "คุณตัวอย่าง", "phone": "081-111-1111", "address": "99/9 ถนนตัวอย่าง",
            "note": None, "lines": [{"product_id": product["id"], "unit_id": product["units"][1]["unit_id"],
                                     "quantity": "2", "unit_price": "100.00"}], **fields}
    return _data(client.post(ORDERS, json=body, headers=_session(user) if user else {}), code)


def _drafted(client, headers, product, chat, cartons=2, **fields) -> int:
    body = {"customer_id": _customer(client, headers), "sales_channel": "LINE", "items": [_line(product, cartons)], **fields}
    return _data(client.post(f"{CHATS}/{chat['id']}/sales-order", headers=headers, json=body), 201)["sales_order_id"]


def _confirmed(client, headers, product, chat, **fields) -> int:
    order_id = _drafted(client, headers, product, chat, **fields)
    _data(client.post(f"{ORDER_PAGES}/{order_id}/confirm", headers=headers))
    return order_id


def _news(client, headers, order_id) -> dict:
    found = _data(client.get(f"{ORDER_PAGES}/{order_id}/line", headers=headers))
    return {**found, **{n["kind"]: n for n in found["news"]}}


def _tell(client, headers, order_id, kind="total"):
    return client.post(f"{ORDER_PAGES}/{order_id}/line/{kind}", headers=headers)


def _rows(kind=None) -> list[OutboxMessage]:
    with TestingSessionLocal() as db:
        rows = db.scalars(select(OutboxMessage).where(OutboxMessage.event_type == line_order_service.ORDER_EVENT)
                          .order_by(OutboxMessage.id)).all()
    return [r for r in rows if kind in (None, r.payload["kind"])]


# --- the order is in ---------------------------------------------------------------------

def test_the_customer_is_told_what_the_shop_received(client, admin_headers, line, line_login, goods, db_session):  # noqa: F811
    key = str(uuid4())
    chat = _sent(client, goods, order_key=key)
    assert _sent(client, goods, code=200, order_key=key)["id"] == chat["id"], "a lost answer, sent again"
    (row,) = _rows()
    assert row.payload == {"kind": "received", "chat_order_id": chat["id"], "sales_order_id": None, "requested_by": None, "text": (
        f"ได้รับออเดอร์เลขที่ {chat['id']} แล้วครับ\n• {goods['product_name']} 2 {goods['units'][1]['unit_name']} = 200.00 บาท\n"
        "รวมค่าสินค้า 200.00 บาท\nจัดส่งที่ 99/9 ถนนตัวอย่าง\n\n"
        "ร้านกำลังเช็กของ แล้วจะแจ้งยอดรวมกับค่าส่งในแชตนี้ ยังไม่ต้องโอนตอนนี้ครับ\n\n"
        f"ดูสถานะออเดอร์: https://shop.example.com/shop?view=order&order={chat['token']}")}
    assert dispatcher.dispatch_due(TestingSessionLocal) == {"SIMULATED": 1}
    assert db_session.query(AuditLog).filter_by(table_name="chat_orders", record_id=chat["id"]).count() == 0, \
        "the log is of what the shop does"

    _sent(client, goods, pickup=True, address=None)
    said = _rows()[-1].payload["text"]
    assert "มารับเองที่ร้าน" in said and "ค่าส่ง" not in said and "จัดส่ง" not in said


def test_one_account_cannot_use_up_the_messages_of_the_month(client, line, line_login, goods, monkeypatch):  # noqa: F811
    monkeypatch.setattr(line_order_service, "RECEIVED_A_DAY", 2)
    busy, other = (f"U{uuid4().hex}" for _ in range(2))
    chats = [_sent(client, goods, user=user)["id"] for user in (busy, busy, busy, other)]
    assert [r.payload["chat_order_id"] for r in _rows("received")] == [chats[0], chats[1], chats[3]]


def test_a_long_order_fits_in_one_message(client, admin_headers, line, line_login, goods, db_session):  # noqa: F811
    chat = db_session.get(ChatOrder, _sent(client, goods)["id"])
    chat.lines, chat.address = [{**chat.lines[0], "text": "ก" * 255, "quantity": "9999999.999"}] * 50, "ข" * 500
    said = customer_chat.words_of(line_order_service._received_news(chat), "LINE")
    assert len(said) < 5000 and said.count("•") == 12 and "และอีก 38 รายการ\nรวมค่าสินค้า 49,999,999,995.00 บาท" in said


@pytest.mark.parametrize("case", ["off", "nobody", "blocked", "dismissed"])
def test_ordering_goes_on_when_nobody_can_be_told(client, admin_headers, line, line_login, goods, db_session,  # noqa: F811
                                                  monkeypatch, case):
    if case == "off":
        monkeypatch.setattr(settings, "outbound_mode", "off")
    if case == "blocked":
        db_session.add(Customer(customer_name=uuid4().hex, line_user_id=USER, line_unfollowed_at=datetime.now(timezone.utc)))
        db_session.commit()
    chat = _sent(client, goods, user=None if case == "nobody" else USER)
    assert len(_rows()) == (case == "dismissed")
    if case == "dismissed":  # before it went out
        _data(client.post(f"{CHATS}/{chat['id']}/dismiss", headers=admin_headers))
        assert dispatcher.dispatch_due(TestingSessionLocal) == {"CANCELLED": 1}


# --- signing in with LINE -----------------------------------------------------------------

class Line:
    """Stands in for LINE's sign-in servers."""

    def __init__(self, token=(200, {"id_token": "header.body.signature"}), **claims):
        self.calls, self.token = [], token
        self.claims = {"iss": "https://access.line.me", "aud": "1234567890", "sub": USER, **claims}

    def __call__(self, path, form):
        self.calls.append((path, form))
        return self.token if path.endswith("token") else (self.claims.pop("status", 200), self.claims)


def test_signing_in_with_line_gives_a_session_for_the_order_page_only(client, line_login, monkeypatch):
    start = _data(client.post(f"{LOGIN}/start"))
    asked = {k: v[0] for k, v in parse_qs(urlsplit(start["url"]).query).items()}
    assert start["url"].startswith("https://access.line.me/oauth2/v2.1/authorize?")
    assert asked["client_id"] == "1234567890" and asked["state"] == start["state"] and asked["scope"] == "openid profile"
    assert asked["redirect_uri"] == "https://shop.example.com/api/public/line-login/callback"
    assert "login-secret-for-tests" not in start["url"]

    user = f"U{uuid4().hex}"
    fake = Line(sub=user)
    monkeypatch.setattr(login, "http_transport", fake)
    done = _data(client.post(f"{LOGIN}/finish", json={"code": "one-time", "state": start["state"]}))
    (_, token_form), (_, verify_form) = fake.calls
    assert token_form["code"] == "one-time" and token_form["client_secret"] == "login-secret-for-tests"
    assert verify_form["nonce"] == asked["nonce"], "the answer is for this very sign-in"
    assert login.account_of(done["session"])[0] == user
    mine = _data(client.get(ORDERS, headers={"X-Shop-Session": done["session"]}))
    assert mine == {"signed_in": True, "channel": "LINE", "name": None, "orders": []}
    assert client.get(f"{API}/products", headers={"Authorization": f"Bearer {done['session']}"}).status_code == 401


@pytest.mark.parametrize("fake, code", [
    (Line(token=(400, {"error": "invalid_grant"})), 400), (Line(token=(503, {})), 502), (Line(token=(200, {})), 400),
    (Line(status=400), 400), (Line(status=503), 502), (Line(aud="999"), 400), (Line(iss="https://evil.example"), 400),
    (Line(sub="not-a-line-user"), 400), (Line(sub=None), 400),
])
def test_what_line_does_not_vouch_for_is_refused(client, line_login, monkeypatch, fake, code):
    monkeypatch.setattr(login, "http_transport", fake)
    state = _data(client.post(f"{LOGIN}/start"))["state"]
    _refused(client.post(f"{LOGIN}/finish", json={"code": "x", "state": state}), "did not accept", code)


def test_states_and_sessions_cannot_be_made_up_or_kept(client, line_login, monkeypatch):
    monkeypatch.setattr(login, "http_transport", Line())
    good = login._signed("ims-line-session", USER, 60)
    old = login._signed("ims-line-session", USER, -1)
    state = _data(client.post(f"{LOGIN}/start"))["state"]
    for bad in ("", "x", old, state, good[:-1] + ("0" if good[-1] != "0" else "1"), good.replace(USER, OTHER_USER)):
        assert login.account_of(bad) == (None, None)
        _refused(client.post(f"{LOGIN}/finish", json={"code": "x", "state": bad or "-"}), "expired", 400) if bad != state else None
    assert login.account_of(good)[0] == USER
    monkeypatch.setattr(settings, "line_login_channel_secret", None)
    assert login.account_of(good)[0] is None and _data(client.get(SHOP))["line_login"] is False
    _refused(client.post(f"{LOGIN}/start"), "not set up", 404)


def test_an_unreachable_line_is_an_answer_not_a_crash(monkeypatch):
    monkeypatch.setattr(login, "LINE_API", "http://127.0.0.1:9")
    assert login.http_transport("/oauth2/v2.1/token", {}) == (503, {})


def test_both_login_settings_or_neither_in_production():
    prod = {"env": "production", "cors_origins": "https://app.example.com"}
    with pytest.raises(ValueError, match="LINE_LOGIN_CHANNEL_SECRET"):
        _settings(**prod, line_login_channel_id="1234567890")
    assert _settings(line_login_channel_id=" ").line_login_channel_id is None


# --- the order knows its LINE account -----------------------------------------------------

def test_the_shop_sees_who_ordered(client, admin_headers, line_login, goods, db_session):
    customer_id = _customer(client, admin_headers)
    first = _sent(client, goods, phone="089-000-0000")
    assert db_session.get(ChatOrder, first["id"]).sender_id == USER
    db_session.get(Customer, customer_id).line_user_id = USER
    db_session.commit()
    guess = _data(client.get(f"{CHATS}/{first['id']}", headers=admin_headers))["customer"]
    assert (guess["id"], guess["why"]) == (customer_id, "LINE")
    # an old or made-up session orders like anybody else
    again = _data(client.post(ORDERS, headers={"X-Shop-Session": "made.1.up"}, json={
        "order_key": str(uuid4()), "name": "ก", "phone": "0811111111", "pickup": True,
        "lines": [{"product_id": goods["id"], "quantity": "1", "unit_price": goods["price"]}]}), 201)
    assert db_session.get(ChatOrder, again["id"]).sender_id is None


def test_customers_see_their_own_orders_and_can_order_again(client, line_login, goods):
    mine, theirs = _sent(client, goods), _sent(client, goods, user=OTHER_USER)
    listed = _data(client.get(ORDERS, headers=_session()))["orders"]
    assert mine["id"] in [o["id"] for o in listed] and theirs["id"] not in [o["id"] for o in listed]
    assert listed[0]["again"] == [{"product_id": goods["id"], "unit_id": goods["units"][1]["unit_id"], "quantity": "2",
                                   "text": goods["product_name"], "unit": goods["units"][1]["unit_name"],
                                   "unit_price": "100.00"}]
    assert _data(client.get(ORDERS)) == {"signed_in": False, "channel": None, "name": None, "orders": []}


# --- the status page ----------------------------------------------------------------------

def test_the_status_page_follows_the_order(client, admin_headers, goods, db_session):
    chat = _sent(client, goods, user=None)
    url = f"{ORDERS}/{chat['token']}"
    seen = _data(client.get(url))
    assert seen["stage"] == "RECEIVED" and seen["amounts"] is None and seen["so_number"] is None
    assert [(x["quantity"], x["text"]) for x in seen["lines"]] == [("2", goods["product_name"])]
    for private in ("คุณตัวอย่าง", "081-111-1111", "99/9"):
        assert private not in client.get(url).text

    # the shop has only one carton to give, and adds the delivery
    order_id = _drafted(client, admin_headers, goods, chat, cartons=1, delivery_fee="60.00")
    assert _data(client.get(url))["stage"] == "RECEIVED", "a draft is not a promise"
    _data(client.post(f"{ORDER_PAGES}/{order_id}/confirm", headers=admin_headers))
    seen = _data(client.get(url))
    assert seen["stage"] == "PREPARING" and seen["lines"][0]["quantity"] == "1"
    assert seen["amounts"] == {"goods": "100.00", "delivery_fee": "60.00", "other": "0.00", "total": "160.00"}

    order = db_session.get(SalesOrder, order_id)
    for status, stage in (("READY_TO_SHIP", "READY"), ("COMPLETED", "SENT"), ("CANCELLED", "CANCELLED")):
        order.status, order.carrier, order.tracking_number = status, "ขนส่งตัวอย่าง", "TH0001"
        db_session.commit()
        seen = _data(client.get(url))
        assert seen["stage"] == stage and seen["tracking_number"] == ("TH0001" if stage == "SENT" else None)


def test_only_the_link_opens_an_order_and_not_forever(client, admin_headers, goods, db_session):
    chat, other = _sent(client, goods, user=None), _sent(client, goods, user=None)
    secret = chat["token"].split("-", 1)[1]
    for wrong in (str(chat["id"]), f"{other['id']}-{secret}", chat["token"][:-1] + "_", "x"):
        assert client.get(f"{ORDERS}/{wrong}").status_code == 404
    _data(client.post(f"{CHATS}/{chat['id']}/dismiss", headers=admin_headers))
    assert _data(client.get(f"{ORDERS}/{chat['token']}"))["stage"] == "CANCELLED"
    db_session.get(ChatOrder, chat["id"]).received_at = datetime.now(timezone.utc) - timedelta(days=91)
    db_session.commit()
    _refused(client.get(f"{ORDERS}/{chat['token']}"), "expired", 410)


# --- the delivery fee ---------------------------------------------------------------------

def test_the_delivery_fee_is_due_and_goes_on_the_invoice(client, admin_headers, goods):
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods), delivery_fee="60.00")
    order = _data(client.get(f"{ORDER_PAGES}/{order_id}", headers=admin_headers))
    assert (order["total_amount"], order["delivery_fee"], order["payment"]["amount_due"]) == (200.0, "60.00", "260.00")
    _data(client.post(f"{ORDER_PAGES}/{order_id}/ship-in-one-step", headers=admin_headers))
    invoice = _data(client.post(f"{API}/invoices", headers=admin_headers, json={"sales_order_id": order_id}), 201)
    assert [(i["item_type"], i["line_total"]) for i in invoice["items"]] == [("PRODUCT", "200.00"), ("SHIPPING", "60.00")]
    assert invoice["grand_total"] == "260.00"


@pytest.mark.parametrize("fee", ["0", "-1", "1.234", "x"])
def test_a_delivery_fee_is_an_amount(client, admin_headers, goods, fee):
    chat = _sent(client, goods, user=None)
    response = client.post(f"{CHATS}/{chat['id']}/sales-order", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "items": [_line(goods, 1)], "delivery_fee": fee})
    assert response.status_code == 422


def test_writing_a_draft_again_can_take_the_fee_off(client, admin_headers, goods):
    order_id = _drafted(client, admin_headers, goods, _sent(client, goods), delivery_fee="60.00")
    body = {"customer_id": _customer(client, admin_headers), "items": [_line(goods, 1)]}
    _data(client.put(f"{ORDER_PAGES}/{order_id}", headers=admin_headers, json=body))
    assert _data(client.get(f"{ORDER_PAGES}/{order_id}", headers=admin_headers))["delivery_fee"] is None


# --- telling the customer -----------------------------------------------------------------

def test_the_total_is_told_once(client, admin_headers, warehouse_headers, line, line_login, goods, db_session):  # noqa: F811
    chat = _sent(client, goods)
    order_id = _drafted(client, admin_headers, goods, chat, delivery_fee="60.00")
    assert _news(client, admin_headers, order_id)["total"] == {"kind": "total", "text": None, "buttons": [], "sent": [], "told": False}
    _refused(_tell(client, admin_headers, order_id), "nothing to tell")
    _data(client.post(f"{ORDER_PAGES}/{order_id}/confirm", headers=admin_headers))

    news = _news(client, warehouse_headers, order_id)
    assert news["recipient"] == "LINKED" and news["ready"] is True
    number = _data(client.get(f"{ORDER_PAGES}/{order_id}", headers=admin_headers))["so_number"]
    assert news["total"]["text"] == (
        f"ยืนยันออเดอร์ {number} แล้วครับ\nค่าสินค้า 200.00 บาท\nค่าส่ง 60.00 บาท\nยอดรวม 260.00 บาท\n\n"
        f"ดูออเดอร์และจ่ายเงิน: https://shop.example.com/shop?view=order&order={chat['token']}")
    assert _tell(client, warehouse_headers, order_id).status_code == 403
    for _ in range(3):
        assert _data(_tell(client, admin_headers, order_id))["news"][0]["told"] is True
    (row,) = _rows("total")
    assert row.payload["text"] == news["total"]["text"] and USER not in str(row.payload)
    assert db_session.query(AuditLog).filter_by(action="LINE_ORDER_MESSAGE", record_id=chat["id"]).count() == 1


def test_vat_on_top_of_the_prices_is_said(client, admin_headers, line, line_login, goods, monkeypatch):  # noqa: F811
    from app.services import quotation_service
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods))
    vat = {"vat_registered": True, "vat_rate": 7, "prices_include_vat": False}
    monkeypatch.setattr(quotation_service, "_vat_settings", lambda db: dict(vat))
    assert "ภาษีมูลค่าเพิ่ม 14.00 บาท\nยอดรวม 214.00 บาท" in _news(client, admin_headers, order_id)["total"]["text"]


def test_a_message_that_failed_can_be_sent_again(client, admin_headers, live, line_login, goods):  # noqa: F811
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods))
    _data(_tell(client, admin_headers, order_id))
    full = Transport((429, {"message": "You have reached your monthly limit."}))
    assert dispatcher.dispatch_due(TestingSessionLocal, line_transport=full) == {"DEAD": 2}, "that the order is in, too"
    total = _news(client, admin_headers, order_id)["total"]
    assert total["told"] is False and "quota" in total["sent"][0]["last_error"]
    _data(_tell(client, admin_headers, order_id))
    _data(_tell(client, admin_headers, order_id))
    assert [r.status for r in _rows("total")] == ["DEAD", "PENDING"]
    fine = Transport()
    assert dispatcher.dispatch_due(TestingSessionLocal, line_transport=fine) == {"SENT": 1}
    ((path, body, key),) = fine.calls
    assert path == "/v2/bot/message/push" and body["to"] == USER and "ยอดรวม 200.00" in body["messages"][0]["text"]
    assert key == str(_rows("total")[1].event_id)


def test_shipping_tells_the_customer_and_a_later_number_is_news(client, admin_headers, line, line_login, goods):  # noqa: F811
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods))
    _data(client.post(f"{ORDER_PAGES}/{order_id}/ship-in-one-step", headers=admin_headers))
    (row,) = _rows("shipped")
    assert row.payload["text"].startswith("ส่งของแล้วครับ") and "เลขพัสดุ" not in row.payload["text"]
    assert _news(client, admin_headers, order_id)["shipped"]["told"] is True
    _data(client.put(f"{ORDER_PAGES}/{order_id}/delivery", headers=admin_headers,
                     json={"carrier": "ขนส่งตัวอย่าง", "tracking_number": "TH0001"}))
    shipped = _news(client, admin_headers, order_id)["shipped"]
    assert shipped["told"] is False and "ขนส่ง ขนส่งตัวอย่าง\nเลขพัสดุ TH0001" in shipped["text"]
    _data(_tell(client, admin_headers, order_id, "shipped"))
    assert len(_rows("shipped")) == 2
    assert dispatcher.dispatch_due(TestingSessionLocal) == {"SIMULATED": 3}, "UAT calls nobody"


@pytest.mark.parametrize("case", ["off", "no address", "pickup", "nobody", "blocked"])
def test_shipping_goes_on_when_nobody_can_be_told(client, admin_headers, line, line_login, goods, db_session,  # noqa: F811
                                                  monkeypatch, case):
    chat = _sent(client, goods, user=None if case == "nobody" else USER,
                 **({"pickup": True, "address": None} if case == "pickup" else {}))
    order_id = _confirmed(client, admin_headers, goods, chat)
    if case == "off":
        monkeypatch.setattr(settings, "outbound_mode", "off")
    if case == "no address":
        monkeypatch.setattr(settings, "public_base_url", None)
    if case == "blocked":
        customer = db_session.get(Customer, db_session.get(SalesOrder, order_id).customer_id)
        customer.line_user_id, customer.line_unfollowed_at = USER, datetime.now(timezone.utc)
        db_session.commit()
    _data(client.post(f"{ORDER_PAGES}/{order_id}/ship-in-one-step", headers=admin_headers))
    assert _rows("shipped") == []
    news = _news(client, admin_headers, order_id)
    assert news["recipient"] == {"nobody": "NONE", "blocked": "BLOCKED"}.get(case, "LINKED")
    if case in ("off", "no address", "nobody", "blocked"):
        assert _tell(client, admin_headers, order_id, "shipped").status_code == 409


def test_the_linked_account_of_the_customer_is_told_when_the_order_has_none(client, admin_headers, line, goods, db_session):  # noqa: F811
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods, user=None))
    db_session.get(Customer, db_session.get(SalesOrder, order_id).customer_id).line_user_id = OTHER_USER
    db_session.commit()
    _data(_tell(client, admin_headers, order_id))
    with TestingSessionLocal() as db:
        assert line_order_service.build_push(db, _rows("total")[0].payload)[0] == OTHER_USER


def test_an_order_typed_in_by_the_shop_has_no_line_news(client, admin_headers, line, goods):  # noqa: F811
    order = _data(client.post(f"{ORDER_PAGES}/", headers=admin_headers, json={
        "customer_id": _customer(client, admin_headers), "items": [_line(goods, 1)]}))
    assert _news(client, admin_headers, order["sales_order_id"])["news"] == []
    _refused(_tell(client, admin_headers, order["sales_order_id"]), "did not come from")
    assert client.get(f"{ORDER_PAGES}/999999/line", headers=admin_headers).status_code == 404


@pytest.mark.parametrize("change, said", [
    ("UPDATE sales_orders SET status = 'CANCELLED' WHERE id = :o", "cancelled"),
    ("UPDATE chat_orders SET sender_id = NULL WHERE sales_order_id = :o", "no longer linked"),
    ("UPDATE customers SET line_user_id = (SELECT sender_id FROM chat_orders WHERE sales_order_id = :o), "
     "line_unfollowed_at = now() WHERE id = (SELECT customer_id FROM sales_orders WHERE id = :o)", "blocked"),
])
def test_a_queued_message_is_checked_again_when_it_goes_out(client, admin_headers, live, line_login, goods, change, said):  # noqa: F811
    order_id = _confirmed(client, admin_headers, goods, _sent(client, goods))
    _data(_tell(client, admin_headers, order_id))
    with TestingSessionLocal() as db:
        db.execute(text(change), {"o": order_id})
        db.commit()
    nobody = Transport()
    assert dispatcher.dispatch_due(TestingSessionLocal, line_transport=nobody) == {"CANCELLED": 2}, "that the order is in, too"
    assert nobody.calls == [] and said in _rows("total")[0].last_error


def test_a_message_of_a_vanished_order_is_not_sent():
    with TestingSessionLocal() as db, pytest.raises(line_order_service.line_service.CancelSend, match="no longer exists"):
        line_order_service.build_push(db, {"chat_order_id": 2_000_000_000})


# --- not enough goods ---------------------------------------------------------------------

def test_the_customer_is_asked_about_short_goods_once(client, admin_headers, warehouse_headers, line, line_login, goods):  # noqa: F811
    chat = _sent(client, goods)
    ask = f"{CHATS}/{chat['id']}/line-short"
    name, unit = goods["product_name"], goods["units"][1]["unit_name"]
    assert client.post(ask, headers=warehouse_headers, json={"lines": [{"position": 0}]}).status_code == 403
    for _ in range(2):
        asked = _data(client.post(ask, headers=admin_headers, json={"lines": [{"position": 0, "left": "1"}]}))
    assert asked["recipient"] == "LINKED" and len(asked["sent"]) == 1
    assert asked["sent"][0]["text"] == (
        f"ออเดอร์เลขที่ {chat['id']} มีของไม่พอครับ\n• {name} สั่ง 2 {unit} เหลือ 1 {unit}\n\n"
        "ต้องการรับเท่าที่มี เปลี่ยนสินค้า หรือตัดรายการนี้ออก ตอบในแชตนี้ได้เลยครับ")
    for left, words in (("0", "หมด"), (None, "เหลือไม่พอ")):
        asked = _data(client.post(ask, headers=admin_headers, json={"lines": [{"position": 0, "left": left}]}))
        assert f"สั่ง 2 {unit} {words}\n" in asked["sent"][0]["text"]
    _refused(client.post(ask, headers=admin_headers, json={"lines": [{"position": 7}]}), "not in this order", 422)
    for wrong in ([], [{"position": 0}, {"position": 0}], [{"position": 0, "left": "-1"}]):
        assert client.post(ask, headers=admin_headers, json={"lines": wrong}).status_code == 422
    _data(client.post(f"{CHATS}/{chat['id']}/dismiss", headers=admin_headers))
    _refused(client.post(ask, headers=admin_headers, json={"lines": [{"position": 0}]}), "already handled")
    assert client.post(f"{CHATS}/999999/line-short", headers=admin_headers, json={"lines": [{"position": 0}]}).status_code == 404
    assert client.get(f"{CHATS}/999999/line", headers=admin_headers).status_code == 404


# --- the migration ------------------------------------------------------------------------

def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zf1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO sales_orders (id, so_number, status) VALUES (1, 'SO-1', 'DRAFT')"))
        connection.execute(text("INSERT INTO outbox_messages (channel, event_type, event_id, payload) SELECT 'line', "
                                "'line.reply', gen_random_uuid(), '{}' FROM generate_series(1, 3)"))
    _move(migration_engine, "zg1a00000001")
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT delivery_fee FROM sales_orders")).scalar() is None
        connection.execute(text("UPDATE sales_orders SET delivery_fee = 60"))
    with pytest.raises(Exception, match="restore a backup"):
        _move(migration_engine, "zf1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("UPDATE sales_orders SET delivery_fee = NULL"))
    _move(migration_engine, "zf1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
