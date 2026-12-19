"""I2: LINE Official Account — link codes, the signed webhook, documents sent as links."""
import base64
import hashlib
import hmac
import json
import os
import re
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select, text

from app.core.config import settings
from app.middleware.rate_limit import PUBLIC_MAX_REQUESTS, reset_rate_limit_state
from app.models import AuditLog, Customer, DocumentLink, LineLinkCode, OutboxMessage
from app.services import line_service
from app.services import outbox_dispatcher as dispatcher
from tests.conftest import TestingSessionLocal
from tests.test_invoices import URL as INVOICES, _act, _draft, _issued, customer, make_order  # noqa: F401
from tests.test_payments import _paid
from tests.test_phase9_config import _settings

API = "/api/v1/integrations/line"
WEBHOOK = "/api/v1/line/webhook"
PUBLIC = "/api/v1/public/documents"
SECRET = "line-channel-secret-for-tests"
USER = "U" + "0123456789abcdef" * 2
OTHER_USER = "U" + "fedcba9876543210" * 2


@pytest.fixture(autouse=True)
def clean_outbox():
    def wipe():
        with TestingSessionLocal() as db:
            db.execute(text("DELETE FROM outbox_messages"))
            db.commit()

    wipe()
    yield
    wipe()


@pytest.fixture
def line(monkeypatch):
    """A server with LINE set up, sending in simulate mode."""
    for name, value in {"line_channel_secret": SECRET, "line_channel_access_token": "access-token-for-tests",
                        "line_oa_basic_id": "@ims1234", "public_base_url": "https://shop.example.com",
                        "outbound_mode": "simulate"}.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def live(line, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "live")


def _signed(body: dict) -> tuple[bytes, dict]:
    raw = json.dumps(body, ensure_ascii=False).encode()
    signature = base64.b64encode(hmac.new(SECRET.encode(), raw, hashlib.sha256).digest()).decode()
    return raw, {"X-Line-Signature": signature, "Content-Type": "application/json"}


def _event(kind="message", user=USER, text_value=None, source_type="user", reply_token="reply-token-1"):
    event = {"type": kind, "timestamp": 1766000000000, "replyToken": reply_token,
             "source": {"type": source_type, "userId": user}, "webhookEventId": "01J00000000000000000000000",
             "deliveryContext": {"isRedelivery": False}, "mode": "active"}
    if kind == "message":
        event["message"] = {"type": "text", "id": "1", "text": text_value}
    return event


def _post(client, *events):
    raw, headers = _signed({"destination": "Uxxxxxxxx", "events": list(events)})
    return client.post(WEBHOOK, content=raw, headers=headers)


def _code(client, admin_headers, customer_id) -> str:
    response = client.post(f"{API}/customers/{customer_id}/link-code", headers=admin_headers)
    assert response.status_code == 201, response.text
    return response.json()["data"]["code"]


def _replies():
    with TestingSessionLocal() as db:
        return db.execute(select(OutboxMessage).where(OutboxMessage.event_type == line_service.REPLY_EVENT)
                          .order_by(OutboxMessage.id)).scalars().all()


def _audit(db, action, record_id):
    """The newest audit row of this action for this record (audit rows outlive each test)."""
    return db.execute(select(AuditLog).where(AuditLog.action == action, AuditLog.record_id == record_id)
                      .order_by(AuditLog.id.desc()).limit(1)).scalar_one_or_none()


def _customer(customer_id) -> Customer:
    with TestingSessionLocal() as db:
        return db.get(Customer, customer_id)


@pytest.fixture
def linked(client, admin_headers, customer, line):
    assert _post(client, _event(text_value=_code(client, admin_headers, customer.id))).status_code == 200
    with TestingSessionLocal() as db:
        db.execute(text("DELETE FROM outbox_messages"))
        db.commit()
    return customer


@pytest.fixture
def invoice(client, admin_headers, make_order, linked):
    return _issued(client, admin_headers, make_order())


def _send(client, headers, invoice, **extra):
    return client.post(f"{API}/send", json={"kind": "invoice", "doc_id": invoice["id"], **extra}, headers=headers)


def _queue(client, headers, invoice, **extra):
    response = _send(client, headers, invoice, **extra)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _row(message_id):
    with TestingSessionLocal() as db:
        return db.get(OutboxMessage, message_id)


class Transport:
    """Stands in for the Messaging API: records each call and answers with ``answers`` in turn."""

    def __init__(self, *answers):
        self.calls, self.answers = [], list(answers) or [(200, {"sentMessages": [{"id": "1"}]})]

    def __call__(self, path, body, retry_key):
        self.calls.append((path, body, retry_key))
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer


def _dispatch(mode="live", transport=None, now=None):
    return dispatcher.dispatch_due(TestingSessionLocal, mode=mode, line_transport=transport, now=now,
                                   sender=lambda m: pytest.fail("no webhook expected"))


# ---------------------------------------------------------------- settings and status


def test_line_settings_are_checked():
    assert _settings(line_channel_secret="s", line_channel_access_token="t").line_configured is True
    assert _settings(line_channel_secret="s", line_channel_access_token="  ").line_configured is False
    assert _settings(line_oa_basic_id="IMS1234").line_oa_basic_id == "@ims1234"
    assert _settings(public_base_url=" https://shop.example.com/ ").public_base_url == "https://shop.example.com"
    for bad in ({"line_oa_basic_id": "@a b"}, {"public_base_url": "shop.example.com"},
                {"public_base_url": "https://shop.example.com/?x=1"}):
        with pytest.raises(ValidationError):
            _settings(**bad)
    configured = _settings(line_channel_secret="secret-value-1", line_channel_access_token="token-value-2")
    assert "secret-value-1" not in repr(configured) and "token-value-2" not in repr(configured)


def test_production_wants_https_links_when_live_and_both_line_values():
    prod = dict(env="production", cors_origins="https://app.example.com")
    assert _settings(**prod, public_base_url="http://127.0.0.1:8091", outbound_mode="simulate").public_base_url
    with pytest.raises(ValidationError, match="PUBLIC_BASE_URL must use https"):
        _settings(**prod, public_base_url="http://shop.example.com", outbound_mode="live")
    with pytest.raises(ValidationError, match="LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN"):
        _settings(**prod, line_channel_secret="only-the-secret")


def test_status_shows_the_webhook_address_but_no_secret(client, admin_headers, line):
    body = client.get("/api/v1/integrations/status", headers=admin_headers).json()["data"]["line"]
    assert body == {"mode": "simulate", "configured": True, "oa_basic_id": "@ims1234",
                    "add_friend_url": "https://line.me/R/ti/p/%40ims1234",
                    "public_base_url": "https://shop.example.com",
                    "webhook_url": "https://shop.example.com/api/line/webhook",
                    "document_link_days": 14, "link_code_days": 7}
    assert SECRET not in str(body) and "access-token" not in str(body)


def test_only_admins_reach_the_line_routes(client, warehouse_headers, customer):
    for method, path, kwargs in [
        ("get", f"/customers/{customer.id}", {}), ("post", f"/customers/{customer.id}/link-code", {}),
        ("delete", f"/customers/{customer.id}/link", {}), ("get", "/defaults?kind=invoice&doc_id=1", {}),
        ("get", "/messages?kind=invoice&doc_id=1", {}), ("post", "/send", {"json": {"kind": "invoice", "doc_id": 1}}),
        ("get", "/document-links?kind=invoice&doc_id=1", {}), ("post", "/document-links/1/revoke", {}),
    ]:
        assert getattr(client, method)(f"{API}{path}", headers=warehouse_headers, **kwargs).status_code == 403
        assert getattr(client, method)(f"{API}{path}", **kwargs).status_code == 401


# ---------------------------------------------------------------- link codes


def test_a_link_code_is_shown_once_and_only_its_hmac_is_kept(client, admin_headers, customer, db_session):
    response = client.post(f"{API}/customers/{customer.id}/link-code", headers=admin_headers)
    assert response.status_code == 201
    data = response.json()["data"]
    assert re.fullmatch(r"IMS-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}", data["code"])
    raw = data["code"].replace("IMS-", "").replace("-", "")
    row = db_session.execute(select(LineLinkCode).where(LineLinkCode.customer_id == customer.id)).scalar_one()
    assert row.code_hash == line_service.code_hash(raw) and raw not in row.code_hash
    audit = _audit(db_session, "LINE_LINK_CODE", customer.id)
    assert audit and raw not in audit.description
    state = client.get(f"{API}/customers/{customer.id}", headers=admin_headers).json()["data"]
    assert state["status"] == "NONE" and state["open_code_expires_at"]


def test_a_new_code_replaces_the_old_one(client, admin_headers, customer, line):
    old = _code(client, admin_headers, customer.id)
    new = _code(client, admin_headers, customer.id)
    with TestingSessionLocal() as db:
        rows = db.execute(select(LineLinkCode).where(LineLinkCode.customer_id == customer.id)).scalars().all()
    assert sorted(r.revoked_at is None for r in rows) == [False, True]
    assert _post(client, _event(text_value=old)).json()["data"] == {"invalid": 1}
    assert _post(client, _event(text_value=new, reply_token="t2")).json()["data"] == {"linked": 1}


def test_codes_for_missing_customers_are_refused(client, admin_headers):
    assert client.post(f"{API}/customers/999999/link-code", headers=admin_headers).status_code == 404


@pytest.mark.parametrize("typed, expected", [
    ("IMS-7K3P-Q9XD", ("7K3PQ9XD", True)), ("ims 7k3p q9xd", ("7K3PQ9XD", True)), ("7k3p-q9xd", ("7K3PQ9XD", False)),
    ("IMS-7K3P-Q9X0", None), ("สวัสดีครับ", None), ("IMS-7K3P", None), ("x" * 41, None), ("", None),
])
def test_codes_are_read_loosely_but_only_from_short_messages(typed, expected):
    assert line_service.parse_code(typed) == expected


# ---------------------------------------------------------------- the webhook


def test_the_webhook_needs_line_set_up_and_a_valid_signature(client, line, monkeypatch):
    raw, headers = _signed({"events": []})
    assert client.post(WEBHOOK, content=raw, headers=headers).status_code == 200  # LINE's "Verify" button
    assert client.post(WEBHOOK, content=raw, headers={**headers, "X-Line-Signature": "bm9wZQ=="}).status_code == 401
    assert client.post(WEBHOOK, content=raw).status_code == 401
    assert client.post(WEBHOOK, content=raw + b" ", headers=headers).status_code == 401  # body changed
    bad, bad_headers = b"not json", {"X-Line-Signature": line_service.signature_of(b"not json", SECRET)}
    assert client.post(WEBHOOK, content=bad, headers=bad_headers).status_code == 400
    no_list = b'{"events": 1}'
    assert client.post(WEBHOOK, content=no_list,
                       headers={"X-Line-Signature": line_service.signature_of(no_list, SECRET)}).status_code == 400
    assert client.post(WEBHOOK, content=b"x" * (256 * 1024 + 1), headers=headers).status_code == 413
    monkeypatch.setattr(settings, "line_channel_access_token", None)
    assert client.post(WEBHOOK, content=raw, headers=headers).status_code == 404


def test_sending_the_code_links_the_customer_and_replies(client, admin_headers, warehouse_headers, customer, line,
                                                        db_session):
    code = _code(client, admin_headers, customer.id)
    response = _post(client, _event(text_value=f"  {code.lower()} "))
    assert response.status_code == 200 and response.json()["data"] == {"linked": 1}
    linked = _customer(customer.id)
    assert linked.line_user_id == USER and linked.line_linked_at and linked.line_status == "LINKED"
    (reply,) = _replies()
    assert reply.payload["reply_token"] == "reply-token-1" and "เชื่อมต่อ LINE" in reply.payload["text"]
    assert _audit(db_session, "LINE_LINKED", customer.id).username == "line-webhook"
    seen = client.get(f"/api/v1/customers/{customer.id}", headers=admin_headers).json()["data"]
    assert seen["line_status"] == "LINKED" and seen["line_linked_at"] and USER not in json.dumps(seen)
    # A company's LINE status is not personal data; nobody ever gets the LINE user id.
    seen = client.get(f"/api/v1/customers/{customer.id}", headers=warehouse_headers).json()["data"]
    assert seen["line_status"] == "LINKED" and USER not in json.dumps(seen)
    assert _dispatch(mode="simulate") == {"SIMULATED": 1}


def test_a_person_customers_line_status_is_hidden_from_warehouse_staff(client, admin_headers, warehouse_headers,
                                                                      line, db_session):
    person = Customer(customer_name="คุณทดสอบ ไลน์", customer_type="INDIVIDUAL")
    db_session.add(person)
    db_session.commit()
    _post(client, _event(text_value=_code(client, admin_headers, person.id)))
    seen = client.get(f"/api/v1/customers/{person.id}", headers=warehouse_headers).json()["data"]
    assert seen["line_status"] is None and seen["line_linked_at"] is None and seen["personal_data_hidden"] is True
    assert client.get(f"/api/v1/customers/{person.id}", headers=admin_headers).json()["data"]["line_status"] \
        == "LINKED"


def test_a_used_code_answers_already_for_the_same_person_and_invalid_for_others(client, admin_headers, customer,
                                                                               line):
    code = _code(client, admin_headers, customer.id)
    _post(client, _event(text_value=code))
    assert _post(client, _event(text_value=code, reply_token="t2")).json()["data"] == {"already": 1}
    assert _post(client, _event(user=OTHER_USER, text_value=code, reply_token="t3")).json()["data"] == {"invalid": 1}
    assert _customer(customer.id).line_user_id == USER
    assert [r.payload["text"] for r in _replies()][1:] == [line_service.TEXT_ALREADY, line_service.TEXT_INVALID]


def test_expired_codes_are_refused_and_ordinary_chat_is_left_alone(client, admin_headers, customer, line):
    code = _code(client, admin_headers, customer.id)
    with TestingSessionLocal() as db:
        db.execute(text("UPDATE line_link_codes SET created_at = now() - interval '9 days', "
                        "expires_at = now() - interval '1 day'"))
        db.commit()
    assert _post(client, _event(text_value=code)).json()["data"] == {"invalid": 1}
    # Eight letters that are no code, without the IMS prefix: someone chatting. No reply.
    assert _post(client, _event(text_value="ABCDEFGH", reply_token="t2")).json()["data"] == {}
    assert _post(client, _event(text_value="สั่งของได้ไหมครับ", reply_token="t3")).json()["data"] == {}
    assert len(_replies()) == 1 and _customer(customer.id).line_user_id is None


def test_other_events_and_sources_are_ignored(client, admin_headers, customer, line):
    code = _code(client, admin_headers, customer.id)
    sticker = _event(text_value=code)
    sticker["message"] = {"type": "sticker", "id": "2"}
    events = [_event(text_value=code, source_type="group"), _event(text_value=code, user="Unot-a-user-id"),
              sticker, _event(kind="postback"), "junk", {"type": "message", "source": "junk"}]
    assert _post(client, *events).json()["data"] == {}
    assert _customer(customer.id).line_user_id is None and _replies() == []


def test_unfollow_blocks_and_follow_restores(client, linked, line):
    assert _post(client, _event(kind="unfollow")).json()["data"] == {"unfollow": 1}
    assert _customer(linked.id).line_status == "BLOCKED"
    assert _post(client, _event(kind="follow")).json()["data"] == {"follow": 1}
    assert _customer(linked.id).line_status == "LINKED"
    assert _post(client, _event(kind="follow", user=OTHER_USER)).json()["data"] == {}  # a stranger


def test_with_sending_off_the_link_still_happens_without_a_reply(client, admin_headers, customer, line, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "off")
    assert _post(client, _event(text_value=_code(client, admin_headers, customer.id))).json()["data"] == {"linked": 1}
    assert _replies() == []


def test_live_replies_call_line_once_and_only_in_time(client, admin_headers, customer, live):
    _post(client, _event(text_value=_code(client, admin_headers, customer.id)))
    transport = Transport()
    assert _dispatch(transport=transport) == {"SENT": 1}
    ((path, body, retry_key),) = transport.calls
    assert path == "/v2/bot/message/reply" and retry_key is None
    assert body["replyToken"] == "reply-token-1" and body["messages"][0]["type"] == "text"


def test_a_late_or_refused_reply_is_not_retried(client, admin_headers, customer, live):
    code = _code(client, admin_headers, customer.id)
    _post(client, _event(text_value=code))
    later = datetime.now(timezone.utc) + timedelta(seconds=line_service.REPLY_WINDOW_SECONDS + 5)
    transport = Transport()
    assert _dispatch(transport=transport, now=later) == {"CANCELLED": 1} and transport.calls == []
    _post(client, _event(text_value=code, reply_token="t2"))
    assert _dispatch(transport=Transport((500, {"message": "oops"}))) == {"DEAD": 1}


# ---------------------------------------------------------------- unlinking


def test_unlinking_forgets_the_line_user(client, admin_headers, linked, db_session):
    _code(client, admin_headers, linked.id)
    response = client.delete(f"{API}/customers/{linked.id}/link", headers=admin_headers)
    assert response.status_code == 200 and response.json()["data"]["status"] == "NONE"
    assert response.json()["data"]["open_code_expires_at"] is None  # the open code was cancelled too
    unlinked = _customer(linked.id)
    assert (unlinked.line_user_id, unlinked.line_linked_at) == (None, None)
    assert "was LINKED" in _audit(db_session, "LINE_UNLINK", linked.id).description
    assert client.delete(f"{API}/customers/999999/link", headers=admin_headers).status_code == 404


# ---------------------------------------------------------------- sending documents


def test_defaults_show_the_message_the_customer_will_get(client, admin_headers, invoice):
    data = client.get(f"{API}/defaults?kind=invoice&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert data["customer_line_status"] == "LINKED" and data["sendable"] is True
    assert invoice["invoice_number"] in data["preview"] and "ยอดชำระ" in data["preview"]
    assert "เปิดเอกสาร" in data["preview"]
    assert client.get(f"{API}/defaults?kind=purchase_order&doc_id=1", headers=admin_headers).status_code == 422
    assert client.get(f"{API}/defaults?kind=nope&doc_id=1", headers=admin_headers).status_code == 422
    assert client.get(f"{API}/defaults?kind=invoice&doc_id=999999", headers=admin_headers).status_code == 404


def test_nothing_is_queued_unless_everything_is_in_place(client, admin_headers, invoice, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "off")
    assert "OUTBOUND_MODE=off" in _send(client, admin_headers, invoice).text
    monkeypatch.setattr(settings, "outbound_mode", "live")
    monkeypatch.setattr(settings, "line_channel_access_token", None)
    assert "LINE is not set up" in _send(client, admin_headers, invoice).text
    monkeypatch.setattr(settings, "outbound_mode", "simulate")
    monkeypatch.setattr(settings, "public_base_url", None)
    assert "PUBLIC_BASE_URL" in _send(client, admin_headers, invoice).text
    with TestingSessionLocal() as db:
        assert db.execute(select(OutboxMessage)).first() is None
        assert db.execute(select(DocumentLink)).first() is None


def test_unlinked_blocked_draft_and_voided_are_refused(client, admin_headers, make_order, invoice, linked):
    draft = _draft(client, admin_headers, make_order())
    response = _send(client, admin_headers, draft)
    assert response.status_code == 409 and "DRAFT" in response.text
    _post(client, _event(kind="unfollow"))
    assert "blocked" in _send(client, admin_headers, invoice).text
    client.delete(f"{API}/customers/{linked.id}/link", headers=admin_headers)
    assert "not linked LINE" in _send(client, admin_headers, invoice).text
    assert _act(client, admin_headers, INVOICES, invoice["id"], "void", json={"reason": "ผิด"}).status_code == 200
    assert "VOID" in _send(client, admin_headers, invoice).text
    assert client.post(f"{API}/send", json={"kind": "invoice", "doc_id": invoice["id"], "note": "x" * 1001},
                       headers=admin_headers).status_code == 422


def test_queueing_makes_a_link_and_keeps_no_line_user_id(client, admin_headers, invoice, linked, db_session):
    queued = _queue(client, admin_headers, invoice, note="  ขอบคุณที่อุดหนุนครับ  ")
    assert queued["status"] == "PENDING" and queued["customer_id"] == linked.id
    row = _row(queued["id"])
    assert row.channel == "line" and USER not in json.dumps(row.payload) and row.payload["note"] == "ขอบคุณที่อุดหนุนครับ"
    link = db_session.get(DocumentLink, row.payload["link_id"])
    assert (link.kind, link.doc_id, link.customer_id) == ("invoice", invoice["id"], linked.id)
    assert timedelta(days=13, hours=23) < link.expires_at - link.created_at <= timedelta(days=14, seconds=5)
    assert f"link #{link.id}" in _audit(db_session, "LINE_DOCUMENT", invoice["id"]).description
    history = client.get(f"{API}/messages?kind=invoice&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert [h["id"] for h in history] == [queued["id"]]
    links = client.get(f"{API}/document-links?kind=invoice&doc_id={invoice['id']}", headers=admin_headers)
    assert [(x["id"], x["state"], x["open_count"]) for x in links.json()["data"]] == [(link.id, "ACTIVE", 0)]


def test_live_push_carries_the_link_and_a_stable_retry_key(client, admin_headers, invoice, live):
    queued = _queue(client, admin_headers, invoice, note="แจ้งยอดครับ")
    transport = Transport((500, {"message": "busy"}), (200, {"sentMessages": [{"id": "1"}]}))
    assert _dispatch(transport=transport) == {"PENDING": 1}
    with TestingSessionLocal() as db:
        db.execute(text("UPDATE outbox_messages SET next_attempt_at = now()"))
        db.commit()
    assert _dispatch(transport=transport) == {"SENT": 1}
    (first, second) = transport.calls
    assert first == second  # same request, same X-Line-Retry-Key: LINE delivers it once
    path, body, retry_key = first
    row = _row(queued["id"])
    assert path == "/v2/bot/message/push" and retry_key == str(row.event_id) and body["to"] == USER
    message = body["messages"][0]["text"]
    assert message.startswith("แจ้งยอดครับ\n") and invoice["invoice_number"] in message
    url = re.search(r"https://shop\.example\.com/d/(\S+)", message)
    assert url and url.group(1) == line_service.link_token(row.payload["link_id"])


@pytest.mark.parametrize("answer, final", [
    ((409, {"message": "The retry key is already accepted"}), "SENT"),
    ((429, {"message": "You have reached your monthly limit."}), "DEAD"),
    ((429, {"message": "Too many requests"}), "PENDING"),
    ((503, {}), "PENDING"),
    ((401, {"message": "Authentication failed"}), "DEAD"),
    ((400, {"message": "The request body has 1 error(s)"}), "DEAD"),
    (httpx.ReadTimeout("slow"), "PENDING"),
    (httpx.ConnectError("refused"), "PENDING"),
])
def test_line_answers_retry_only_when_it_can_help(client, admin_headers, invoice, live, answer, final):
    queued = _queue(client, admin_headers, invoice)
    assert _dispatch(transport=Transport(answer)) == {final: 1}
    row = _row(queued["id"])
    assert (row.last_error is None) == (final == "SENT")
    assert "access-token" not in (row.last_error or "")


def test_a_push_is_not_retried_after_23_hours(client, admin_headers, invoice, live):
    _queue(client, admin_headers, invoice)
    transport = Transport()
    later = datetime.now(timezone.utc) + timedelta(hours=23, minutes=1)
    assert _dispatch(transport=transport, now=later) == {"DEAD": 1} and transport.calls == []


def test_live_without_line_set_up_at_send_time_fails_at_once(client, admin_headers, invoice, monkeypatch):
    _queue(client, admin_headers, invoice)  # queued in simulate mode, then the server changed
    monkeypatch.setattr(settings, "outbound_mode", "live")
    monkeypatch.setattr(settings, "line_channel_secret", None)
    assert _dispatch(transport=Transport()) == {"DEAD": 1}


@pytest.mark.parametrize("change", ["void", "unlink", "unfollow", "revoke", "base_url"])
def test_what_changed_before_sending_cancels_the_message(client, admin_headers, invoice, linked, live, monkeypatch,
                                                         change):
    queued = _queue(client, admin_headers, invoice)
    if change == "void":
        _act(client, admin_headers, INVOICES, invoice["id"], "void", json={"reason": "ผิด"})
    elif change == "unlink":
        client.delete(f"{API}/customers/{linked.id}/link", headers=admin_headers)
    elif change == "unfollow":
        _post(client, _event(kind="unfollow"))
    elif change == "revoke":
        client.post(f"{API}/document-links/{_row(queued['id']).payload['link_id']}/revoke", headers=admin_headers)
    else:
        monkeypatch.setattr(settings, "public_base_url", None)
    transport = Transport()
    assert _dispatch(transport=transport) == {"CANCELLED": 1} and transport.calls == []


def test_simulate_builds_the_message_without_calling_line(client, admin_headers, invoice, monkeypatch):
    queued = _queue(client, admin_headers, invoice)
    built = []
    real = line_service.build_push
    monkeypatch.setattr(line_service, "build_push", lambda db, p: built.append(1) or real(db, p))
    assert _dispatch(mode="simulate", transport=Transport(AssertionError("simulate called LINE"))) == \
        {"SIMULATED": 1}
    assert built == [1] and _row(queued["id"]).status == "SIMULATED"


def test_a_receipt_message_shows_the_amount_received(client, admin_headers, invoice, linked, live):
    receipt = _paid(client, admin_headers, linked.id, [(invoice["id"], "761.26")])
    response = client.post(f"{API}/send", json={"kind": "payment_receipt", "doc_id": receipt["id"]},
                           headers=admin_headers)
    assert response.status_code == 201, response.text
    transport = Transport()
    assert _dispatch(transport=transport) == {"SENT": 1}
    assert "รับชำระ 761.26 บาท" in transport.calls[0][1]["messages"][0]["text"]


def test_payable_documents_cannot_go_through_line(client, admin_headers, line):
    response = client.post(f"{API}/send", json={"kind": "payment_voucher", "doc_id": 1}, headers=admin_headers)
    assert response.status_code == 422 and "customers" in response.text


# ---------------------------------------------------------------- opening a document link


def _token(client, admin_headers, invoice):
    queued = _queue(client, admin_headers, invoice)
    link_id = _row(queued["id"]).payload["link_id"]
    return link_id, line_service.link_token(link_id)


def test_the_link_opens_the_pdf_without_signing_in(client, admin_headers, invoice):
    link_id, token = _token(client, admin_headers, invoice)
    for count in (1, 2):
        response = client.get(f"{PUBLIC}/{token}")
        assert response.status_code == 200 and response.content.startswith(b"%PDF")
        assert response.headers["content-type"] == "application/pdf"
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["x-robots-tag"] == "noindex, nofollow"
        assert f'filename="{invoice["invoice_number"]}.pdf"' in response.headers["content-disposition"]
        with TestingSessionLocal() as db:
            assert db.get(DocumentLink, link_id).open_count == count


def test_a_wrong_token_finds_nothing(client, admin_headers, invoice):
    link_id, token = _token(client, admin_headers, invoice)
    tampered = token[:-1] + ("A" if token[-1] != "A" else "B")
    for bad in (tampered, f"{link_id + 1}-{token.split('-', 1)[1]}", "nope", token + "x",
                line_service.link_token(999999)):
        assert client.get(f"{PUBLIC}/{bad}").status_code == 404, bad


@pytest.mark.parametrize("change, message", [
    ("revoke", "cancelled by the shop"), ("expire", "expired"), ("void", "document was cancelled"),
])
def test_cancelled_expired_and_voided_links_are_gone(client, admin_headers, invoice, change, message):
    link_id, token = _token(client, admin_headers, invoice)
    if change == "revoke":
        response = client.post(f"{API}/document-links/{link_id}/revoke", headers=admin_headers)
        assert response.json()["data"]["state"] == "REVOKED"
        again = client.post(f"{API}/document-links/{link_id}/revoke", headers=admin_headers)
        assert again.status_code == 200
        with TestingSessionLocal() as db:
            assert _audit(db, "LINE_LINK_REVOKE", link_id)
    elif change == "expire":
        with TestingSessionLocal() as db:
            db.execute(text("UPDATE document_links SET created_at = now() - interval '20 days', "
                            "expires_at = now() - interval '1 second'"))
            db.commit()
        links = client.get(f"{API}/document-links?kind=invoice&doc_id={invoice['id']}", headers=admin_headers)
        assert links.json()["data"][0]["state"] == "EXPIRED"
    else:
        _act(client, admin_headers, INVOICES, invoice["id"], "void", json={"reason": "ผิด"})
    response = client.get(f"{PUBLIC}/{token}")
    assert response.status_code == 410 and message in response.text
    assert client.post(f"{API}/document-links/999999/revoke", headers=admin_headers).status_code == 404


def test_public_links_have_their_own_tighter_rate_limit(client, admin_headers, invoice):
    os.environ["RATE_LIMIT_TEST_ENABLED"] = "1"
    reset_rate_limit_state()
    try:
        codes = [client.get(f"{PUBLIC}/nope").status_code for _ in range(PUBLIC_MAX_REQUESTS + 2)]
        assert codes[:PUBLIC_MAX_REQUESTS] == [404] * PUBLIC_MAX_REQUESTS and codes[-1] == 429
        assert client.get(f"{API}/document-links?kind=invoice&doc_id={invoice['id']}",
                          headers=admin_headers).status_code == 200  # signed-in use is not affected
    finally:
        os.environ.pop("RATE_LIMIT_TEST_ENABLED", None)
        reset_rate_limit_state()


def test_thai_dates_and_money_in_messages():
    assert line_service.thai_date(datetime(2026, 12, 31, 18, 0, tzinfo=timezone.utc)) == "1 ม.ค. 2570"
    assert line_service._money("1234.5") == "1,234.50"


def test_each_customer_document_shows_its_own_facts():
    from datetime import date
    from types import SimpleNamespace as Doc

    from app.services.document_pdf import KINDS

    facts = line_service._facts
    assert facts(KINDS["quotation"], Doc(grand_total="10", valid_until=date(2027, 1, 31))) == \
        ["ยอดรวม 10.00 บาท", "ยืนราคาถึง 31 ม.ค. 2570"]
    assert facts(KINDS["quotation"], Doc(grand_total="10", valid_until=None)) == ["ยอดรวม 10.00 บาท"]
    assert facts(KINDS["adjustment_note"], Doc(grand_total="5.5")) == ["ยอดรวม 5.50 บาท"]
    assert facts(KINDS["billing_note"], Doc(total_amount="1000", payment_due_date=date(2027, 2, 1))) == \
        ["ยอดวางบิล 1,000.00 บาท", "กำหนดชำระ 1 ก.พ. 2570"]


def test_the_message_names_the_company(client, admin_headers, invoice, db_session, monkeypatch):
    monkeypatch.setattr(line_service, "_company_name", lambda db: "บริษัท ตัวอย่าง จำกัด")
    data = client.get(f"{API}/defaults?kind=invoice&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert "\nจาก บริษัท ตัวอย่าง จำกัด\n" in data["preview"]


@pytest.mark.parametrize("payload, reason", [
    ({"kind": "purchase_order", "doc_id": 1}, "Unknown document kind"),
    ({"kind": "invoice", "doc_id": 999999}, "no longer exists"),
])
def test_a_message_for_a_missing_document_is_cancelled(payload, reason):
    with TestingSessionLocal() as db:
        with pytest.raises(line_service.CancelSend, match=reason):
            line_service.build_push(db, payload)


def test_unknown_line_events_and_broken_reply_times_are_not_sent(line):
    send = dispatcher.line_sender(TestingSessionLocal, simulate=True)
    claimed = dict(id=1, channel="line", event_id="e", attempts=1, endpoint_id=None, url=None,
                   secret_version=None, endpoint_active=False)
    assert send(dispatcher.Claimed(event_type="line.other", payload={}, **claimed)).permanent
    late = send(dispatcher.Claimed(event_type=line_service.REPLY_EVENT, payload={"received_at": "garbage"}, **claimed))
    assert late.cancel and "reply window" in late.error


def test_the_http_transport_sends_the_token_and_retry_key(line, monkeypatch):
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"sentMessages": [{"id": "1"}]})

    real_client = httpx.Client
    monkeypatch.setattr(line_service.httpx, "Client",
                        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))
    assert line_service.http_transport("/v2/bot/message/push", {"to": USER, "messages": []}, "key-1") == \
        (200, {"sentMessages": [{"id": "1"}]})
    (request,) = seen
    assert str(request.url) == "https://api.line.me/v2/bot/message/push"
    assert request.headers["authorization"] == "Bearer access-token-for-tests"
    assert request.headers["x-line-retry-key"] == "key-1"
    assert json.loads(request.content) == {"to": USER, "messages": []}

    seen.clear()
    monkeypatch.setattr(line_service.httpx, "Client",
                        lambda **kw: real_client(transport=httpx.MockTransport(lambda r: httpx.Response(502, text="<html>")),
                                                 **kw))
    assert line_service.http_transport("/v2/bot/message/reply", {}, None) == (502, {})
