"""I0: sends queued outbox messages, with retries.

One call of :func:`dispatch_due` handles one batch:

1. **Claim** due rows in a short transaction (``FOR UPDATE SKIP LOCKED``, so two
   dispatchers never take the same row): mark them ``SENDING``, count the
   attempt, and take a lease (``locked_until``). A dispatcher that dies
   mid-send leaves the lease to run out; the row is then claimed again.
2. **Send** each one with no database transaction open.
3. **Record** the result: ``SENT`` / ``SIMULATED``, or back to ``PENDING`` with
   a growing delay, or ``DEAD`` after ``OUTBOX_MAX_ATTEMPTS``.

``OUTBOUND_MODE`` decides step 2: ``live`` sends, ``simulate`` marks each
message ``SIMULATED`` without any network call (UAT), ``off`` dispatches nothing.

Delivery is at least once: a receiver may see the same message twice (for
example after a timeout that the receiver did process) and should de-duplicate
on the ``X-IMS-Delivery`` header or the event ``id``.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable

import httpx
from sqlalchemy import or_, select

from app.core.config import settings
from app.core.logger import logger
from app.models import OutboxMessage, WebhookEndpoint
from app.services.outbox_service import SIGNATURE_HEADER, sign, webhook_secret

# Wait after attempt 1, 2, 3, ... before the next one (the last value repeats).
BACKOFF_SECONDS = (60, 300, 900, 3600, 3 * 3600, 6 * 3600, 12 * 3600)
LEASE_SECONDS = 120
USER_AGENT = "IMS-Webhooks/1"


@dataclass(frozen=True)
class Claimed:
    id: int
    channel: str
    event_type: str
    event_id: str
    payload: dict
    attempts: int
    endpoint_id: int | None
    url: str | None
    secret_version: int | None
    endpoint_active: bool


@dataclass(frozen=True)
class Result:
    ok: bool
    status_code: int | None = None
    error: str | None = None
    simulated: bool = False
    cancel: bool = False


Sender = Callable[[Claimed], Result]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def backoff(attempts: int) -> timedelta:
    return timedelta(seconds=BACKOFF_SECONDS[min(max(attempts, 1), len(BACKOFF_SECONDS)) - 1])


def _session_factory():
    from app import database  # resolved at call time (tests swap the factory)

    return database.SessionLocal


def claim_due(session_factory, now: datetime, limit: int) -> list[Claimed]:
    with session_factory() as db:
        rows = db.execute(
            select(OutboxMessage)
            .where(or_(
                (OutboxMessage.status == "PENDING") & (OutboxMessage.next_attempt_at <= now),
                (OutboxMessage.status == "SENDING") & (OutboxMessage.locked_until < now),
            ))
            .order_by(OutboxMessage.next_attempt_at, OutboxMessage.id)
            .limit(limit)
            .with_for_update(skip_locked=True, of=OutboxMessage)
        ).scalars().all()
        endpoint_ids = {r.webhook_endpoint_id for r in rows if r.webhook_endpoint_id}
        endpoints = {e.id: e for e in db.execute(
            select(WebhookEndpoint).where(WebhookEndpoint.id.in_(endpoint_ids))).scalars()} if endpoint_ids else {}
        claimed = []
        for row in rows:
            row.status = "SENDING"
            row.attempts += 1
            row.locked_until = now + timedelta(seconds=LEASE_SECONDS)
            endpoint = endpoints.get(row.webhook_endpoint_id)
            claimed.append(Claimed(
                id=row.id, channel=row.channel, event_type=row.event_type, event_id=str(row.event_id),
                payload=row.payload, attempts=row.attempts, endpoint_id=row.webhook_endpoint_id,
                url=endpoint.url if endpoint else None,
                secret_version=endpoint.secret_version if endpoint else None,
                endpoint_active=bool(endpoint and endpoint.is_active),
            ))
        db.commit()
        return claimed


def webhook_request(message: Claimed, timestamp: int | None = None) -> tuple[bytes, dict[str, str]]:
    """The exact body and headers a webhook receives (also used by the docs' examples)."""
    body = json.dumps(message.payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
    ts = int(time.time()) if timestamp is None else timestamp
    secret = webhook_secret(message.endpoint_id, message.secret_version)
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": USER_AGENT,
        "X-IMS-Event": message.event_type,
        "X-IMS-Event-Id": message.event_id,
        "X-IMS-Delivery": str(message.id),
        "X-IMS-Timestamp": str(ts),
        SIGNATURE_HEADER: sign(secret, ts, body),
    }
    return body, headers


def http_sender(client: httpx.Client) -> Sender:
    def send(message: Claimed) -> Result:
        if message.channel != "webhook":
            return Result(ok=False, error=f"No sender for channel {message.channel}")
        body, headers = webhook_request(message)
        try:
            response = client.post(message.url, content=body, headers=headers)
        except httpx.TimeoutException:
            return Result(ok=False, error=f"No answer within {settings.webhook_timeout_seconds:g} s")
        except httpx.HTTPError as exc:
            return Result(ok=False, error=f"{type(exc).__name__}: {exc}")
        if 200 <= response.status_code < 300:
            return Result(ok=True, status_code=response.status_code)
        if 300 <= response.status_code < 400:
            return Result(ok=False, status_code=response.status_code, error="Redirects are not followed")
        return Result(ok=False, status_code=response.status_code, error=f"HTTP {response.status_code}")

    return send


def _simulate(message: Claimed) -> Result:
    return Result(ok=True, simulated=True)


def _record(session_factory, message: Claimed, result: Result, now: datetime) -> str:
    with session_factory() as db:
        row = db.execute(
            select(OutboxMessage).where(OutboxMessage.id == message.id, OutboxMessage.status == "SENDING")
            .with_for_update()
        ).scalar_one_or_none()
        if row is None:  # deleted with its webhook, or taken over after the lease ran out
            return "GONE"
        row.locked_until = None
        row.last_status_code = result.status_code
        if result.cancel:
            row.status = "CANCELLED"
            row.last_error = (result.error or "")[:500] or None
        elif result.ok:
            row.status = "SIMULATED" if result.simulated else "SENT"
            row.sent_at = now
            row.last_error = None
        elif row.attempts >= settings.outbox_max_attempts:
            row.status = "DEAD"
            row.last_error = (result.error or "Failed")[:500]
        else:
            row.status = "PENDING"
            row.next_attempt_at = now + backoff(row.attempts)
            row.last_error = (result.error or "Failed")[:500]
        db.commit()
        return row.status


def dispatch_due(session_factory=None, *, mode: str | None = None, sender: Sender | None = None,
                 now: datetime | None = None, limit: int | None = None) -> dict[str, int]:
    """Send one batch of due messages; returns a count per final status."""
    mode = mode or settings.outbound_mode
    if mode == "off":
        return {}
    session_factory = session_factory or _session_factory()
    clock = (lambda: now) if now is not None else _now  # tests pin the clock
    claimed = claim_due(session_factory, clock(), limit or settings.outbox_batch_size)
    if not claimed:
        return {}
    outcome: dict[str, int] = {}
    client: httpx.Client | None = None
    try:
        if mode == "live" and sender is None:
            client = httpx.Client(timeout=settings.webhook_timeout_seconds, follow_redirects=False)
            sender = http_sender(client)
        send = _simulate if mode == "simulate" else sender
        for message in claimed:
            if message.channel == "webhook" and not message.endpoint_active:
                result = Result(ok=False, cancel=True, error="Webhook turned off or removed")
            else:
                try:
                    result = send(message)
                except Exception as exc:  # a sender bug must not stop the batch
                    result = Result(ok=False, error=f"{type(exc).__name__}: {exc}")
            final = _record(session_factory, message, result, clock())
            outcome[final] = outcome.get(final, 0) + 1
            logger.info(
                f"OUTBOX | {message.event_type} #{message.id} attempt {message.attempts} -> {final}",
                extra={"event": "outbox_delivery", "status": result.status_code},
            )
    finally:
        if client is not None:
            client.close()
    return outcome


async def run_dispatcher(stop) -> None:
    """Background loop started by the API's lifespan when ``OUTBOUND_MODE`` is not ``off``.

    ``stop`` is an ``asyncio.Event``. Each batch runs in a worker thread so the
    event loop keeps serving requests while a slow receiver is waited on.
    """
    import asyncio

    logger.info(f"OUTBOX | dispatcher started (mode {settings.outbound_mode})", extra={"event": "outbox_started"})
    while not stop.is_set():
        try:
            outcome = await asyncio.to_thread(dispatch_due)
        except Exception:
            logger.exception("OUTBOX | dispatch batch failed", extra={"event": "outbox_error"})
            outcome = {}
        if sum(outcome.values()) >= settings.outbox_batch_size:
            continue  # a full batch: more may be waiting
        try:
            await asyncio.wait_for(stop.wait(), timeout=settings.outbox_poll_seconds)
        except asyncio.TimeoutError:
            pass
    logger.info("OUTBOX | dispatcher stopped", extra={"event": "outbox_stopped"})
