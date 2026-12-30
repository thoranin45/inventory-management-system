"""I0: sends queued outbox messages, with retries.

One call of :func:`dispatch_due` handles one batch:

1. **Claim** due rows in a short transaction (``FOR UPDATE SKIP LOCKED``, so two
   dispatchers never take the same row): mark them ``SENDING``, count the
   attempt, and take a lease (``locked_until``). A dispatcher that dies
   mid-send leaves the lease to run out; the row is then claimed again.
2. **Send** each one with no database transaction open.
3. **Record** the result: ``SENT`` / ``SIMULATED``, or back to ``PENDING`` with
   a growing delay, or ``DEAD`` after ``OUTBOX_MAX_ATTEMPTS``.

Channels: ``webhook`` (I0), ``email`` (I1), ``line`` (I2), ``messenger``.

``OUTBOUND_MODE`` decides step 2: ``live`` sends, ``simulate`` marks each
message ``SIMULATED`` without any network call (UAT), ``off`` dispatches nothing.

Delivery is at least once: a receiver may see the same message twice (for
example after a timeout that the receiver did process) and should de-duplicate
on the ``X-IMS-Delivery`` header or the event ``id``.
"""
from __future__ import annotations

import json
import smtplib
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
    created_at: datetime | None = None


@dataclass(frozen=True)
class Result:
    ok: bool
    status_code: int | None = None
    error: str | None = None
    simulated: bool = False
    cancel: bool = False
    permanent: bool = False  # retrying cannot help (a refused address, a wrong password): DEAD now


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
                created_at=row.created_at,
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


def email_sender(session_factory, *, simulate: bool = False, transport=None) -> Sender:
    """I1: build the email (PDF rendered now) and, unless simulating, send it by SMTP."""
    from app.services import email_service

    deliver = transport or email_service.smtp_send

    def send(message: Claimed) -> Result:
        if not simulate and not settings.email_configured:
            return Result(ok=False, permanent=True, error="Email is not set up on this server (SMTP_HOST, EMAIL_FROM)")
        try:
            with session_factory() as db:
                msg = email_service.build_message(db, message.id, message.event_type, message.payload)
        except email_service.CancelSend as exc:
            return Result(ok=False, cancel=True, error=str(exc))
        if simulate:
            return Result(ok=True, simulated=True)
        try:
            deliver(msg)
        except smtplib.SMTPAuthenticationError as exc:
            return Result(ok=False, permanent=True, status_code=exc.smtp_code,
                          error="The SMTP server refused the login (check SMTP_USERNAME and SMTP_PASSWORD)")
        except smtplib.SMTPRecipientsRefused as exc:
            codes = sorted({code for code, _ in exc.recipients.values()})
            return Result(ok=False, permanent=all(c >= 500 for c in codes), status_code=codes[0] if codes else None,
                          error=f"The SMTP server refused {len(exc.recipients)} recipient(s)")
        except smtplib.SMTPResponseException as exc:  # sender refused, data refused, ...
            text = exc.smtp_error.decode(errors="replace") if isinstance(exc.smtp_error, bytes) else str(exc.smtp_error)
            return Result(ok=False, permanent=exc.smtp_code >= 500, status_code=exc.smtp_code,
                          error=f"SMTP {exc.smtp_code}: {text}"[:300])
        except (smtplib.SMTPException, OSError) as exc:  # connection refused, timeout, TLS failure, ...
            return Result(ok=False, error=f"{type(exc).__name__}: {exc}"[:300])
        return Result(ok=True, status_code=250)

    return send


def _line_result(status_code: int, body: dict) -> Result:
    """What a Messaging API answer means for the outbox (LINE's retry guidance)."""
    detail = str(body.get("message") or "")[:200]
    if 200 <= status_code < 300:
        return Result(ok=True, status_code=status_code)
    if status_code == 409:  # "The retry key is already accepted": sent before
        return Result(ok=True, status_code=status_code)
    if status_code == 429:
        if "monthly limit" in detail.lower():
            return Result(ok=False, permanent=True, status_code=status_code,
                          error="The LINE OA used up this month's message quota")
        return Result(ok=False, status_code=status_code, error=f"LINE rate limit: {detail}".rstrip(": "))
    if status_code >= 500:
        return Result(ok=False, status_code=status_code, error=f"LINE HTTP {status_code}")
    if status_code in (401, 403):
        return Result(ok=False, permanent=True, status_code=status_code,
                      error="LINE refused the channel access token (check LINE_CHANNEL_ACCESS_TOKEN)")
    return Result(ok=False, permanent=True, status_code=status_code,
                  error=f"LINE HTTP {status_code}: {detail}".rstrip(": "))


def line_sender(session_factory, *, simulate: bool = False, transport=None, now=None) -> Sender:
    """I2: replies to link codes, documents sent to linked customers, and news of an order or a payment."""
    from app.services import line_order_service, line_service, payment_notice_service

    call = transport or line_service.http_transport
    clock = now or _now

    def send(message: Claimed) -> Result:
        if not simulate and not settings.line_configured:
            return Result(ok=False, permanent=True,
                          error="LINE is not set up on this server (LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN)")
        payload = message.payload or {}
        if message.event_type == line_service.REPLY_EVENT:
            received = payload.get("received_at")
            try:
                age = (clock() - datetime.fromisoformat(str(received).replace("Z", "+00:00"))).total_seconds()
            except ValueError:
                age = None
            if age is None or age > line_service.REPLY_WINDOW_SECONDS:
                return Result(ok=False, cancel=True, error="The reply window (about 1 minute) passed")
            if simulate:
                return Result(ok=True, simulated=True)
            path = "/v2/bot/message/reply"
            body = {"replyToken": payload.get("reply_token"),
                    "messages": [{"type": "text", "text": payload.get("text") or ""}]}
            retry_key = None
        elif build := {line_service.DOCUMENT_EVENT: line_service.build_push,
                       line_order_service.ORDER_EVENT: line_order_service.build_push,
                       payment_notice_service.PAYMENT_EVENT: payment_notice_service.build_push}.get(message.event_type):
            created = message.created_at
            if created is not None and clock() - (created if created.tzinfo else created.replace(
                    tzinfo=timezone.utc)) > line_service.PUSH_RETRY_WINDOW:
                return Result(ok=False, permanent=True,
                              error="Not retried after 23 hours (LINE keeps the retry key for 24 hours); "
                                    "send it again instead")
            try:
                with session_factory() as db:
                    to, text = build(db, payload)
            except line_service.CancelSend as exc:
                return Result(ok=False, cancel=True, error=str(exc))
            if simulate:
                return Result(ok=True, simulated=True)
            path = "/v2/bot/message/push"
            body = {"to": to, "messages": [{"type": "text", "text": text}]}
            retry_key = message.event_id  # the same key on every attempt: LINE sends it once
        else:
            return Result(ok=False, permanent=True, error=f"Unknown LINE event {message.event_type}")
        try:
            status_code, answer = call(path, body, retry_key)
        except httpx.TimeoutException:
            return Result(ok=False, error=f"No answer from LINE within {settings.webhook_timeout_seconds:g} s")
        except httpx.HTTPError as exc:
            return Result(ok=False, error=f"{type(exc).__name__}: {exc}"[:300])
        if message.event_type == line_service.REPLY_EVENT and not 200 <= status_code < 300:
            # A reply token works once and only briefly: retrying cannot help.
            result = _line_result(status_code, answer)
            return Result(ok=False, permanent=True, status_code=status_code, error=result.error)
        return _line_result(status_code, answer)

    return send


def _messenger_result(status_code: int, answer: dict) -> Result:
    """What an answer of the Send API means for the outbox. Meta has no retry key, so a message whose answer
    got lost can arrive twice."""
    from app.services.messenger_api import error_of

    if 200 <= status_code < 300:
        return Result(ok=True, status_code=status_code)
    error = error_of(answer)
    code, detail = error.get("code"), str(error.get("message") or "")[:200]
    if status_code >= 500 or status_code == 429 or error.get("is_transient") is True or code in (1, 2, 4, 32, 613):
        return Result(ok=False, status_code=status_code, error=f"Meta is busy: {detail}".rstrip(": "))
    known = {190: "Meta refused the Page access token (check MESSENGER_PAGE_ACCESS_TOKEN)",
             551: "This person can't be reached in Messenger now; they may have blocked the Page",
             1545041: "Meta says more than 24 hours have passed; answer by hand in the Page's inbox"}
    said = known.get(error.get("error_subcode")) or known.get(code) or f"Meta error {code or status_code}: {detail}".rstrip(": ")
    return Result(ok=False, permanent=True, status_code=status_code, error=said)


def messenger_sender(session_factory, *, simulate: bool = False, transport=None, now=None) -> Sender:
    """Answers to buttons in Messenger, and news of an order or a payment."""
    from app.services import (
        customer_chat, line_order_service, messenger_api, messenger_service, payment_notice_service,
    )

    call = transport or messenger_api.http_transport
    clock = now or _now
    news = {f"messenger.{part.ABOUT}": part for part in (line_order_service, payment_notice_service)}

    def body_of(db, message: Claimed) -> dict:
        if message.event_type == messenger_service.REPLY_EVENT:
            return messenger_service.build_answer(db, message.payload, message.created_at, clock())
        user_id = news[message.event_type].recipient_of(db, message.payload, customer_chat.FACEBOOK)
        until = customer_chat.contact_of(db, user_id).last_message_at + customer_chat.MESSENGER_WINDOW
        return messenger_api.message_body(user_id, message.payload, answer=False, until=until, now=clock())

    def send(message: Claimed) -> Result:
        if not simulate and not settings.messenger_configured:
            return Result(ok=False, permanent=True, error="Messenger is not set up on this server (MESSENGER_...)")
        if message.event_type != messenger_service.REPLY_EVENT and message.event_type not in news:
            return Result(ok=False, permanent=True, error=f"Unknown Messenger event {message.event_type}")
        try:
            with session_factory() as db:
                body = body_of(db, message)
        except customer_chat.CancelSend as exc:
            return Result(ok=False, cancel=True, error=str(exc))
        if simulate:
            return Result(ok=True, simulated=True)
        try:
            result = _messenger_result(*call("POST", f"/{settings.messenger_page_id}/messages", body))
        except httpx.TimeoutException:
            return Result(ok=False, error=f"No answer from Meta within {settings.webhook_timeout_seconds:g} s")
        except httpx.HTTPError as exc:
            return Result(ok=False, error=f"{type(exc).__name__}: {exc}"[:300])
        if result.ok and message.event_type == messenger_service.REPLY_EVENT:
            try:
                messenger_service.learn_name(session_factory, message.payload["contact_id"], call)
            except Exception as exc:  # the answer is out; the name is a help only
                logger.warning(f"OUTBOX | Facebook name not read: {type(exc).__name__}")
        return result

    return send


def _no_sender(message: Claimed) -> Result:
    return Result(ok=False, permanent=True, error=f"No sender for channel {message.channel}")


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
        elif result.permanent or row.attempts >= settings.outbox_max_attempts:
            row.status = "DEAD"
            row.last_error = (result.error or "Failed")[:500]
        else:
            row.status = "PENDING"
            row.next_attempt_at = now + backoff(row.attempts)
            row.last_error = (result.error or "Failed")[:500]
        db.commit()
        return row.status


def dispatch_due(session_factory=None, *, mode: str | None = None, sender: Sender | None = None,
                 now: datetime | None = None, limit: int | None = None, email_transport=None,
                 line_transport=None, messenger_transport=None) -> dict[str, int]:
    """Send one batch of due messages; returns a count per final status.

    ``sender`` replaces the webhook sender, ``email_transport`` the SMTP call,
    ``line_transport`` the Messaging API call and ``messenger_transport`` the
    Graph API call (tests); all are ignored in ``simulate`` mode.
    """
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
        if mode == "simulate":
            senders = {"webhook": _simulate, "email": email_sender(session_factory, simulate=True),
                       "line": line_sender(session_factory, simulate=True, now=clock),
                       "messenger": messenger_sender(session_factory, simulate=True, now=clock)}
        else:
            if sender is None:
                client = httpx.Client(timeout=settings.webhook_timeout_seconds, follow_redirects=False)
                sender = http_sender(client)
            senders = {"webhook": sender, "email": email_sender(session_factory, transport=email_transport),
                       "line": line_sender(session_factory, transport=line_transport, now=clock),
                       "messenger": messenger_sender(session_factory, transport=messenger_transport, now=clock)}

        def send(message: Claimed) -> Result:
            return senders.get(message.channel, _no_sender)(message)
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
