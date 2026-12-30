"""Facebook Messenger: what the Page hears and answers, who orders from there, and what they are told."""
import json
import re
from datetime import datetime, timedelta, timezone
from itertools import count
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest
from alembic import command
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from app import messenger_setup
from app.core.config import settings
from app.models import AuditLog, ChatOrder, Customer, MessengerContact, OutboxMessage, PaymentNotice
from app.services import line_login_service as login
from app.services import messenger_api, messenger_service, outbox_dispatcher as dispatcher
from tests.conftest import TestingSessionLocal
from tests.test_chat_orders import CHATS, _hand_in, key  # noqa: F401
from tests.test_general_ledger_migration import _move, _objects
from tests.test_line_buyers import _name, _order, _saved, _seen, walk_in  # noqa: F401
from tests.test_line_oa import _code, clean_outbox, line  # noqa: F401
from tests.test_line_orders import (  # noqa: F401
    ORDER_PAGES, USER, _confirmed, _news, _sent, _session, _tell, goods, line_login, nobody_is_linked,
)
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_payment_notices import BILLS, NOTICES, PAY, _day, _do, _new_slip, no_notices  # noqa: F401
from tests.test_phase9_config import _settings
from tests.test_product_units import API, _customer, _data, _refused
from tests.test_shop import ORDERS, SHOP

WEBHOOK = f"{API}/messenger/webhook"
OPEN = f"{API}/public/messenger-login"
LINK = f"{API}/integrations/messenger/customers"
PAGE, SECRET, VERIFY = "112233445566", "meta-app-secret-for-tests", "a word of our own"
_people = count(int(datetime.now(timezone.utc).timestamp()) * 1000)
_messages = count(1)


@pytest.fixture
def messenger(monkeypatch):
    """A server with the Page set up, sending in simulate mode."""
    for name, value in {"messenger_page_id": PAGE, "messenger_page_access_token": "page-token-for-tests",
                        "messenger_app_secret": SECRET, "messenger_verify_token": VERIFY,
                        "public_base_url": "https://shop.example.com", "outbound_mode": "simulate"}.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def person(messenger) -> str:
    """Somebody who never wrote to the Page before."""
    return str(next(_people))


@pytest.fixture
def chatting(client, person) -> str:
    """Somebody who has just pressed a button in the chat."""
    _hear(client, _pressed(person, "IMS_STAFF"))
    _wipe()
    return person


class Meta:
    """Stands in for the Graph API: records each call and answers with ``answers`` in turn."""

    def __init__(self, *answers, name=None):
        self.calls, self.answers, self.name = [], list(answers) or [(200, {"recipient_id": "1", "message_id": "m1"})], name

    def __call__(self, method, path, body=None):
        self.calls.append((method, path, body))
        if method == "GET":
            return (200, {"name": self.name, "id": "1"}) if self.name else (400, {"error": {"code": 10, "message": "no permission"}})
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def posted(self) -> list[dict]:
        return [body for method, _, body in self.calls if method == "POST"]


def _wipe() -> None:
    with TestingSessionLocal() as db:
        db.execute(text("DELETE FROM outbox_messages"))
        db.commit()


def _event(user, **what) -> dict:
    return {"sender": {"id": user}, "recipient": {"id": PAGE}, "timestamp": int(datetime.now(timezone.utc).timestamp() * 1000), **what}


def _pressed(user, payload, **more) -> dict:
    return _event(user, postback={"mid": f"m_{next(_messages)}", "title": "x", "payload": payload, **more})


def _wrote(user, words, **more) -> dict:
    return _event(user, message={"mid": f"m_{next(_messages)}", "text": words, **more})


def _post(client, *events, page=PAGE, secret=SECRET, **changed):
    # Meta signs the body as it writes it, with every Thai letter escaped
    raw = json.dumps({"object": "page", "entry": [{"id": page, "time": 1, "messaging": list(events)}], **changed}).encode()
    return client.post(WEBHOOK, content=raw, headers={"X-Hub-Signature-256": messenger_service.signature_of(raw, secret)})


def _hear(client, *events) -> dict:
    return _data(_post(client, *events))


def _dispatch(meta=None, now=None, mode="live") -> dict:
    return dispatcher.dispatch_due(TestingSessionLocal, mode=mode, messenger_transport=meta, now=now,
                                   sender=lambda m: pytest.fail("no webhook expected"),
                                   line_transport=lambda *a: pytest.fail("nothing for LINE expected"))


def _answer(client, event) -> dict:
    """What the chat says to one event."""
    _hear(client, event)
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1}
    (body,) = meta.posted
    assert body["recipient"] == {"id": event["sender"]["id"]} and body["messaging_type"] == "RESPONSE"
    return body["message"]


def _said(message) -> tuple[str, list]:
    """The words and the buttons of a message with buttons."""
    assert message["attachment"]["type"] == "template"
    payload = message["attachment"]["payload"]
    assert payload["template_type"] == "button" and len(payload["text"]) <= 640 and 1 <= len(payload["buttons"]) <= 3
    assert all(len(b["title"]) <= 20 for b in payload["buttons"])
    return payload["text"], [b.get("payload") or b["url"] for b in payload["buttons"]]


def _way_in(client, user, view=None) -> dict:
    """The header of a page opened from the person's own button."""
    query = parse_qs(urlsplit(messenger_service.open_url(messenger_service.Account("FACEBOOK", user), view)).query)
    return {"X-Shop-Session": _data(client.post(OPEN, json={"key": query["key"][0]}))["session"]}


def _buys(client, product, user, code=201, **fields) -> dict:
    body = {"order_key": str(uuid4()), "name": "คุณตัวอย่าง", "phone": "081-111-1111", "address": "99/9 ถนนตัวอย่าง",
            "note": None, "lines": [{"product_id": product["id"], "unit_id": product["units"][1]["unit_id"],
                                     "quantity": "2", "unit_price": "100.00"}], **fields}
    return _data(client.post(ORDERS, json=body, headers=_way_in(client, user)), code)


def _rows(event="messenger.order") -> list[OutboxMessage]:
    with TestingSessionLocal() as db:
        return list(db.scalars(select(OutboxMessage).where(OutboxMessage.event_type == event).order_by(OutboxMessage.id)))


def _last_wrote(user, ago: timedelta) -> None:
    with TestingSessionLocal() as db:
        db.execute(update(MessengerContact).where(MessengerContact.user_id == user)
                   .values(last_message_at=datetime.now(timezone.utc) - ago))
        db.commit()


# --- settings -----------------------------------------------------------------------------

def test_all_messenger_settings_or_none_in_production():
    prod = {"env": "production", "cors_origins": "https://app.example.com"}
    four = {"messenger_page_id": PAGE, "messenger_page_access_token": "t", "messenger_app_secret": "s", "messenger_verify_token": "v"}
    for missing in four:
        with pytest.raises(ValueError, match="MESSENGER_PAGE_ACCESS_TOKEN"):
            _settings(**prod, public_base_url="https://shop.example.com", **{**four, missing: " "})
    assert _settings(**prod, public_base_url="https://shop.example.com", **four).messenger_configured is True
    assert _settings(messenger_page_id=" ").messenger_page_id is None
    with pytest.raises(ValueError, match="number of the Facebook Page"):
        _settings(messenger_page_id="my-shop")


def test_the_status_tells_no_secret(client, admin_headers, warehouse_headers, messenger):
    answer = client.get(f"{API}/integrations/status", headers=admin_headers)
    assert _data(answer)["messenger"] == {
        "mode": "simulate", "configured": True, "page_id": PAGE, "templates_approved": False,
        "webhook_url": "https://shop.example.com/api/messenger/webhook"}
    for secret in (SECRET, VERIFY, "page-token-for-tests"):
        assert secret not in answer.text
    assert client.delete(f"{LINK}/1/link", headers=warehouse_headers).status_code == 403


# --- the webhook --------------------------------------------------------------------------

def test_meta_checks_the_address_with_our_word(client, messenger, monkeypatch):
    asked = {"hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "1158201444"}
    answer = client.get(WEBHOOK, params=asked)
    assert (answer.status_code, answer.text) == (200, "1158201444") and answer.headers["content-type"].startswith("text/plain")
    for wrong, code in (({"hub.verify_token": "x"}, 403), ({"hub.mode": "x"}, 403), ({"hub.challenge": "<b>"}, 400)):
        assert client.get(WEBHOOK, params={**asked, **wrong}).status_code == code
    assert client.get(WEBHOOK).status_code == 403
    monkeypatch.setattr(settings, "messenger_verify_token", None)
    assert client.get(WEBHOOK, params=asked).status_code == 404


def test_only_meta_is_heard(client, person):
    raw = json.dumps({"object": "page", "entry": []}).encode()
    for signature in (None, "", "sha256=00", messenger_service.signature_of(raw, "another secret"),
                      messenger_service.signature_of(raw + b" ", SECRET)):
        _refused(client.post(WEBHOOK, content=raw, headers={"X-Hub-Signature-256": signature} if signature is not None else {}),
                 "Invalid Meta signature", 401)
    for body, code in ((b"{", 400), (b"[]", 400), (b'{"object":"user","entry":[]}', 400), (b"x" * (256 * 1024 + 1), 413)):
        headers = {"X-Hub-Signature-256": messenger_service.signature_of(body, SECRET)}
        assert client.post(WEBHOOK, content=body, headers=headers).status_code == code
    assert _data(_post(client, _wrote(person, "ราคาเท่าไหร่"))) == {"message": 1}


def test_what_is_not_from_a_customer_is_left_alone(client, person):
    events = [
        _wrote(PAGE, "the Page's own words", is_echo=True), _wrote(person, "echo", is_echo=True), _wrote("U123", "x"),
        _event(person, read={"watermark": 1}), _event(person, delivery={"mids": []}), {"sender": "x", "message": 5}, {}, "x",
    ]
    assert _hear(client, *events) == {}
    assert _data(_post(client, _pressed(person, "IMS_ORDER"), page="999")) == {}, "another Page"
    assert _data(_post(client, entry=["x", {"id": PAGE}, {"id": PAGE, "messaging": None}])) == {}
    with TestingSessionLocal() as db:
        assert db.scalar(select(MessengerContact.id).where(MessengerContact.user_id == person)) is None


def test_the_same_event_again_is_answered_once(client, person):
    event = _pressed(person, "IMS_ORDER")
    assert [_hear(client, event) for _ in range(3)] == [{"IMS_ORDER": 1}] * 3
    assert len(_rows("messenger.reply")) == 1 and person not in str(_rows("messenger.reply")[0].payload)
    _hear(client, _pressed(person, "IMS_ORDER"))
    assert len(_rows("messenger.reply")) == 2, "pressing again is something new"


def test_the_window_never_moves_back(client, person):
    """Meta may send an old event after a newer one, and a clock may be wrong."""
    _hear(client, _wrote(person, "ใหม่"))
    with TestingSessionLocal() as db:
        newest = db.scalar(select(MessengerContact.last_message_at).where(MessengerContact.user_id == person))
    _hear(client, {**_wrote(person, "เก่า"), "timestamp": 1_700_000_000_000})
    _hear(client, {**_wrote(person, "จากอนาคต"), "timestamp": int((datetime.now(timezone.utc) + timedelta(days=9)).timestamp() * 1000)})
    with TestingSessionLocal() as db:
        now = db.scalar(select(MessengerContact.last_message_at).where(MessengerContact.user_id == person))
    assert newest <= now <= datetime.now(timezone.utc)


# --- what the chat answers ----------------------------------------------------------------

def test_the_first_hello_and_the_menu(client, person):
    words, buttons = _said(_answer(client, _pressed(person, "IMS_START")))
    assert words.startswith("สวัสดีครับ") and buttons == ["IMS_ORDER", "IMS_MY_ORDERS", "IMS_STAFF"]
    words, (url,) = _said(_answer(client, _pressed(person, "IMS_ORDER")))
    assert url.startswith("https://shop.example.com/api/public/messenger-login?key=")
    words, buttons = _said(_answer(client, _pressed(person, "IMS_MY_ORDERS")))
    assert "ยังไม่มีออเดอร์" in words and buttons == ["IMS_ORDER"]
    words, buttons = _said(_answer(client, _pressed(person, "IMS_PAY")))
    assert "ไม่มียอดที่ต้องชำระ" in words and buttons == ["IMS_MY_ORDERS"]
    assert "พนักงานจะตอบ" in _answer(client, _pressed(person, "IMS_STAFF"))["text"]


def test_coming_from_the_order_page_gets_the_way_back_in(client, person):
    """m.me/{page}?ref=order, for somebody new (with Get Started) and for a chat that is there already."""
    assert _data(client.get(SHOP))["messenger"] == f"https://m.me/{PAGE}?ref=order"
    for event in (_pressed(person, "IMS_START", referral={"ref": "order", "source": "SHORTLINK"}),
                  _event(person, referral={"ref": "order", "source": "SHORTLINK", "type": "OPEN_THREAD"})):
        assert "/api/public/messenger-login?key=" in _said(_answer(client, event))[1][0]
    _wipe()
    assert _hear(client, _pressed(person, "SOMETHING_ELSE"), _wrote(person, "สวัสดีครับ มีน้ำไหม")) == {"message": 2}
    assert _rows("messenger.reply") == [], "what people write is for the staff"


def test_a_late_answer_is_not_sent(client, person):
    _hear(client, _pressed(person, "IMS_ORDER"))
    meta = Meta()
    assert _dispatch(meta, now=datetime.now(timezone.utc) + timedelta(minutes=16)) == {"CANCELLED": 1} and meta.calls == []


def test_nothing_is_said_where_sending_is_off(client, person, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "off")
    assert _hear(client, _pressed(person, "IMS_START")) == {"IMS_START": 1} and _rows("messenger.reply") == []


@pytest.mark.parametrize("name, kept", [("Som Tam 🔥", "Som Tam 🔥"), ("ก" * 200, "ก" * 100), (None, None), (7, None)])
def test_the_name_is_read_once_when_meta_tells_it(client, person, name, kept):
    meta = Meta(name=name)
    for _ in range(2):
        _hear(client, _pressed(person, "IMS_STAFF"))
        assert _dispatch(meta) == {"SENT": 1}, "with or without a name the answer goes out"
    assert [path for method, path, _ in meta.calls if method == "GET"] == [f"/{person}?fields=name,first_name,last_name"] * (1 if kept else 2)
    with TestingSessionLocal() as db:
        assert db.scalar(select(MessengerContact.name).where(MessengerContact.user_id == person)) == kept


# --- the way into the order page ----------------------------------------------------------

def test_only_the_persons_own_button_opens_the_page_as_them(client, chatting, line_login, monkeypatch):  # noqa: F811
    seconds = 60
    good = login._signed("ims-messenger-open", chatting, seconds)
    stranger = login._signed("ims-messenger-open", str(next(_people)), seconds)
    for bad in ("x", login._signed("ims-messenger-open", chatting, -1), login._signed("ims-messenger-session", chatting, seconds),
                login._signed("ims-line-session", chatting, seconds), good[:-1] + ("0" if good[-1] != "0" else "1"), stranger):
        _refused(client.post(OPEN, json={"key": bad}), "expired", 410)
    session = _data(client.post(OPEN, json={"key": good}))
    assert session["seconds"] == 12 * 3600
    mine = _data(client.get(ORDERS, headers={"X-Shop-Session": session["session"]}))
    assert mine == {"signed_in": True, "channel": "FACEBOOK", "name": None, "orders": []}
    assert _data(client.get(ORDERS, headers={"X-Shop-Session": good}))["signed_in"] is False, "the address itself is no session"
    assert _data(client.get(ORDERS, headers=_session()))["channel"] == "LINE"
    monkeypatch.setattr(settings, "messenger_app_secret", None)
    assert _data(client.get(ORDERS, headers={"X-Shop-Session": session["session"]}))["signed_in"] is False
    _refused(client.post(OPEN, json={"key": good}), "not set up", 404)


def test_the_page_says_whose_name_it_orders_in(client, chatting, db_session):
    db_session.execute(update(MessengerContact).where(MessengerContact.user_id == chatting).values(name="Som Tam"))
    db_session.commit()
    assert _data(client.get(ORDERS, headers=_way_in(client, chatting)))["name"] == "Som Tam"


# --- an order from Messenger --------------------------------------------------------------

def test_an_order_from_messenger_is_known_and_answered(client, admin_headers, chatting, goods, db_session):  # noqa: F811
    key_ = str(uuid4())
    chat = _buys(client, goods, chatting, order_key=key_)
    assert _buys(client, goods, chatting, code=200, order_key=key_)["id"] == chat["id"]
    row = db_session.get(ChatOrder, chat["id"])
    assert (row.channel, row.sender_id, row.source, row.line_name) == ("FACEBOOK", chatting, "Messenger order page", None)
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1}
    assert meta.posted[0]["messaging_type"] == "UPDATE"
    words, (url,) = _said(meta.posted[0]["message"])
    assert words.startswith(f"ได้รับออเดอร์เลขที่ {chat['id']} แล้วครับ\n• {goods['product_name']} 2") and "ยังไม่ต้องโอนตอนนี้ครับ" in words
    assert "99/9" not in words, "somebody may have passed their way in on"
    assert url == f"https://shop.example.com/shop?view=order&order={chat['token']}"

    seen = _seen(client, admin_headers, chat)
    assert (seen["messenger_account"], seen["line_account"], seen["messenger_name"]) == (True, False, None)
    listed = _data(client.get(ORDERS, headers=_way_in(client, chatting)))["orders"]
    assert [o["id"] for o in listed] == [chat["id"]]
    words, buttons = _said(_answer(client, _pressed(chatting, "IMS_MY_ORDERS")))
    assert f"เลขที่ {chat['id']}\nร้านกำลังเช็กของ" in words and buttons == [url]


def test_signing_in_between_two_tries_is_still_one_order(client, chatting, goods):  # noqa: F811
    key_ = str(uuid4())
    first = _sent(client, goods, user=None, order_key=key_)
    assert _buys(client, goods, chatting, code=200, order_key=key_)["id"] == first["id"]


def test_a_long_order_fits_above_its_button(client, chatting, goods, db_session):  # noqa: F811
    from app.services import line_order_service
    chat = db_session.get(ChatOrder, _buys(client, goods, chatting)["id"])
    chat.lines = [{**chat.lines[0], "text": "ก" * 255, "quantity": "9999999.999"}] * 50
    said = line_order_service._received_news(chat, "FACEBOOK").text
    assert len(said) <= 640 and said.count("•") == 1 and "และอีก 49 รายการ" in said


def test_the_total_with_a_way_to_pay_and_the_parcel(client, admin_headers, chatting, goods, db_session):  # noqa: F811
    chat = _buys(client, goods, chatting)
    order_id = _confirmed(client, admin_headers, goods, chat, sales_channel="FACEBOOK", delivery_fee="60.00")
    news = _news(client, admin_headers, order_id)
    assert (news["channel"], news["recipient"], news["ready"]) == ("FACEBOOK", "LINKED", True)
    left = datetime.fromisoformat(news["until"]) - datetime.now(timezone.utc)
    assert timedelta(hours=23) < left < timedelta(hours=24)
    _wipe()
    for _ in range(2):
        assert _data(_tell(client, admin_headers, order_id))["news"][0]["told"] is True
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1}
    words, buttons = _said(meta.posted[0]["message"])
    assert words == news["total"]["text"] and words.endswith("ยอดรวม 260.00 บาท")
    page = f"https://shop.example.com/shop?view={{}}&order={chat['token']}"
    assert buttons == [page.format("pay"), page.format("order")]
    assert db_session.query(AuditLog).filter_by(action="FACEBOOK_ORDER_MESSAGE", record_id=chat["id"]).count() == 1
    words, buttons = _said(_answer(client, _pressed(chatting, "IMS_PAY")))
    assert "260.00 บาท" in words and buttons == [page.format("pay")]

    _data(client.post(f"{ORDER_PAGES}/{order_id}/ship-in-one-step", headers=admin_headers))
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1} and _said(meta.posted[0]["message"])[0].startswith("ส่งของแล้วครับ ออเดอร์")


# --- the 24 hours -------------------------------------------------------------------------

def test_after_a_day_only_the_approved_words_go(client, admin_headers, chatting, goods, monkeypatch):  # noqa: F811
    chat = _buys(client, goods, chatting)
    order_id = _confirmed(client, admin_headers, goods, chat, sales_channel="FACEBOOK", delivery_fee="60.00")
    _wipe()
    _last_wrote(chatting, timedelta(hours=24))
    news = _news(client, admin_headers, order_id)
    assert news["recipient"] == "LATE" and datetime.fromisoformat(news["until"]) < datetime.now(timezone.utc)
    _refused(_tell(client, admin_headers, order_id), "More than 24 hours")
    _data(client.post(f"{ORDER_PAGES}/{order_id}/ship-in-one-step", headers=admin_headers))
    assert _rows() == [], "the shipment goes on without a message"

    monkeypatch.setattr(settings, "messenger_templates_approved", True)
    news = _news(client, admin_headers, order_id)
    assert news["recipient"] == "LINKED" and news["shipped"]["text"].startswith("อัปเดตคำสั่งซื้อ\nออเดอร์ SO")
    _data(_tell(client, admin_headers, order_id, "shipped"))
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1}
    (body,) = meta.posted
    template = body["message"]["template"]
    assert body["messaging_type"] == "UTILITY" and (template["name"], template["language"]) == ("ims_order_shipped", {"code": "th"})
    words, button = template["components"]
    assert [p["text"] for p in words["parameters"]][1:] == ["-", "-"]
    assert button == {"type": "buttons", "parameters": [{"type": "URL", "url": chat["token"]}]}


def test_the_day_can_pass_while_a_message_waits(client, admin_headers, chatting, goods, monkeypatch):  # noqa: F811
    _buys(client, goods, chatting)
    later = datetime.now(timezone.utc) + timedelta(hours=24)
    meta = Meta()
    assert _dispatch(meta, now=later) == {"CANCELLED": 1} and meta.calls == []
    assert "MESSENGER_TEMPLATES_APPROVED" in _rows()[0].last_error

    _wipe()
    _hear(client, _wrote(chatting, "ขอบคุณครับ"))
    _buys(client, goods, chatting)
    monkeypatch.setattr(settings, "messenger_templates_approved", True)
    assert _dispatch(meta, now=later) == {"SENT": 1}
    assert meta.posted[0]["message"]["template"]["name"] == "ims_order_received"


def test_a_question_waits_for_a_person_after_the_day(client, admin_headers, chatting, goods, monkeypatch):  # noqa: F811
    monkeypatch.setattr(settings, "messenger_templates_approved", True)  # there is no template for a question
    chat = _buys(client, goods, chatting)
    seen, short, asked = f"{CHATS}/{chat['id']}/line", f"{CHATS}/{chat['id']}/line-short", {"lines": [{"position": 0, "left": "1"}]}
    assert _data(client.get(seen, headers=admin_headers))["recipient"] == "LINKED"
    _last_wrote(chatting, timedelta(hours=24))
    assert _data(client.get(seen, headers=admin_headers))["recipient"] == "LATE"
    _refused(client.post(short, headers=admin_headers, json=asked), "Page's inbox")
    _hear(client, _wrote(chatting, "ว่าไงครับ"))
    _wipe()
    _data(client.post(short, headers=admin_headers, json=asked))
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1} and "มีของไม่พอครับ" in meta.posted[0]["message"]["text"]


# --- what Meta answers --------------------------------------------------------------------

def _error(code, subcode=None, **more) -> dict:
    return {"error": {"message": "of Meta", "code": code, "error_subcode": subcode, **more}}


@pytest.mark.parametrize("answer, outcome, words", [
    ((400, _error(190)), "DEAD", "MESSENGER_PAGE_ACCESS_TOKEN"), ((400, _error(551, 1545041)), "DEAD", "24 hours"),
    ((400, _error(551)), "DEAD", "blocked the Page"), ((400, _error(100)), "DEAD", "Meta error 100: of Meta"),
    ((403, {}), "DEAD", "Meta error 403"), ((400, _error(613)), "RETRY", "busy"), ((500, {}), "RETRY", "busy"),
    ((400, _error(100, is_transient=True)), "RETRY", "busy"), ((429, {}), "RETRY", "busy"),
    (httpx.ReadTimeout("x"), "RETRY", "No answer from Meta"), (httpx.ConnectError("x"), "RETRY", "ConnectError"),
])
def test_what_meta_answers_decides(client, person, answer, outcome, words):
    _hear(client, _pressed(person, "IMS_STAFF"))
    result = _dispatch(Meta(answer))
    (row,) = _rows("messenger.reply")
    assert row.status == ("DEAD" if outcome == "DEAD" else "PENDING"), result
    assert words in row.last_error and "page-token" not in row.last_error


def test_simulate_calls_nobody_and_an_unset_server_says_so(client, person, monkeypatch):
    _hear(client, _pressed(person, "IMS_STAFF"))
    meta = Meta()
    assert _dispatch(meta, mode="simulate") == {"SIMULATED": 1} and meta.calls == []
    _hear(client, _pressed(person, "IMS_STAFF"))
    monkeypatch.setattr(settings, "messenger_page_access_token", None)
    assert _dispatch(meta) == {"DEAD": 1} and meta.calls == []


def test_the_token_is_in_no_address(monkeypatch, messenger):
    seen = []

    def answer(request):
        seen.append(request)
        return httpx.Response(200, text="not JSON")

    real = httpx.Client
    monkeypatch.setattr(messenger_api.httpx, "Client", lambda **kw: real(**kw, transport=httpx.MockTransport(answer)))
    assert messenger_api.http_transport("POST", f"/{PAGE}/messages", {"a": 1}) == (200, {})
    assert str(seen[0].url) == f"https://graph.facebook.com/v26.0/{PAGE}/messages"
    assert seen[0].headers["authorization"] == "Bearer page-token-for-tests"


# --- whose account it is ------------------------------------------------------------------

def test_the_shops_code_links_a_facebook_account(client, admin_headers, chatting, line, db_session):  # noqa: F811
    customer = _saved(db_session)
    words, buttons = _said(_answer(client, _wrote(chatting, _code(client, admin_headers, customer.id).lower())))
    assert "ผูกบัญชี Facebook" in words and buttons == ["IMS_PAY"]
    db_session.refresh(customer)
    assert (customer.messenger_user_id, customer.line_user_id) == (chatting, None)
    seen = client.get(f"{API}/customers/{customer.id}", headers=admin_headers)
    assert _data(seen)["messenger_status"] == "LINKED" and chatting not in seen.text
    view = _data(client.get(f"{API}/integrations/line/customers/{customer.id}", headers=admin_headers))
    assert view["messenger"]["status"] == "LINKED" and view["status"] == "NONE"
    assert "รหัสไม่ถูกต้อง" in _answer(client, _wrote(chatting, "IMS-2222-2222"))["text"]

    assert _data(client.get(BILLS, headers=_way_in(client, chatting)))["linked"] is True
    _data(client.delete(f"{LINK}/{customer.id}/link", headers=admin_headers))
    assert _data(client.get(BILLS, headers=_way_in(client, chatting)))["linked"] is False
    assert db_session.query(AuditLog).filter_by(action="FACEBOOK_UNLINK", record_id=customer.id).count() == 1


def test_a_new_customer_with_the_draft_keeps_the_facebook_account(client, admin_headers, chatting, goods, db_session):  # noqa: F811
    db_session.execute(update(MessengerContact).where(MessengerContact.user_id == chatting).values(name=f"Som {chatting}"))
    db_session.commit()
    chat = _buys(client, goods, chatting)
    found = _data(client.get(CHATS, headers=admin_headers, params={"search": f"som {chatting}"}))
    assert [o["messenger_name"] for o in found["items"]] == [f"Som {chatting}"]
    new = {"customer_name": _name(), "phone": "081-111-1111"}
    _refused(_order(client, admin_headers, chat, goods, new_customer=new, link_line=True), "did not come from a LINE account")
    _data(_order(client, admin_headers, chat, goods, new_customer=new, link_messenger=True), 201)
    customer = db_session.scalar(select(Customer).where(Customer.customer_name == new["customer_name"]))
    assert (customer.messenger_user_id, customer.line_user_id) == (chatting, None)
    guess = _seen(client, admin_headers, _buys(client, goods, chatting))["customer"]
    assert (guess["id"], guess["why"], guess["messenger_status"]) == (customer.id, "FACEBOOK", "LINKED")


def test_only_somebody_our_page_heard_from_counts(client, admin_headers, key, messenger, goods, line_login):  # noqa: F811
    """Another program may hand in any number as the sender."""
    chat = _data(_hand_in(client, key, channel="FACEBOOK", sender_id=str(next(_people))), 201)
    assert _seen(client, admin_headers, chat)["messenger_account"] is False
    _refused(_order(client, admin_headers, chat, goods, customer_id=_customer(client, admin_headers), link_messenger=True),
             "did not come from a Facebook account")
    chat = _sent(client, goods)
    _refused(_order(client, admin_headers, chat, goods, customer_id=_customer(client, admin_headers), link_messenger=True),
             "did not come from a Facebook account")


def test_the_walk_in_customer_is_never_linked_to_facebook(client, admin_headers, chatting, goods, walk_in):  # noqa: F811
    chat = _buys(client, goods, chatting)
    _refused(_order(client, admin_headers, chat, goods, customer_id=walk_in.id, link_messenger=True), "stands for everybody")
    with TestingSessionLocal() as db, pytest.raises(IntegrityError, match="ck_customers_walk_in_not_linked"):
        db.execute(update(Customer).where(Customer.id == walk_in.id).values(messenger_user_id=chatting))


# --- paying -------------------------------------------------------------------------------

def test_a_slip_from_messenger_is_answered_there(client, admin_headers, chatting, goods, db_session):  # noqa: F811
    chat = _buys(client, goods, chatting)
    _confirmed(client, admin_headers, goods, chat, sales_channel="FACEBOOK")
    _wipe()
    notice = _data(client.post(PAY, headers=_way_in(client, chatting), files={"file": ("slip.png", _new_slip(), "image/png")},
                               data={"amount": "200.00", "paid_on": str(_day()), "order": chat["token"]}), 201)["id"]
    kept = db_session.get(PaymentNotice, notice)
    assert (kept.messenger_user_id, kept.line_user_id) == (chatting, None)
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1} and "ได้รับสลิปแล้วครับ 200.00 บาท" in json.dumps(meta.posted[0], ensure_ascii=False)
    seen = client.get(f"{NOTICES}/{notice}", headers=admin_headers)
    assert (_data(seen)["recipient"], _data(seen)["recipient_channel"]) == ("LINKED", "FACEBOOK") and chatting not in seen.text
    _data(_do(client, admin_headers, notice, "refuse", reason="ยังไม่พบยอดนี้"))
    meta = Meta()
    assert _dispatch(meta) == {"SENT": 1} and "ยังไม่พบยอดนี้" in json.dumps(meta.posted[0], ensure_ascii=False)


# --- setting the Page up ------------------------------------------------------------------

def test_templates_are_what_meta_accepts(messenger):
    """Limits as Meta's documentation gives them: 1,024 characters, values numbered from 1 with an example each,
    none of them first or last."""
    asked = messenger_api.template_requests()
    assert len({r["name"] for r in asked}) == len(messenger_api.TEMPLATES) == 6
    for request in asked:
        assert re.fullmatch(r"[a-z0-9_]{1,512}", request["name"]) and request["category"] == "UTILITY"
        words = request["components"][0]
        numbers = re.findall(r"\{\{(\d)\}\}", words["text"])
        assert numbers == [str(n + 1) for n in range(len(words["example"]["body_text"][0]))]
        assert len(words["text"]) <= 1024 and not words["text"].startswith("{{") and not words["text"].endswith("}}")
        for part in request["components"][1:]:
            (button,) = part["buttons"]
            assert len(button["text"]) <= 20 and button["url"] == "https://shop.example.com/shop?view=order&order={{1}}"
    menu = messenger_setup.PROFILE["persistent_menu"][0]["call_to_actions"]
    assert len(menu) == 4 and all(len(item["title"]) <= 20 for item in menu) and len(messenger_setup.GREETING) <= 160


class Page:
    """The settings side of the Graph API, remembering the templates."""

    def __init__(self, refuse=None, **states):
        self.calls, self.states, self.refuse = [], states, refuse

    def __call__(self, method, path, body=None):
        self.calls.append((method, path, body))
        if self.refuse and self.refuse in path:
            return 400, _error(200)
        if method == "GET":
            name = path.split("name=")[1]
            return 200, {"data": [{"name": name, "status": self.states[name]}] if name in self.states else []}
        if path.endswith("message_templates"):
            self.states[body["name"]] = "PENDING"
        return 200, {"success": True}


def test_setting_the_page_up_twice_asks_for_each_template_once(messenger):
    page, said = Page(ims_order_total="APPROVED"), []
    assert set(messenger_setup.set_up(page, say=said.append).values()) == {"APPROVED", "PENDING"}
    messenger_setup.set_up(page, say=said.append)
    posts = [(path, body) for method, path, body in page.calls if method == "POST"]
    assert [path for path, _ in posts].count(f"/{PAGE}/message_templates") == 5
    assert posts[1][0] == f"/{PAGE}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,messaging_referrals"
    assert said[-1].startswith("Leave MESSENGER_TEMPLATES_APPROVED off")
    page = Page(**dict.fromkeys(messenger_api.TEMPLATES, "APPROVED"))
    messenger_setup.set_up(page, check=True, say=said.append)
    assert said[-1] == "MESSENGER_TEMPLATES_APPROVED may be true" and all(method == "GET" for method, _, _ in page.calls)
    assert not any(secret in " ".join(said) for secret in (SECRET, VERIFY, "page-token"))


def test_what_meta_refuses_in_the_setup_is_said(messenger, monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["messenger_setup"])
    monkeypatch.setattr(messenger_setup, "http_transport", Page(refuse="subscribed_apps"))
    assert messenger_setup.main() == 1 and "Meta refused POST" in (said := capsys.readouterr().out) and "code 200" in said
    monkeypatch.setattr(messenger_setup, "http_transport", Page())
    assert messenger_setup.main() == 0
    monkeypatch.setattr(settings, "messenger_page_id", None)
    assert messenger_setup.main() == 1


# --- the migration ------------------------------------------------------------------------

def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zi1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (id, customer_name, is_walk_in, line_user_id, line_linked_at) VALUES "
            f"(1, 'ทั่วไป', true, NULL, NULL), (2, 'ก', false, '{USER}', now())"))
        connection.execute(text("INSERT INTO outbox_messages (channel, event_type, event_id, payload) VALUES "
                                f"('line', 'line.order', '{uuid4()}', '{{}}')"))
    _move(migration_engine, "zj1a00000001")
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT line_user_id FROM customers WHERE id = 2")).scalar() == USER
        connection.execute(text("INSERT INTO messenger_contacts (user_id, last_message_at) VALUES ('5', now())"))
    with pytest.raises(RuntimeError, match="Messenger was used"):
        _move(migration_engine, "zi1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM messenger_contacts"))
    _move(migration_engine, "zi1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
