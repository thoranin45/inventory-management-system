"""I0: webhooks admin API, outbox events written with the business change, and the dispatcher."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select, text

import app.services.invoice_service as invoice_service
from app.core.config import settings
from app.models import AuditLog, Invoice, OutboxMessage, WebhookEndpoint
from app.services import outbox_dispatcher as dispatcher
from app.services import outbox_service
from tests.conftest import TestingSessionLocal
from tests.test_invoices import URL as INVOICES, _draft, _issued, customer, make_order  # noqa: F401
from tests.test_payments import RC, _paid
from tests.test_sales_order_fulfillment import advance, fulfillment  # noqa: F401

API = "/api/v1/integrations"


@pytest.fixture(autouse=True)
def clean_outbox():
    """Webhooks subscribe across the whole schema: start and end every test with none."""

    def wipe():
        with TestingSessionLocal() as db:
            db.execute(text("DELETE FROM outbox_messages"))
            db.execute(text("DELETE FROM webhook_endpoints"))
            db.commit()

    wipe()
    yield
    wipe()


def _create(client, headers, events=("invoice.issued",), url="https://hooks.example.com/ims", name="n8n"):
    response = client.post(f"{API}/webhooks", json={"name": name, "url": url, "event_types": list(events)},
                           headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _messages(**filters):
    with TestingSessionLocal() as db:
        query = select(OutboxMessage).order_by(OutboxMessage.id)
        for name, value in filters.items():
            query = query.where(getattr(OutboxMessage, name) == value)
        return db.execute(query).scalars().all()


def _message(message_id):
    with TestingSessionLocal() as db:
        return db.get(OutboxMessage, message_id)


def _test_message(client, headers, webhook_id):
    response = client.post(f"{API}/webhooks/{webhook_id}/test", headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _never_called(message):
    raise AssertionError("simulate / off must not send")


# ---------------------------------------------------------------- admin API


def test_webhook_lifecycle_is_audited_and_the_secret_is_derived(client, admin_headers):
    created = _create(client, admin_headers, events=("sales_order.shipped", "invoice.issued", "invoice.issued"))
    endpoint = created["endpoint"]
    assert endpoint["event_types"] == ["invoice.issued", "sales_order.shipped"]  # catalogue order, no duplicates
    assert endpoint["is_active"] is True and endpoint["secret_version"] == 1
    assert created["secret"] == outbox_service.webhook_secret(endpoint["id"], 1)
    assert created["secret"].startswith("whsec_") and len(created["secret"]) == 6 + 64
    with TestingSessionLocal() as db:  # nothing secret is stored
        row = db.execute(text("SELECT * FROM webhook_endpoints WHERE id = :i"), {"i": endpoint["id"]}).mappings().one()
    assert created["secret"] not in json.dumps({k: str(v) for k, v in row.items()})

    listed = client.get(f"{API}/webhooks", headers=admin_headers).json()["data"]
    assert [w["id"] for w in listed] == [endpoint["id"]]
    assert listed[0]["pending_count"] == 0 and listed[0]["dead_count"] == 0

    updated = client.patch(f"{API}/webhooks/{endpoint['id']}", headers=admin_headers,
                           json={"name": "Accounting", "event_types": ["payment_receipt.issued"]})
    assert updated.status_code == 200, updated.text
    assert updated.json()["data"]["name"] == "Accounting"
    assert updated.json()["data"]["event_types"] == ["payment_receipt.issued"]

    rotated = client.post(f"{API}/webhooks/{endpoint['id']}/rotate-secret", headers=admin_headers).json()["data"]
    assert rotated["endpoint"]["secret_version"] == 2
    assert rotated["secret"] == outbox_service.webhook_secret(endpoint["id"], 2) != created["secret"]

    deleted = client.delete(f"{API}/webhooks/{endpoint['id']}", headers=admin_headers)
    assert deleted.status_code == 200
    assert client.get(f"{API}/webhooks", headers=admin_headers).json()["data"] == []
    with TestingSessionLocal() as db:
        actions = db.execute(select(AuditLog.action).where(
            AuditLog.table_name == "webhook_endpoints", AuditLog.record_id == endpoint["id"])
            .order_by(AuditLog.id)).scalars().all()
    assert actions == ["CREATE_WEBHOOK", "UPDATE_WEBHOOK", "ROTATE_WEBHOOK_SECRET", "DELETE_WEBHOOK"]


@pytest.mark.parametrize("body", [
    {"name": "x", "url": "ftp://hooks.example.com", "event_types": ["invoice.issued"]},
    {"name": "x", "url": "https://user:pw@hooks.example.com/a", "event_types": ["invoice.issued"]},
    {"name": "x", "url": "https://hooks.example.com/a b", "event_types": ["invoice.issued"]},
    {"name": "x", "url": "https://hooks.example.com/" + "a" * 500, "event_types": ["invoice.issued"]},
    {"name": "x", "url": "https://hooks.example.com", "event_types": []},
    {"name": "x", "url": "https://hooks.example.com", "event_types": ["webhook.test"]},
    {"name": "x", "url": "https://hooks.example.com", "event_types": ["stock.everything"]},
    {"name": "  ", "url": "https://hooks.example.com", "event_types": ["invoice.issued"]},
    {"name": "x", "url": "https://hooks.example.com", "event_types": ["invoice.issued"], "secret": "mine"},
])
def test_invalid_webhooks_are_refused(client, admin_headers, body):
    response = client.post(f"{API}/webhooks", json=body, headers=admin_headers)
    assert response.status_code == 422, response.text


def test_database_refuses_a_url_with_credentials(db_session, admin_user):
    db_session.add(WebhookEndpoint(name="x", url="https://u:p@h.example/x", event_types=["invoice.issued"],
                                   created_by_user_id=admin_user.id))
    with pytest.raises(Exception, match="ck_webhook_endpoints_url"):
        db_session.flush()


def test_only_admins_reach_integrations(client, warehouse_headers, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    for method, path in [("get", "/status"), ("get", "/webhooks"), ("post", "/webhooks"), ("get", "/outbox"),
                         ("post", f"/webhooks/{endpoint['id']}/test"), ("delete", f"/webhooks/{endpoint['id']}")]:
        assert getattr(client, method)(f"{API}{path}", headers=warehouse_headers).status_code == 403, path
        assert getattr(client, method)(f"{API}{path}").status_code == 401, path


def test_status_reports_the_mode_and_the_event_catalogue(client, admin_headers, monkeypatch):
    body = client.get(f"{API}/status", headers=admin_headers).json()["data"]
    assert body["outbound_mode"] == settings.outbound_mode == "off"
    assert body["event_types"] == list(outbox_service.EVENT_TYPES)
    assert body["signature_header"] == "X-IMS-Signature"
    monkeypatch.setattr(settings, "outbound_mode", "simulate")
    assert client.get(f"{API}/status", headers=admin_headers).json()["data"]["outbound_mode"] == "simulate"


def test_unknown_or_missing_webhooks_answer_404(client, admin_headers):
    assert client.patch(f"{API}/webhooks/999999", json={"name": "x"}, headers=admin_headers).status_code == 404
    assert client.post(f"{API}/webhooks/999999/test", headers=admin_headers).status_code == 404
    assert client.post(f"{API}/outbox/999999/retry", headers=admin_headers).status_code == 404
    assert client.get(f"{API}/outbox?status=lost", headers=admin_headers).status_code == 422


# ---------------------------------------------------------------- events


def test_an_issued_invoice_queues_one_message_per_subscribed_active_webhook(client, admin_headers, make_order):
    wanted = _create(client, admin_headers, events=("invoice.issued",), name="wanted")["endpoint"]
    _create(client, admin_headers, events=("sales_order.shipped",), name="other event")
    off = _create(client, admin_headers, events=("invoice.issued", "invoice.voided"), name="off")["endpoint"]
    assert client.patch(f"{API}/webhooks/{off['id']}", json={"is_active": False},
                        headers=admin_headers).status_code == 200

    invoice = _issued(client, admin_headers, make_order())

    queued = _messages()
    assert len(queued) == 1
    message = queued[0]
    assert (message.channel, message.event_type, message.webhook_endpoint_id) == ("webhook", "invoice.issued",
                                                                                   wanted["id"])
    assert (message.status, message.attempts) == ("PENDING", 0)
    assert message.payload["id"] == str(message.event_id)
    assert message.payload["type"] == "invoice.issued"
    assert message.payload["occurred_at"].endswith("Z")
    data = message.payload["data"]
    assert data["invoice_id"] == invoice["id"] and data["invoice_number"] == invoice["invoice_number"]
    assert data["status"] == "ISSUED" and data["currency"] == "THB"
    assert data["grand_total"] == invoice["grand_total"]
    assert data["issue_date"] == invoice["issue_date"] and data["due_date"] == invoice["due_date"]
    assert data["customer_name"]

    voided = client.post(f"{INVOICES}/{invoice['id']}/void", json={"reason": "ออกผิดใบ"}, headers=admin_headers)
    assert voided.status_code == 200, voided.text
    assert [m.event_type for m in _messages()] == ["invoice.issued"]  # only "off" wanted voids


def test_one_event_fans_out_with_one_event_id(client, admin_headers, make_order):
    first = _create(client, admin_headers, name="a")["endpoint"]
    second = _create(client, admin_headers, name="b")["endpoint"]
    _issued(client, admin_headers, make_order())
    queued = _messages()
    assert sorted(m.webhook_endpoint_id for m in queued) == sorted([first["id"], second["id"]])
    assert len({m.event_id for m in queued}) == 1


def test_no_message_without_a_webhook(client, admin_headers, make_order):
    _issued(client, admin_headers, make_order())
    assert _messages() == []


def test_a_rolled_back_change_queues_nothing(client, admin_headers, make_order, monkeypatch):
    _create(client, admin_headers)
    draft = _draft(client, admin_headers, make_order())
    real = outbox_service.emit_invoice

    def emit_then_fail(db, event_type, invoice):
        real(db, event_type, invoice)
        raise RuntimeError("failure after the event was queued")

    monkeypatch.setattr(invoice_service.outbox_service, "emit_invoice", emit_then_fail)
    with pytest.raises(RuntimeError):
        client.post(f"{INVOICES}/{draft['id']}/issue", headers=admin_headers)
    assert _messages() == []
    with TestingSessionLocal() as db:
        assert db.get(Invoice, draft["id"]).status == "DRAFT"


def test_receipt_events_list_the_invoices_they_settle(client, admin_headers, make_order, customer):
    _create(client, admin_headers, events=("payment_receipt.issued", "payment_receipt.voided"))
    invoice = _issued(client, admin_headers, make_order())
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "100.00")])
    void = client.post(f"{RC}/{receipt['id']}/void", json={"reason": "ผิดยอด"}, headers=admin_headers)
    assert void.status_code == 200, void.text
    issued, voided = _messages()
    assert issued.event_type == "payment_receipt.issued" and voided.event_type == "payment_receipt.voided"
    assert issued.payload["data"]["receipt_number"] == receipt["receipt_number"]
    assert issued.payload["data"]["amount_total"] == "100.00"
    assert issued.payload["data"]["invoice_numbers"] == [invoice["invoice_number"]]
    assert voided.payload["data"]["invoice_numbers"] == [invoice["invoice_number"]]
    assert voided.payload["data"]["void_reason"] == "ผิดยอด"


def test_a_replayed_receipt_request_queues_nothing_new(client, admin_headers, make_order, customer):
    _create(client, admin_headers, events=("payment_receipt.issued",))
    invoice = _issued(client, admin_headers, make_order())
    for _ in range(2):
        _paid(client, admin_headers, customer.id, [(invoice["id"], "50.00")], client_request_id="rc-replay-1")
    assert len(_messages()) == 1


def test_sales_order_confirm_and_ship_events(client, admin_headers, fulfillment):
    _create(client, admin_headers, events=("sales_order.confirmed", "sales_order.shipped"))
    _, order_id = fulfillment
    advance(client, admin_headers, order_id, "SHIPPED")
    confirmed, shipped = _messages()
    assert confirmed.event_type == "sales_order.confirmed" and confirmed.payload["data"]["status"] == "CONFIRMED"
    assert shipped.event_type == "sales_order.shipped" and shipped.payload["data"]["status"] == "SHIPPED"
    assert shipped.payload["data"]["sales_order_id"] == order_id
    assert shipped.payload["data"]["shipment_number"] == f"SHIP-{order_id:06d}"


def test_emit_refuses_an_unknown_event(db_session):
    with pytest.raises(ValueError):
        outbox_service.emit(db_session, "stock.everything", {})


# ---------------------------------------------------------------- dispatcher


def test_off_dispatches_nothing_and_simulate_never_touches_the_network(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    assert queued["event_type"] == "webhook.test" and queued["status"] == "PENDING"

    assert dispatcher.dispatch_due(TestingSessionLocal, mode="off", sender=_never_called) == {}
    assert _message(queued["id"]).status == "PENDING" and _message(queued["id"]).attempts == 0

    assert dispatcher.dispatch_due(TestingSessionLocal, mode="simulate", sender=_never_called) == {"SIMULATED": 1}
    row = _message(queued["id"])
    assert (row.status, row.attempts, row.locked_until) == ("SIMULATED", 1, None)
    assert row.sent_at is not None


def _live(handler):
    """A live sender whose 'network' is ``handler`` (httpx MockTransport)."""
    client = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False)
    return dispatcher.http_sender(client)


def test_live_delivery_is_signed_and_verifiable(client, admin_headers):
    created = _create(client, admin_headers)
    endpoint, secret = created["endpoint"], created["secret"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    seen = []

    def handler(request: httpx.Request):
        seen.append(request)
        return httpx.Response(204)

    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=_live(handler)) == {"SENT": 1}
    (request,) = seen
    assert str(request.url) == "https://hooks.example.com/ims" and request.method == "POST"
    assert request.headers["x-ims-event"] == "webhook.test"
    assert request.headers["x-ims-delivery"] == str(queued["id"])
    assert request.headers["x-ims-event-id"] == queued["event_id"]
    assert request.headers["user-agent"] == "IMS-Webhooks/1"
    # What a receiver does: recompute the HMAC over "<timestamp>.<raw body>" with its secret.
    timestamp = int(request.headers["x-ims-timestamp"])
    assert request.headers["x-ims-signature"] == outbox_service.sign(secret, timestamp, request.content)
    assert json.loads(request.content) == _message(queued["id"]).payload
    row = _message(queued["id"])
    assert (row.status, row.last_status_code, row.last_error) == ("SENT", 204, None)


def test_the_documented_receiver_check_accepts_a_real_delivery(client, admin_headers):
    """docs/integrations.md tells receivers how to verify; that code must match what IMS sends."""
    docs = (Path(__file__).resolve().parents[1] / "docs" / "integrations.md").read_text(encoding="utf-8")
    snippet = docs.split("Python:\n\n```python\n", 1)[1].split("```", 1)[0]
    scope: dict = {}
    exec(compile(snippet, "docs/integrations.md", "exec"), scope)  # noqa: S102 - our own docs
    verify = scope["verify"]

    created = _create(client, admin_headers)
    _test_message(client, admin_headers, created["endpoint"]["id"])
    seen = []
    dispatcher.dispatch_due(TestingSessionLocal, mode="live",
                            sender=_live(lambda request: seen.append(request) or httpx.Response(200)))
    (request,) = seen
    headers = {"X-IMS-Timestamp": request.headers["x-ims-timestamp"],
               "X-IMS-Signature": request.headers["x-ims-signature"]}
    assert verify(created["secret"], headers, request.content) is True
    assert verify(created["secret"], headers, request.content + b" ") is False
    assert verify("whsec_wrong", headers, request.content) is False
    stale = {**headers, "X-IMS-Timestamp": str(int(headers["X-IMS-Timestamp"]) - 3600)}
    assert verify(created["secret"], stale, request.content) is False


def test_failures_back_off_then_die_and_can_be_retried(client, admin_headers, monkeypatch):
    monkeypatch.setattr(settings, "outbox_max_attempts", 2)
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    failing = _live(lambda request: httpx.Response(500))
    start = datetime.now(timezone.utc) + timedelta(seconds=1)

    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=failing, now=start) == {"PENDING": 1}
    row = _message(queued["id"])
    assert (row.status, row.attempts, row.last_status_code, row.last_error) == ("PENDING", 1, 500, "HTTP 500")
    assert row.next_attempt_at == start + timedelta(seconds=60)
    # Not due yet: nothing happens a moment later.
    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=failing,
                                   now=start + timedelta(seconds=30)) == {}
    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=failing,
                                   now=start + timedelta(seconds=61)) == {"DEAD": 1}
    assert _message(queued["id"]).attempts == 2
    listed = client.get(f"{API}/webhooks", headers=admin_headers).json()["data"][0]
    assert listed["dead_count"] == 1

    retried = client.post(f"{API}/outbox/{queued['id']}/retry", headers=admin_headers)
    assert retried.status_code == 200, retried.text
    assert (retried.json()["data"]["status"], retried.json()["data"]["attempts"]) == ("PENDING", 0)
    assert client.post(f"{API}/outbox/{queued['id']}/retry", headers=admin_headers).status_code == 409
    ok = _live(lambda request: httpx.Response(200))
    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=ok) == {"SENT": 1}


@pytest.mark.parametrize("handler, error", [
    (lambda request: httpx.Response(302, headers={"location": "https://elsewhere.example/"}),
     "Redirects are not followed"),
    (lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("slow", request=request)), "No answer within 10 s"),
    (lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)), "ConnectError: refused"),
])
def test_transport_failures_are_recorded_without_the_address(client, admin_headers, handler, error):
    endpoint = _create(client, admin_headers, url="https://hooks.example.com/ims?token=SECRET123")["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=_live(handler)) == {"PENDING": 1}
    row = _message(queued["id"])
    assert row.last_error == error
    assert "SECRET123" not in row.last_error


def test_turning_a_webhook_off_cancels_what_it_had_queued(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    client.patch(f"{API}/webhooks/{endpoint['id']}", json={"is_active": False}, headers=admin_headers)
    row = _message(queued["id"])
    assert (row.status, row.last_error) == ("CANCELLED", "Webhook turned off")
    assert client.post(f"{API}/webhooks/{endpoint['id']}/test", headers=admin_headers).status_code == 409
    assert client.post(f"{API}/outbox/{queued['id']}/retry", headers=admin_headers).status_code == 409


def test_a_message_for_a_webhook_switched_off_meanwhile_is_cancelled_not_sent(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    with TestingSessionLocal() as db:  # switched off behind the API's back (no cancel step)
        db.execute(text("UPDATE webhook_endpoints SET is_active = false WHERE id = :i"), {"i": endpoint["id"]})
        db.commit()
    assert dispatcher.dispatch_due(TestingSessionLocal, mode="live", sender=_never_called) == {"CANCELLED": 1}
    assert _message(queued["id"]).status == "CANCELLED"


def test_deleting_a_webhook_removes_its_messages(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    _test_message(client, admin_headers, endpoint["id"])
    client.delete(f"{API}/webhooks/{endpoint['id']}", headers=admin_headers)
    assert _messages() == []


def test_a_lease_protects_a_message_being_sent_until_it_runs_out(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])
    start = datetime.now(timezone.utc) + timedelta(seconds=1)
    (claimed,) = dispatcher.claim_due(TestingSessionLocal, start, 10)  # this dispatcher then "dies"
    assert claimed.id == queued["id"] and claimed.attempts == 1
    assert dispatcher.claim_due(TestingSessionLocal, start + timedelta(seconds=60), 10) == []
    (again,) = dispatcher.claim_due(TestingSessionLocal, start + timedelta(seconds=dispatcher.LEASE_SECONDS + 1), 10)
    assert again.id == queued["id"] and again.attempts == 2


def test_two_dispatchers_never_take_the_same_message(client, admin_headers):
    endpoint = _create(client, admin_headers)["endpoint"]
    first = _test_message(client, admin_headers, endpoint["id"])
    second = _test_message(client, admin_headers, endpoint["id"])
    holder = TestingSessionLocal()
    try:  # another dispatcher is in the middle of claiming the first message
        holder.execute(text("SELECT id FROM outbox_messages WHERE id = :i FOR UPDATE"), {"i": first["id"]})
        claimed = dispatcher.claim_due(TestingSessionLocal, datetime.now(timezone.utc) + timedelta(seconds=1), 10)
    finally:
        holder.rollback()
        holder.close()
    assert [c.id for c in claimed] == [second["id"]]


def test_outbox_log_lists_and_filters(client, admin_headers):
    endpoint = _create(client, admin_headers, name="ระบบบัญชี")["endpoint"]
    sent = _test_message(client, admin_headers, endpoint["id"])
    dispatcher.dispatch_due(TestingSessionLocal, mode="simulate")
    waiting = _test_message(client, admin_headers, endpoint["id"])
    body = client.get(f"{API}/outbox", headers=admin_headers).json()["data"]
    assert [m["id"] for m in body["items"]] == [waiting["id"], sent["id"]]  # newest first
    assert body["items"][0]["webhook_name"] == "ระบบบัญชี"
    assert body["pagination"]["total_items"] == 2
    only = client.get(f"{API}/outbox?status=simulated&webhook_id={endpoint['id']}", headers=admin_headers)
    assert [m["id"] for m in only.json()["data"]["items"]] == [sent["id"]]


def test_secrets_depend_on_the_server_key(monkeypatch):
    first = outbox_service.webhook_secret(1, 1)
    assert outbox_service.webhook_secret(1, 2) != first != outbox_service.webhook_secret(2, 1)
    monkeypatch.setattr(settings, "secret_key", "another-server-key-" + "x" * 40)
    assert outbox_service.webhook_secret(1, 1) != first


def test_backoff_grows_and_then_holds():
    waits = [dispatcher.backoff(n).total_seconds() for n in range(1, 10)]
    assert waits[:7] == list(dispatcher.BACKOFF_SECONDS)
    assert waits[7:] == [dispatcher.BACKOFF_SECONDS[-1]] * 2


def test_background_loop_sends_and_stops(client, admin_headers, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "simulate")
    monkeypatch.setattr(settings, "outbox_poll_seconds", 0.05)
    endpoint = _create(client, admin_headers)["endpoint"]
    queued = _test_message(client, admin_headers, endpoint["id"])

    async def run():
        stop = asyncio.Event()
        task = asyncio.create_task(dispatcher.run_dispatcher(stop))
        for _ in range(100):
            await asyncio.sleep(0.05)
            if _message(queued["id"]).status == "SIMULATED":
                break
        stop.set()
        await asyncio.wait_for(task, timeout=5)

    asyncio.run(run())
    assert _message(queued["id"]).status == "SIMULATED"
