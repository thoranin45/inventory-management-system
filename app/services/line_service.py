"""I2: the shop's LINE Official Account (Messaging API).

* **Linking.** An admin makes a one-time link code for a customer
  (``IMS-XXXX-XXXX``) and gives it to the person, who adds the shop's OA and
  sends the code in the chat. LINE calls our webhook (:func:`handle_webhook`,
  signed with the channel secret); the code tells us which customer the LINE
  user is, and their LINE user id is stored on the customer. Staff never type
  or see that id. Only an HMAC of each code is stored.
* **Sending documents.** :func:`queue_document_service` makes a
  :class:`~app.models.DocumentLink` (a link to the PDF that expires) and adds
  one ``outbox_messages`` row (channel ``line``). LINE cannot carry a PDF
  file, so the message carries the link. The dispatcher builds the text when
  it sends it; a document voided in between, or a customer who unlinked or
  blocked the OA, is not sent (cancelled).
* **Replies.** The webhook answers a link code with a reply message (free;
  the reply token works for about one minute), queued in the outbox too.

``OUTBOUND_MODE`` decides what happens to queued messages: ``off`` refuses to
queue documents (and sends no replies), ``simulate`` builds everything
without calling LINE, ``live`` calls the Messaging API.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Callable, NoReturn
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, CompanyProfile, Customer, DocumentLink, LineLinkCode, MessengerContact, OutboxMessage, User
from app.services.customer_chat import LINE, LINE_USER_ID, Account, CancelSend, linked_id
from app.services.document_pdf import KINDS, DocumentKind
from app.services.outbox_service import jsonable

REPLY_EVENT = "line.reply"
DOCUMENT_EVENT = "line.document"
LINE_API = "https://api.line.me"
WEBHOOK_PATH = "/api/line/webhook"  # the Next.js route that forwards to FastAPI
DOCUMENT_PATH = "/d/"               # the Next.js route that serves a document link
HISTORY_LIMIT = 20

# Link codes: 8 symbols from 32 (no 0/O, 1/I), shown as IMS-XXXX-XXXX.
CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
CODE_LENGTH = 8
CODE_PREFIX = "IMS"
_CODE_RE = re.compile(f"[{CODE_ALPHABET}]{{{CODE_LENGTH}}}")
MAX_CODE_TEXT = 40  # longer chat messages are never a code

# A reply token works for about a minute after the event; past this, skip.
REPLY_WINDOW_SECONDS = 50
# LINE remembers an X-Line-Retry-Key for 24 hours; a retry after that could
# deliver twice, so a push is not retried past this age.
PUSH_RETRY_WINDOW = timedelta(hours=23)
MAX_WEBHOOK_EVENTS = 100

THAI_TZ = timezone(timedelta(hours=7))  # Thailand has no daylight saving
BUDDHIST_ERA_OFFSET = 543
_MONTHS_TH = ("ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.")

APP = {"LINE": "LINE", "FACEBOOK": "Facebook"}  # what each channel is called

NOT_FOR_WALK_IN = "This customer stands for everybody without a name, so it can't be linked to LINE or Facebook"

TEXT_LINKED = "เชื่อมต่อ LINE {company}เรียบร้อยแล้ว\nต่อไปเอกสาร เช่น ใบเสนอราคา ใบแจ้งหนี้ และใบเสร็จรับเงิน จะส่งถึงคุณทางนี้"
TEXT_ALREADY = "บัญชี LINE นี้เชื่อมต่อไว้แล้ว"
TEXT_INVALID = "รหัสเชื่อมต่อไม่ถูกต้องหรือหมดอายุแล้ว กรุณาขอรหัสใหม่จากร้าน"


def _fail(status_code: int, message: str) -> NoReturn:
    raise HTTPException(status_code=status_code, detail=message)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


# ------------------------------------------------------------------ settings


def add_friend_url() -> str | None:
    basic_id = settings.line_oa_basic_id
    return f"https://line.me/R/ti/p/{quote(basic_id)}" if basic_id else None


def line_status() -> dict:
    base = settings.public_base_url
    return {
        "mode": settings.outbound_mode,
        "configured": settings.line_configured,
        "oa_basic_id": settings.line_oa_basic_id,
        "add_friend_url": add_friend_url(),
        "public_base_url": base,
        "webhook_url": f"{base}{WEBHOOK_PATH}" if base else None,
        "document_link_days": settings.document_link_days,
        "link_code_days": settings.line_link_code_days,
    }


def _company_name(db: Session) -> str | None:
    profile = db.get(CompanyProfile, 1)
    if profile is None:
        return None
    return profile.legal_name_th or profile.legal_name_en


def _audit(db: Session, username: str, action: str, table: str, record_id: int | None, description: str) -> None:
    db.add(AuditLog(username=username, action=action, table_name=table, record_id=record_id,
                    description=description))


# ------------------------------------------------------------------ link codes


def code_hash(code: str) -> str:
    """HMAC of a normalized code with the server key: the table alone cannot be used to link."""
    return hmac.new(settings.secret_key.encode(), f"ims-line-link:{code}".encode(), hashlib.sha256).hexdigest()


def format_code(code: str) -> str:
    return f"{CODE_PREFIX}-{code[:4]}-{code[4:]}"


def parse_code(text: str) -> tuple[str, bool] | None:
    """``(code, had_prefix)`` when a chat message looks like a link code, else ``None``."""
    if not text or len(text) > MAX_CODE_TEXT:
        return None
    compact = re.sub(r"[\s\-_.]", "", text.upper())
    had_prefix = compact.startswith(CODE_PREFIX)
    if had_prefix:
        compact = compact[len(CODE_PREFIX):]
    if not _CODE_RE.fullmatch(compact):
        return None
    return compact, had_prefix


def _customer(db: Session, customer_id: int, *, lock: bool = False) -> Customer:
    query = select(Customer).where(Customer.id == customer_id)
    customer = db.execute(query.with_for_update() if lock else query).scalar_one_or_none()
    if customer is None:
        _fail(status.HTTP_404_NOT_FOUND, "Customer not found")
    return customer


def _revoke_open_codes(db: Session, customer_id: int, now: datetime) -> None:
    db.execute(update(LineLinkCode)
               .where(LineLinkCode.customer_id == customer_id, LineLinkCode.used_at.is_(None),
                      LineLinkCode.revoked_at.is_(None))
               .values(revoked_at=now))


def _open_code(db: Session, customer_id: int, now: datetime) -> LineLinkCode | None:
    return db.execute(
        select(LineLinkCode).where(LineLinkCode.customer_id == customer_id, LineLinkCode.used_at.is_(None),
                                   LineLinkCode.revoked_at.is_(None), LineLinkCode.expires_at > now)
    ).scalar_one_or_none()


def customer_line_service(db: Session, customer_id: int) -> dict:
    customer = _customer(db, customer_id)
    code = _open_code(db, customer_id, _now())
    facebook = customer.messenger_user_id and db.scalar(
        select(MessengerContact.name).where(MessengerContact.user_id == customer.messenger_user_id))
    return {
        "customer_id": customer.id,
        "status": customer.line_status,
        "can_link": not customer.stands_for_everybody,
        "linked_at": jsonable(customer.line_linked_at),
        "unfollowed_at": jsonable(customer.line_unfollowed_at),
        "open_code_expires_at": jsonable(code.expires_at) if code else None,
        "line": line_status(),
        "messenger": {"configured": settings.messenger_configured, "status": customer.messenger_status,
                      "linked_at": jsonable(customer.messenger_linked_at), "name": facebook},
    }


def create_link_code_service(db: Session, customer_id: int, user: User) -> dict:
    """A new one-time code for this customer; any older open code stops working."""
    now = _now()
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    with UnitOfWork(db):
        customer = _customer(db, customer_id, lock=True)
        if customer.stands_for_everybody:
            _fail(status.HTTP_409_CONFLICT, NOT_FOR_WALK_IN)
        _revoke_open_codes(db, customer.id, now)
        row = LineLinkCode(customer_id=customer.id, code_hash=code_hash(code), created_by=user.username,
                           created_at=now, expires_at=now + timedelta(days=settings.line_link_code_days))
        db.add(row)
        db.flush()
        _audit(db, user.username, "LINE_LINK_CODE", "customers", customer.id,
               f"Made a LINE link code (#{row.id}) for customer {customer.id}")
    return {
        "customer_id": customer_id,
        "code": format_code(code),
        "expires_at": jsonable(row.expires_at),
        "line": line_status(),
    }


def unlink_service(db: Session, customer_id: int, user: User, channel: str = LINE) -> dict:
    now = _now()
    with UnitOfWork(db):
        customer = _customer(db, customer_id, lock=True)
        was = customer.line_status if channel == LINE else customer.messenger_status
        if channel == LINE:
            customer.line_user_id = customer.line_linked_at = customer.line_unfollowed_at = None
        else:
            customer.messenger_user_id = customer.messenger_linked_at = None
        _revoke_open_codes(db, customer.id, now)
        _audit(db, user.username, f"{channel}_UNLINK", "customers", customer.id,
               f"Removed the {APP[channel]} link of customer {customer.id} (was {was})")
    return customer_line_service(db, customer_id)


# ------------------------------------------------------------------ webhook


def signature_of(body: bytes, secret: str) -> str:
    """``X-Line-Signature``: base64 of the HMAC-SHA256 of the raw body with the channel secret."""
    return base64.b64encode(hmac.new(secret.encode(), body, hashlib.sha256).digest()).decode()


def _queue_reply(db: Session, reply_token: str | None, text: str) -> None:
    if not reply_token or settings.outbound_mode == "off":
        return
    db.add(OutboxMessage(channel="line", event_type=REPLY_EVENT, event_id=uuid.uuid4(),
                         payload={"reply_token": reply_token, "text": text, "received_at": jsonable(_now())}))


def _follow(db: Session, user_id: str, *, followed: bool) -> int:
    with UnitOfWork(db):
        result = db.execute(update(Customer).where(Customer.line_user_id == user_id)
                            .values(line_unfollowed_at=None if followed else _now()))
    return result.rowcount or 0


def link_account(db: Session, customer: Customer, account: Account, by: str, how: str) -> None:
    """From now on this account sees the customer's bills, and gets their documents in LINE. The caller owns
    the transaction, holds the customer's row and knows that the account is theirs."""
    if account.channel == LINE:
        customer.line_user_id = account.user_id
        customer.line_linked_at = _now()
        customer.line_unfollowed_at = None
    else:
        customer.messenger_user_id = account.user_id
        customer.messenger_linked_at = _now()
    _audit(db, by, f"{account.channel}_LINKED", "customers", customer.id,
           f"Customer {customer.id} linked to {APP[account.channel]} {how}")


def link_from_order(db: Session, customer: Customer, account: Account, by: str, chat_order_id: int) -> None:
    """Staff say the account an order came from is this customer's. A link that is there is not replaced."""
    if customer.stands_for_everybody:
        _fail(status.HTTP_409_CONFLICT, NOT_FOR_WALK_IN)
    linked = linked_id(customer, account.channel)
    if linked == account.user_id:
        return
    if linked is not None:
        _fail(status.HTTP_409_CONFLICT, f"This customer is already linked to another {APP[account.channel]} account")
    _revoke_open_codes(db, customer.id, _now())
    link_account(db, customer, account, by, f"from chat order {chat_order_id}")


def use_link_code(db: Session, account: Account, code: str, by: str) -> str:
    """Link the account to the code's customer: ``linked``, ``already`` (this account used it),
    ``invalid``, or ``unknown`` when there was never such a code. The caller owns the transaction."""
    now = _now()
    row = db.execute(select(LineLinkCode).where(LineLinkCode.code_hash == code_hash(code))
                     .with_for_update()).scalar_one_or_none()
    if row is None:
        return "unknown"
    if row.used_at is not None:
        linked = db.get(Customer, row.customer_id)
        return "already" if linked is not None and linked_id(linked, account.channel) == account.user_id else "invalid"
    if row.revoked_at is not None or _aware(row.expires_at) <= now:
        return "invalid"
    customer = db.execute(select(Customer).where(Customer.id == row.customer_id).with_for_update()).scalar_one()
    if customer.stands_for_everybody:  # a code made before it was the walk-in customer
        return "invalid"
    row.used_at = now
    link_account(db, customer, account, by, f"with code #{row.id}")
    return "linked"


def _link_text(db: Session, user_id: str, text: str, reply_token: str | None) -> str | None:
    parsed = parse_code(text)
    if parsed is None:
        return None  # an ordinary chat message: staff answer it in LINE OA Manager
    code, had_prefix = parsed
    with UnitOfWork(db):
        outcome = use_link_code(db, Account(LINE, user_id), code, "line-webhook")
        if outcome == "unknown":
            outcome = "invalid" if had_prefix else None
        if outcome == "linked":
            company = _company_name(db)
            _queue_reply(db, reply_token, TEXT_LINKED.format(company=f"กับ {company} " if company else ""))
        elif outcome == "already":
            _queue_reply(db, reply_token, TEXT_ALREADY)
        elif outcome == "invalid":
            _queue_reply(db, reply_token, TEXT_INVALID)
    return outcome


def handle_webhook(db: Session, body: bytes, signature: str | None) -> dict:
    """Check that LINE sent this, then act on each event. Returns counts per outcome."""
    if not settings.line_configured:
        _fail(status.HTTP_404_NOT_FOUND, "LINE is not set up on this server")
    expected = signature_of(body, settings.line_channel_secret)
    if not signature or not hmac.compare_digest(signature.encode(), expected.encode()):
        _fail(status.HTTP_401_UNAUTHORIZED, "Invalid LINE signature")
    try:
        data = json.loads(body)
    except ValueError:
        _fail(status.HTTP_400_BAD_REQUEST, "The body is not JSON")
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        _fail(status.HTTP_400_BAD_REQUEST, "No events list")
    counts: dict[str, int] = {}
    for event in events[:MAX_WEBHOOK_EVENTS]:
        if not isinstance(event, dict):
            continue
        source = event.get("source") or {}
        user_id = source.get("userId") if isinstance(source, dict) else None
        if not (isinstance(source, dict) and source.get("type") == "user"
                and isinstance(user_id, str) and LINE_USER_ID.fullmatch(user_id)):
            continue  # groups, rooms, or no user: nothing to link
        kind = event.get("type")
        outcome = None
        if kind == "follow":
            outcome = "follow" if _follow(db, user_id, followed=True) else None
        elif kind == "unfollow":
            outcome = "unfollow" if _follow(db, user_id, followed=False) else None
        elif kind == "message":
            message = event.get("message") or {}
            if isinstance(message, dict) and message.get("type") == "text" and isinstance(message.get("text"), str):
                reply_token = event.get("replyToken") if isinstance(event.get("replyToken"), str) else None
                outcome = _link_text(db, user_id, message["text"], reply_token)
        if outcome:
            counts[outcome] = counts.get(outcome, 0) + 1
    return counts


# ------------------------------------------------------------------ document links


def signed_id(purpose: str, record_id: int) -> str:
    """The secret part of a customer's link: derived from the server key and the id, never stored."""
    mac = hmac.new(settings.secret_key.encode(), f"{purpose}:{record_id}".encode(), hashlib.sha256).digest()
    return f"{record_id}-{base64.urlsafe_b64encode(mac).decode().rstrip('=')[:32]}"


def id_of(purpose: str, token: str) -> int | None:
    match = re.fullmatch(r"(\d{1,18})-[A-Za-z0-9_-]{32}", token or "")
    if match is None:
        return None
    record_id = int(match.group(1))
    return record_id if hmac.compare_digest(signed_id(purpose, record_id).encode(), token.encode()) else None


def link_token(link_id: int) -> str:
    return signed_id("ims-document-link", link_id)


def document_url(link_id: int) -> str:
    if not settings.public_base_url:
        raise CancelSend("PUBLIC_BASE_URL is not set")
    return f"{settings.public_base_url}{DOCUMENT_PATH}{link_token(link_id)}"


def _link_id_of(token: str) -> int | None:
    return id_of("ims-document-link", token)


def link_view(link: DocumentLink, now: datetime | None = None) -> dict:
    now = now or _now()
    if link.revoked_at is not None:
        state = "REVOKED"
    elif _aware(link.expires_at) <= now:
        state = "EXPIRED"
    else:
        state = "ACTIVE"
    return {
        "id": link.id, "kind": link.kind, "doc_id": link.doc_id, "state": state,
        "created_by": link.created_by, "created_at": jsonable(link.created_at),
        "expires_at": jsonable(link.expires_at), "revoked_at": jsonable(link.revoked_at),
        "revoked_by": link.revoked_by, "open_count": link.open_count,
        "last_opened_at": jsonable(link.last_opened_at),
    }


def open_document_service(db: Session, token: str) -> tuple[bytes, str]:
    """The PDF behind a document link (public: the token is the permission)."""
    link_id = _link_id_of(token)
    if link_id is None:
        _fail(status.HTTP_404_NOT_FOUND, "Link not found")
    now = _now()
    with UnitOfWork(db):
        link = db.execute(select(DocumentLink).where(DocumentLink.id == link_id)
                          .with_for_update()).scalar_one_or_none()
        if link is None:
            _fail(status.HTTP_404_NOT_FOUND, "Link not found")
        if link.revoked_at is not None:
            _fail(status.HTTP_410_GONE, "This link was cancelled by the shop")
        if _aware(link.expires_at) <= now:
            _fail(status.HTTP_410_GONE, "This link has expired")
        kind = KINDS[link.kind]
        document = db.get(kind.model, link.doc_id)
        if document is None or document.status not in kind.sendable:
            _fail(status.HTTP_410_GONE, "This document was cancelled")
        pdf = kind.render(db, document)
        link.open_count = (link.open_count or 0) + 1
        link.last_opened_at = now
    return pdf, f"{kind.number(document) or kind.key}.pdf"


def new_document_link(db: Session, kind_key: str, doc_id: int, customer_id: int, user: User) -> DocumentLink:
    now = _now()
    link = DocumentLink(kind=kind_key, doc_id=doc_id, customer_id=customer_id, created_by=user.username,
                        created_at=now, expires_at=now + timedelta(days=settings.document_link_days))
    db.add(link)
    db.flush()
    return link


def links_service(db: Session, kind_key: str, doc_id: int) -> list[dict]:
    kind = _customer_kind(kind_key)
    now = _now()
    rows = db.execute(select(DocumentLink).where(DocumentLink.kind == kind.key, DocumentLink.doc_id == doc_id)
                      .order_by(DocumentLink.created_at.desc(), DocumentLink.id.desc())
                      .limit(HISTORY_LIMIT)).scalars().all()
    return [link_view(r, now) for r in rows]


def revoke_link_service(db: Session, link_id: int, user: User) -> dict:
    with UnitOfWork(db):
        link = db.execute(select(DocumentLink).where(DocumentLink.id == link_id)
                          .with_for_update()).scalar_one_or_none()
        if link is None:
            _fail(status.HTTP_404_NOT_FOUND, "Link not found")
        if link.revoked_at is None:
            link.revoked_at = _now()
            link.revoked_by = user.username
            _audit(db, user.username, "LINE_LINK_REVOKE", "document_links", link.id,
                   f"Cancelled the document link #{link.id} ({link.kind} {link.doc_id})")
    db.refresh(link)
    return link_view(link)


# ------------------------------------------------------------------ sending documents


def _customer_kind(key: str) -> DocumentKind:
    kind = KINDS.get(key)
    if kind is None:
        _fail(422, f"Unknown document kind: {key}")
    if kind.party != "customer":
        _fail(422, "Only documents for customers can be sent through LINE")
    return kind


def _document(db: Session, kind: DocumentKind, doc_id: int, *, lock: bool = False):
    query = select(kind.model).where(kind.model.id == doc_id)
    document = db.execute(query.with_for_update() if lock else query).scalar_one_or_none()
    if document is None:
        _fail(status.HTTP_404_NOT_FOUND, f"{kind.label_en} not found")
    return document


def _require_sending() -> None:
    if settings.outbound_mode == "off":
        _fail(status.HTTP_409_CONFLICT, "Sending is turned off on this server (OUTBOUND_MODE=off)")
    if settings.outbound_mode == "live" and not settings.line_configured:
        _fail(status.HTTP_409_CONFLICT,
              "LINE is not set up on this server (LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN)")
    if not settings.public_base_url:
        _fail(status.HTTP_409_CONFLICT,
              "PUBLIC_BASE_URL is not set: document links need the address customers reach this system at")


def _money(value) -> str:
    return format(Decimal(value or 0).quantize(Decimal("0.01")), ",f")


def thai_date(value) -> str:
    """2 ม.ค. 2570 (Buddhist-era year, like the Thai screens and PDFs)."""
    if isinstance(value, datetime):
        value = _aware(value).astimezone(THAI_TZ).date()
    return f"{value.day} {_MONTHS_TH[value.month - 1]} {value.year + BUDDHIST_ERA_OFFSET}"


def _facts(kind: DocumentKind, document) -> list[str]:
    """The lines a customer needs at a glance: amount and the date that matters."""
    lines: list[str] = []
    if kind.key == "quotation":
        lines.append(f"ยอดรวม {_money(document.grand_total)} บาท")
        if document.valid_until:
            lines.append(f"ยืนราคาถึง {thai_date(document.valid_until)}")
    elif kind.key == "invoice":
        lines.append(f"ยอดชำระ {_money(document.grand_total)} บาท")
        if document.due_date:
            lines.append(f"ครบกำหนด {thai_date(document.due_date)}")
    elif kind.key == "adjustment_note":
        lines.append(f"ยอดรวม {_money(document.grand_total)} บาท")
    elif kind.key == "billing_note":
        lines.append(f"ยอดวางบิล {_money(document.total_amount)} บาท")
        if document.payment_due_date:
            lines.append(f"กำหนดชำระ {thai_date(document.payment_due_date)}")
    elif kind.key == "payment_receipt":
        lines.append(f"รับชำระ {_money(document.amount_total)} บาท")
    return lines


def document_text(db: Session, kind: DocumentKind, document, *, url: str, expires_at, note: str | None) -> str:
    company = _company_name(db)
    lines: list[str] = []
    if note:
        lines += [note.strip(), ""]
    lines.append(f"{kind.label_th} เลขที่ {kind.number(document)}")
    if company:
        lines.append(f"จาก {company}")
    lines += _facts(kind, document)
    lines += ["", f"เปิดเอกสาร (ลิงก์ใช้ได้ถึง {thai_date(expires_at)}):", url]
    return "\n".join(lines)


def _customer_id(db: Session, kind: DocumentKind, document) -> int | None:
    return kind.party_id(db, document)


def defaults_service(db: Session, kind_key: str, doc_id: int) -> dict:
    """What the "send through LINE" form shows before sending."""
    kind = _customer_kind(kind_key)
    document = _document(db, kind, doc_id)
    customer_id = _customer_id(db, kind, document)
    customer = db.get(Customer, customer_id) if customer_id else None
    expires_at = _now() + timedelta(days=settings.document_link_days)
    preview_url = f"{settings.public_base_url or 'https://…'}{DOCUMENT_PATH}…"
    return {
        "kind": kind.key,
        "doc_id": document.id,
        "number": kind.number(document),
        "status": document.status,
        "sendable": document.status in kind.sendable,
        "customer_id": customer.id if customer else None,
        "customer_name": customer.customer_name if customer else None,
        "customer_line_status": customer.line_status if customer else "NONE",
        "preview": document_text(db, kind, document, url=preview_url, expires_at=expires_at, note=None),
        "line": line_status(),
    }


def message_view(message: OutboxMessage) -> dict:
    payload = message.payload or {}
    return {
        "id": message.id,
        "event_type": message.event_type,
        "kind": payload.get("kind"),
        "doc_id": payload.get("doc_id"),
        "number": payload.get("number"),
        "customer_id": payload.get("customer_id"),
        "customer_name": payload.get("customer_name"),
        "link_id": payload.get("link_id"),
        "requested_by": payload.get("requested_by"),
        "status": message.status,
        "attempts": message.attempts,
        "last_error": message.last_error,
        "created_at": jsonable(message.created_at),
        "sent_at": jsonable(message.sent_at),
    }


def queue_document_service(db: Session, data, user: User) -> dict:
    _require_sending()
    kind = _customer_kind(data.kind)
    with UnitOfWork(db):
        document = _document(db, kind, data.doc_id, lock=True)  # waits for a void in progress
        if document.status not in kind.sendable:
            _fail(status.HTTP_409_CONFLICT,
                  f"This {kind.label_en.lower()} is {document.status}; only an issued one that is not voided "
                  "can be sent")
        customer_id = _customer_id(db, kind, document)
        customer = db.execute(select(Customer).where(Customer.id == customer_id)
                              .with_for_update()).scalar_one_or_none() if customer_id else None
        if customer is None or customer.line_status == "NONE":
            _fail(status.HTTP_409_CONFLICT, "This customer has not linked LINE yet")
        if customer.line_status == "BLOCKED":
            _fail(status.HTTP_409_CONFLICT, "This customer blocked or removed the shop's LINE account")
        link = new_document_link(db, kind.key, document.id, customer.id, user)
        number = kind.number(document)
        message = OutboxMessage(
            channel="line", event_type=DOCUMENT_EVENT, event_id=uuid.uuid4(),
            # No LINE user id here: it is looked up when sending (an unlink in between stops it).
            payload={"kind": kind.key, "doc_id": document.id, "number": number, "customer_id": customer.id,
                     "customer_name": customer.customer_name, "link_id": link.id, "note": data.note,
                     "requested_by": user.username},
        )
        db.add(message)
        db.flush()
        _audit(db, user.username, "LINE_DOCUMENT", kind.model.__tablename__, document.id,
               f"Queued {number} to LINE (outbox message {message.id}, link #{link.id})")
    db.refresh(message)
    return message_view(message)


def history_service(db: Session, kind_key: str, doc_id: int) -> list[dict]:
    kind = _customer_kind(kind_key)
    rows = db.execute(
        select(OutboxMessage)
        .where(OutboxMessage.channel == "line", OutboxMessage.event_type == DOCUMENT_EVENT,
               OutboxMessage.payload["kind"].astext == kind.key,
               OutboxMessage.payload["doc_id"].astext == str(doc_id))
        .order_by(OutboxMessage.created_at.desc(), OutboxMessage.id.desc())
        .limit(HISTORY_LIMIT)
    ).scalars().all()
    return [message_view(m) for m in rows]


# ------------------------------------------------------------------ building and calling LINE


def build_push(db: Session, payload: dict) -> tuple[str, str]:
    """``(to, text)`` of a queued document message. Raises :class:`CancelSend` when it must not go out."""
    kind = KINDS.get(payload.get("kind", ""))
    if kind is None or kind.party != "customer":
        raise CancelSend(f"Unknown document kind {payload.get('kind')!r}")
    document = db.get(kind.model, payload.get("doc_id"))
    if document is None:
        raise CancelSend(f"{kind.label_en} no longer exists")
    if document.status not in kind.sendable:
        raise CancelSend(f"{kind.label_en} is {document.status}; not sent")
    customer = db.get(Customer, payload.get("customer_id"))
    if customer is None or not customer.line_user_id:
        raise CancelSend("The customer is no longer linked to LINE")
    if customer.line_unfollowed_at is not None:
        raise CancelSend("The customer blocked or removed the shop's LINE account")
    link = db.get(DocumentLink, payload.get("link_id"))
    if link is None or link.revoked_at is not None:
        raise CancelSend("The document link was cancelled")
    text = document_text(db, kind, document, url=document_url(link.id), expires_at=link.expires_at,
                         note=payload.get("note"))
    return customer.line_user_id, text


# A transport sends one JSON request to the Messaging API and returns
# (HTTP status, parsed JSON body or {}). Tests pass a fake.
Transport = Callable[[str, dict, "str | None"], tuple[int, dict]]


def http_transport(path: str, body: dict, retry_key: str | None) -> tuple[int, dict]:
    headers = {"Authorization": f"Bearer {settings.line_channel_access_token}",
               "Content-Type": "application/json"}
    if retry_key:
        headers["X-Line-Retry-Key"] = retry_key
    with httpx.Client(base_url=LINE_API, timeout=settings.webhook_timeout_seconds, follow_redirects=False) as client:
        response = client.post(path, content=json.dumps(body, ensure_ascii=False).encode(), headers=headers)
    try:
        parsed = response.json()
    except ValueError:
        parsed = {}
    return response.status_code, parsed if isinstance(parsed, dict) else {}
