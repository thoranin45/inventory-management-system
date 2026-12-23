"""I0: outbound business events (outbox) and the webhook endpoints they go to.

* :func:`emit` is called INSIDE a business transaction (an invoice is issued,
  an order ships, ...). It adds one ``outbox_messages`` row per active webhook
  endpoint that subscribed to the event, so the message commits or rolls back
  with the change it reports. With no subscribed endpoint it writes nothing.
* The dispatcher (``outbox_dispatcher``) sends the rows later, with retries.
* Signing secrets are derived, never stored: see :func:`webhook_secret`.

Everything here is admin-only at the router; nothing is sent unless the
server runs with ``OUTBOUND_MODE=live`` (UAT uses ``simulate``).
"""
from __future__ import annotations

import hashlib
import hmac
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import NoReturn

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.pagination import ListParams, paginate, paginated_body, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, OutboxMessage, User, WebhookEndpoint

# Events a webhook can subscribe to. ``webhook.test`` is only ever sent by the
# "send test" button, to the one endpoint it was pressed for.
EVENT_TYPES: tuple[str, ...] = (
    "invoice.issued",
    "invoice.voided",
    "payment_receipt.issued",
    "payment_receipt.voided",
    "sales_order.confirmed",
    "sales_order.shipped",
)
TEST_EVENT = "webhook.test"

OUTBOX_STATUSES = ("PENDING", "SENDING", "SENT", "SIMULATED", "DEAD", "CANCELLED")
SIGNATURE_HEADER = "X-IMS-Signature"


def _fail(status_code: int, message: str) -> NoReturn:
    raise HTTPException(status_code=status_code, detail=message)


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ signing


def webhook_secret(endpoint_id: int, secret_version: int) -> str:
    """The endpoint's signing secret, derived from the server secret key.

    Nothing secret is stored in the database: a dump or backup cannot leak it.
    A different server key (UAT, or a rotated production key) gives different
    secrets, so receivers must be updated after a key rotation.
    """
    label = f"ims-webhook-secret:{endpoint_id}:{secret_version}".encode()
    digest = hmac.new(settings.secret_key.encode(), label, hashlib.sha256).hexdigest()
    return f"whsec_{digest}"


def sign(secret: str, timestamp: int, body: bytes) -> str:
    """``X-IMS-Signature`` value: ``v1=`` + hex HMAC-SHA256 of ``"{timestamp}.{body}"``."""
    mac = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256)
    return f"v1={mac.hexdigest()}"


# ------------------------------------------------------------------ events


def jsonable(value):
    """Event data as plain JSON: money as fixed-scale strings, dates as ISO."""
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    return value


def _envelope(event_type: str, event_id: uuid.UUID, data: dict) -> dict:
    return {"id": str(event_id), "type": event_type, "occurred_at": jsonable(_now()), "data": jsonable(data)}


def emit(db: Session, event_type: str, data: dict) -> int:
    """Queue ``event_type`` for every active endpoint subscribed to it.

    Call inside the caller's transaction; returns how many messages were queued.
    """
    if event_type not in EVENT_TYPES:
        raise ValueError(f"Unknown event type: {event_type}")
    endpoint_ids = db.execute(
        select(WebhookEndpoint.id).where(
            WebhookEndpoint.is_active.is_(True),
            WebhookEndpoint.event_types.any(event_type),
        ).order_by(WebhookEndpoint.id)
    ).scalars().all()
    if not endpoint_ids:
        return 0
    event_id = uuid.uuid4()
    payload = _envelope(event_type, event_id, data)
    for endpoint_id in endpoint_ids:
        db.add(OutboxMessage(channel="webhook", event_type=event_type, event_id=event_id,
                             webhook_endpoint_id=endpoint_id, payload=payload))
    return len(endpoint_ids)


def _customer_name(db: Session, customer_id: int | None, snapshot: dict | None = None) -> str | None:
    if snapshot and snapshot.get("name"):
        return snapshot["name"]
    if not customer_id:
        return None
    from app.models import Customer

    return db.execute(select(Customer.customer_name).where(Customer.id == customer_id)).scalar_one_or_none()


def emit_invoice(db: Session, event_type: str, invoice) -> int:
    data = {
        "invoice_id": invoice.id, "invoice_number": invoice.invoice_number, "status": invoice.status,
        "sales_order_id": invoice.sales_order_id, "customer_id": invoice.customer_id,
        "customer_name": _customer_name(db, invoice.customer_id, invoice.customer_snapshot),
        "issue_date": invoice.issue_date, "due_date": invoice.due_date,
        "grand_total": invoice.grand_total, "currency": "THB",
    }
    if event_type == "invoice.voided":
        data["void_reason"] = invoice.void_reason
    return emit(db, event_type, data)


def emit_receipt(db: Session, event_type: str, receipt, invoice_numbers: list[str]) -> int:
    data = {
        "receipt_id": receipt.id, "receipt_number": receipt.receipt_number, "status": receipt.status,
        "customer_id": receipt.customer_id,
        "customer_name": _customer_name(db, receipt.customer_id, receipt.customer_snapshot),
        "received_date": receipt.received_date, "method": receipt.method,
        "amount_total": receipt.amount_total, "wht_total": receipt.wht_total,
        "settled_total": receipt.settled_total, "invoice_numbers": invoice_numbers, "currency": "THB",
    }
    if event_type == "payment_receipt.voided":
        data["void_reason"] = receipt.void_reason
    return emit(db, event_type, data)


def emit_sales_order(db: Session, event_type: str, order) -> int:
    data = {
        "sales_order_id": order.id, "so_number": order.so_number, "status": order.status,
        "customer_id": order.customer_id, "customer_name": _customer_name(db, order.customer_id),
        "total_amount": order.total_amount, "sales_channel": order.sales_channel,
    }
    if event_type == "sales_order.shipped":
        data["shipment_number"] = order.shipment_number
        data["shipped_at"] = order.shipped_at
        data["carrier"] = order.carrier
        data["tracking_number"] = order.tracking_number
    return emit(db, event_type, data)


# ------------------------------------------------------------------ endpoints


def _audit(db: Session, user: User, action: str, endpoint: WebhookEndpoint, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="webhook_endpoints",
                    record_id=endpoint.id, description=description[:500]))


def _counts(db: Session, endpoint_ids: list[int]) -> dict[int, dict[str, int]]:
    counts: dict[int, dict[str, int]] = {i: {"pending": 0, "dead": 0} for i in endpoint_ids}
    if not endpoint_ids:
        return counts
    rows = db.execute(
        select(OutboxMessage.webhook_endpoint_id, OutboxMessage.status, func.count())
        .where(OutboxMessage.webhook_endpoint_id.in_(endpoint_ids),
               OutboxMessage.status.in_(("PENDING", "SENDING", "DEAD")))
        .group_by(OutboxMessage.webhook_endpoint_id, OutboxMessage.status)
    ).all()
    for endpoint_id, state, count in rows:
        key = "dead" if state == "DEAD" else "pending"
        counts[endpoint_id][key] += count
    return counts


def endpoint_view(endpoint: WebhookEndpoint, counts: dict[str, int] | None = None) -> dict:
    return {
        "id": endpoint.id,
        "name": endpoint.name,
        "url": endpoint.url,
        "event_types": list(endpoint.event_types),
        "is_active": endpoint.is_active,
        "secret_version": endpoint.secret_version,
        "created_at": jsonable(endpoint.created_at),
        "updated_at": jsonable(endpoint.updated_at),
        "pending_count": (counts or {}).get("pending", 0),
        "dead_count": (counts or {}).get("dead", 0),
    }


def _locked(db: Session, endpoint_id: int) -> WebhookEndpoint:
    endpoint = db.execute(
        select(WebhookEndpoint).where(WebhookEndpoint.id == endpoint_id).with_for_update()
    ).scalar_one_or_none()
    if endpoint is None:
        _fail(status.HTTP_404_NOT_FOUND, "Webhook not found")
    return endpoint


def _view(db: Session, endpoint: WebhookEndpoint) -> dict:
    return endpoint_view(endpoint, _counts(db, [endpoint.id])[endpoint.id])


def _cancel_queued(db: Session, endpoint_id: int, reason: str) -> int:
    rows = db.execute(
        select(OutboxMessage).where(OutboxMessage.webhook_endpoint_id == endpoint_id,
                                    OutboxMessage.status == "PENDING").with_for_update()
    ).scalars().all()
    for message in rows:
        message.status = "CANCELLED"
        message.last_error = reason
    return len(rows)


def list_endpoints_service(db: Session) -> list[dict]:
    endpoints = db.execute(select(WebhookEndpoint).order_by(WebhookEndpoint.id)).scalars().all()
    counts = _counts(db, [e.id for e in endpoints])
    return [endpoint_view(e, counts[e.id]) for e in endpoints]


def create_endpoint_service(db: Session, data, user: User) -> dict:
    with UnitOfWork(db):
        endpoint = WebhookEndpoint(name=data.name, url=data.url, event_types=list(data.event_types),
                                   is_active=True, secret_version=1, created_by_user_id=user.id)
        db.add(endpoint)
        db.flush()
        _audit(db, user, "CREATE_WEBHOOK", endpoint,
               f"{endpoint.name}: {', '.join(endpoint.event_types)}")
    db.refresh(endpoint)
    return {"endpoint": _view(db, endpoint), "secret": webhook_secret(endpoint.id, endpoint.secret_version)}


def update_endpoint_service(db: Session, endpoint_id: int, data, user: User) -> dict:
    changes = data.model_dump(exclude_unset=True)
    with UnitOfWork(db):
        endpoint = _locked(db, endpoint_id)
        changed = [name for name, value in changes.items() if value is not None
                   and (list(value) if name == "event_types" else value) != getattr(endpoint, name)]
        for name in changed:
            setattr(endpoint, name, list(changes[name]) if name == "event_types" else changes[name])
        if changed:
            endpoint.updated_at = func.now()
            cancelled = 0
            if "is_active" in changed and not endpoint.is_active:
                cancelled = _cancel_queued(db, endpoint.id, "Webhook turned off")
            note = f"; cancelled {cancelled} queued" if cancelled else ""
            _audit(db, user, "UPDATE_WEBHOOK", endpoint, f"Changed {', '.join(changed)}{note}")
    db.refresh(endpoint)
    return _view(db, endpoint)


def rotate_secret_service(db: Session, endpoint_id: int, user: User) -> dict:
    with UnitOfWork(db):
        endpoint = _locked(db, endpoint_id)
        endpoint.secret_version += 1
        endpoint.updated_at = func.now()
        _audit(db, user, "ROTATE_WEBHOOK_SECRET", endpoint, f"Secret version {endpoint.secret_version}")
    db.refresh(endpoint)
    return {"endpoint": _view(db, endpoint), "secret": webhook_secret(endpoint.id, endpoint.secret_version)}


def delete_endpoint_service(db: Session, endpoint_id: int, user: User) -> dict:
    with UnitOfWork(db):
        endpoint = _locked(db, endpoint_id)
        _audit(db, user, "DELETE_WEBHOOK", endpoint, f"{endpoint.name} ({endpoint.url.split('?')[0][:200]})")
        db.delete(endpoint)  # its queued and sent messages go with it (ON DELETE CASCADE)
    return {"id": endpoint_id, "deleted": True}


def send_test_service(db: Session, endpoint_id: int, user: User) -> dict:
    with UnitOfWork(db):
        endpoint = _locked(db, endpoint_id)
        if not endpoint.is_active:
            _fail(status.HTTP_409_CONFLICT, "Turn the webhook on before sending a test")
        event_id = uuid.uuid4()
        message = OutboxMessage(
            channel="webhook", event_type=TEST_EVENT, event_id=event_id, webhook_endpoint_id=endpoint.id,
            payload=_envelope(TEST_EVENT, event_id, {"webhook_id": endpoint.id, "requested_by": user.username}),
        )
        db.add(message)
        db.flush()
        _audit(db, user, "TEST_WEBHOOK", endpoint, f"Queued test message {message.id}")
    db.refresh(message)
    return message_view(message, endpoint.name)


# ------------------------------------------------------------------ messages


def message_view(message: OutboxMessage, endpoint_name: str | None) -> dict:
    return {
        "id": message.id,
        "channel": message.channel,
        "event_type": message.event_type,
        "event_id": str(message.event_id),
        "webhook_id": message.webhook_endpoint_id,
        "webhook_name": endpoint_name,
        "status": message.status,
        "attempts": message.attempts,
        "next_attempt_at": jsonable(message.next_attempt_at),
        "last_status_code": message.last_status_code,
        "last_error": message.last_error,
        "created_at": jsonable(message.created_at),
        "sent_at": jsonable(message.sent_at),
        "payload": message.payload,
    }


def list_messages_service(db: Session, params: ListParams, webhook_id: int | None = None) -> dict:
    query = db.query(OutboxMessage)
    if params.status:
        wanted = params.status.upper()
        if wanted not in OUTBOX_STATUSES:
            _fail(422, f"Unknown status: {params.status}")
        query = query.filter(OutboxMessage.status == wanted)
    if webhook_id:
        query = query.filter(OutboxMessage.webhook_endpoint_id == webhook_id)
    if params.search:
        query = query.filter(OutboxMessage.event_type.ilike(f"%{params.search}%"))
    ordering = resolve_ordering(params, {"id": OutboxMessage.id, "created_at": OutboxMessage.created_at},
                                "created_at", OutboxMessage.id)
    items, total = paginate(query, params, ordering)
    endpoint_ids = {m.webhook_endpoint_id for m in items if m.webhook_endpoint_id}
    names = dict(db.execute(select(WebhookEndpoint.id, WebhookEndpoint.name)
                            .where(WebhookEndpoint.id.in_(endpoint_ids))).all()) if endpoint_ids else {}
    return paginated_body([message_view(m, names.get(m.webhook_endpoint_id)) for m in items], total, params,
                          "Outbox messages retrieved")


def retry_message_service(db: Session, message_id: int, user: User) -> dict:
    """Send a DEAD (or CANCELLED) message again, starting a fresh round of attempts."""
    with UnitOfWork(db):
        message = db.execute(
            select(OutboxMessage).where(OutboxMessage.id == message_id).with_for_update()
        ).scalar_one_or_none()
        if message is None:
            _fail(status.HTTP_404_NOT_FOUND, "Message not found")
        if message.status not in ("DEAD", "CANCELLED"):
            _fail(status.HTTP_409_CONFLICT, f"Message is {message.status}; only a failed or cancelled one can be retried")
        endpoint = db.get(WebhookEndpoint, message.webhook_endpoint_id) if message.webhook_endpoint_id else None
        if endpoint is not None and not endpoint.is_active:
            _fail(status.HTTP_409_CONFLICT, "Turn the webhook on before retrying")
        previous = message.status
        message.status = "PENDING"
        message.attempts = 0
        message.next_attempt_at = func.now()
        message.locked_until = None
        db.add(AuditLog(username=user.username, action="RETRY_OUTBOX_MESSAGE", table_name="outbox_messages",
                        record_id=message.id, description=f"{message.event_type} was {previous}"))
    db.refresh(message)
    return message_view(message, endpoint.name if endpoint else None)


def status_service() -> dict:
    return {
        "outbound_mode": settings.outbound_mode,
        "event_types": list(EVENT_TYPES),
        "max_attempts": settings.outbox_max_attempts,
        "signature_header": SIGNATURE_HEADER,
    }
