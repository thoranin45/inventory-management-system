"""I1: email business documents (the PDF attached) through the I0 outbox.

* :func:`queue_document_service` checks the document can be sent and adds one
  ``outbox_messages`` row (channel ``email``). Nothing is sent in the request.
* The outbox dispatcher builds the email when it sends it (:func:`build_message`),
  so the PDF is rendered from the document as it is then. A document voided in
  between is not sent (the message is cancelled).
* ``OUTBOUND_MODE`` decides what happens: ``off`` refuses to queue, ``simulate``
  builds the whole email (PDF included) without connecting to any server,
  ``live`` sends it through SMTP.

Addresses live only in the queued message (needed to send it). The audit log
records how many recipients a document went to, not who they are.
"""
from __future__ import annotations

import smtplib
import ssl
import uuid
from datetime import datetime, timezone
from email.headerregistry import Address
from email import policy as email_policy
from email.message import EmailMessage
from email.utils import format_datetime
from typing import NoReturn

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, CompanyProfile, OutboxMessage, User
from app.services.document_pdf import KINDS, DocumentKind, party_of
from app.services.outbox_service import jsonable

DOCUMENT_EVENT = "email.document"
TEST_EVENT = "email.test"
HISTORY_LIMIT = 20
FALLBACK_FROM = "no-reply@ims.invalid"  # simulate mode without EMAIL_FROM; never used to send


class CancelSend(Exception):
    """The message must not be sent any more (its document was voided or deleted)."""


def _fail(status_code: int, message: str) -> NoReturn:
    raise HTTPException(status_code=status_code, detail=message)


# ------------------------------------------------------------------ settings


def email_status() -> dict:
    return {
        "mode": settings.outbound_mode,
        "configured": settings.email_configured,
        "from_address": settings.email_from,
        "from_name": settings.email_from_name,
        "reply_to": settings.email_reply_to,
        "host": settings.smtp_host,
        "port": settings.smtp_port,
        "security": settings.smtp_security,
    }


def _require_sending() -> None:
    if settings.outbound_mode == "off":
        _fail(status.HTTP_409_CONFLICT, "Sending is turned off on this server (OUTBOUND_MODE=off)")
    if settings.outbound_mode == "live" and not settings.email_configured:
        _fail(status.HTTP_409_CONFLICT, "Email is not set up on this server (SMTP_HOST and EMAIL_FROM)")


# ------------------------------------------------------------------ documents


def _kind(key: str) -> DocumentKind:
    kind = KINDS.get(key)
    if kind is None:
        _fail(422, f"Unknown document kind: {key}")
    return kind


def _document(db: Session, kind: DocumentKind, doc_id: int, *, lock: bool = False):
    query = select(kind.model).where(kind.model.id == doc_id)
    document = db.execute(query.with_for_update() if lock else query).scalar_one_or_none()
    if document is None:
        _fail(status.HTTP_404_NOT_FOUND, f"{kind.label_en} not found")
    return document


def _company_name(db: Session) -> str | None:
    profile = db.get(CompanyProfile, 1)
    if profile is None:
        return None
    return profile.legal_name_th or profile.legal_name_en


def defaults_service(db: Session, kind_key: str, doc_id: int) -> dict:
    """What the "email this document" form starts with."""
    kind = _kind(kind_key)
    document = _document(db, kind, doc_id)
    number = kind.number(document)
    party_name, party_email = party_of(db, kind, document)
    company = _company_name(db)
    subject = f"{kind.label_th} {number}" + (f" - {company}" if company else "")
    lines = [f"เรียน {party_name or 'ผู้เกี่ยวข้อง'}", "",
             f"{company + ' ' if company else ''}ขอส่ง{kind.label_th} เลขที่ {number} ตามไฟล์แนบ", "", "ขอบคุณ"]
    if company:
        lines.append(company)
    return {
        "kind": kind.key,
        "doc_id": document.id,
        "number": number,
        "status": document.status,
        "sendable": document.status in kind.sendable,
        "party": kind.party,
        "party_name": party_name,
        "to": [party_email] if party_email else [],
        "subject": subject,
        "message": "\n".join(lines),
        "email": email_status(),
    }


def email_view(message: OutboxMessage) -> dict:
    payload = message.payload or {}
    return {
        "id": message.id,
        "event_type": message.event_type,
        "kind": payload.get("kind"),
        "doc_id": payload.get("doc_id"),
        "number": payload.get("number"),
        "to": payload.get("to", []),
        "cc": payload.get("cc", []),
        "subject": payload.get("subject"),
        "requested_by": payload.get("requested_by"),
        "status": message.status,
        "attempts": message.attempts,
        "last_error": message.last_error,
        "created_at": jsonable(message.created_at),
        "sent_at": jsonable(message.sent_at),
    }


def queue_document_service(db: Session, data, user: User) -> dict:
    _require_sending()
    kind = _kind(data.kind)
    with UnitOfWork(db):
        document = _document(db, kind, data.doc_id, lock=True)  # waits for a void in progress
        if document.status not in kind.sendable:
            _fail(status.HTTP_409_CONFLICT,
                  f"This {kind.label_en.lower()} is {document.status}; only an issued one that is not voided "
                  "can be emailed")
        number = kind.number(document)
        message = OutboxMessage(
            channel="email", event_type=DOCUMENT_EVENT, event_id=uuid.uuid4(),
            payload={"kind": kind.key, "doc_id": document.id, "number": number, "to": list(data.to),
                     "cc": list(data.cc), "subject": data.subject, "message": data.message,
                     "requested_by": user.username},
        )
        db.add(message)
        db.flush()
        recipients = len(data.to) + len(data.cc)
        db.add(AuditLog(username=user.username, action="EMAIL_DOCUMENT", table_name=kind.model.__tablename__,
                        record_id=document.id,
                        description=f"Queued {number} to {recipients} recipient(s) (outbox message {message.id})"))
    db.refresh(message)
    return email_view(message)


def history_service(db: Session, kind_key: str, doc_id: int) -> list[dict]:
    kind = _kind(kind_key)
    rows = db.execute(
        select(OutboxMessage)
        .where(OutboxMessage.channel == "email", OutboxMessage.event_type == DOCUMENT_EVENT,
               OutboxMessage.payload["kind"].astext == kind.key,
               OutboxMessage.payload["doc_id"].astext == str(doc_id))
        .order_by(OutboxMessage.created_at.desc(), OutboxMessage.id.desc())
        .limit(HISTORY_LIMIT)
    ).scalars().all()
    return [email_view(m) for m in rows]


def queue_test_service(db: Session, to: str, user: User) -> dict:
    _require_sending()
    with UnitOfWork(db):
        message = OutboxMessage(
            channel="email", event_type=TEST_EVENT, event_id=uuid.uuid4(),
            payload={"to": [to], "cc": [], "subject": "IMS: อีเมลทดสอบ / test email",
                     "message": "อีเมลนี้ส่งจากระบบ IMS เพื่อทดสอบการตั้งค่าอีเมล\n"
                                "This email was sent by IMS to test the email settings.",
                     "requested_by": user.username},
        )
        db.add(message)
        db.flush()
        db.add(AuditLog(username=user.username, action="TEST_EMAIL", table_name="outbox_messages",
                        record_id=message.id, description="Queued a test email"))
    db.refresh(message)
    return email_view(message)


# ------------------------------------------------------------------ building and sending


# Headers fold only past RFC 5322's 998-character line limit. Python's folder
# splits long Thai encoded words badly (it adds spaces inside the name or the
# subject, and differs between 3.12 patch releases), so we never let it fold one.
MESSAGE_POLICY = email_policy.SMTP.clone(max_line_length=998)


def _sender_address() -> Address:
    addr = settings.email_from or FALLBACK_FROM
    username, _, domain = addr.partition("@")
    return Address(display_name=settings.email_from_name or "", username=username, domain=domain)


def build_message(db: Session, message_id: int, event_type: str, payload: dict) -> EmailMessage:
    """The email as it will be sent. Raises :class:`CancelSend` when it must not go out."""
    sender = _sender_address()
    msg = EmailMessage(policy=MESSAGE_POLICY)
    msg["From"] = sender
    msg["To"] = ", ".join(payload.get("to") or [])
    if payload.get("cc"):
        msg["Cc"] = ", ".join(payload["cc"])
    if settings.email_reply_to:
        msg["Reply-To"] = settings.email_reply_to
    msg["Subject"] = payload.get("subject") or ""
    msg["Date"] = format_datetime(datetime.now(timezone.utc))
    # Stable per queued message: a retry after a lost answer carries the same id.
    msg["Message-ID"] = f"<ims-outbox-{message_id}@{sender.domain or 'ims.invalid'}>"
    msg.set_content(payload.get("message") or "")
    if event_type == DOCUMENT_EVENT:
        kind = KINDS.get(payload.get("kind", ""))
        if kind is None:
            raise CancelSend(f"Unknown document kind {payload.get('kind')!r}")
        document = db.get(kind.model, payload.get("doc_id"))
        if document is None:
            raise CancelSend(f"{kind.label_en} no longer exists")
        if document.status not in kind.sendable:
            raise CancelSend(f"{kind.label_en} is {document.status}; not sent")
        number = kind.number(document) or payload.get("number") or kind.key
        msg.add_attachment(kind.render(db, document), maintype="application", subtype="pdf",
                           filename=f"{number}.pdf")
    return msg


def recipients_of(msg: EmailMessage) -> list[str]:
    return [a.addr_spec for field in ("To", "Cc") for a in (msg[field].addresses if msg[field] else ())]


def smtp_send(msg: EmailMessage) -> None:
    """Send through the configured SMTP server (``OUTBOUND_MODE=live`` only)."""
    context = ssl.create_default_context()
    timeout = settings.smtp_timeout_seconds
    if settings.smtp_security == "ssl":
        server: smtplib.SMTP = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=timeout,
                                                 context=context)
    else:
        server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=timeout)
    with server:
        server.ehlo()
        if settings.smtp_security == "starttls":
            server.starttls(context=context)
            server.ehlo()
        if settings.smtp_username:
            server.login(settings.smtp_username, settings.smtp_password or "")
        server.send_message(msg, to_addrs=recipients_of(msg))
