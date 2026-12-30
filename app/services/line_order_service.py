"""News of an order to the customer who sent it in LINE.

Four things are told, and only about an order that came from a chat or the order page:

* ``received``: the order from the order page is in, with what was asked. Queued by the order itself.
* ``total``: the shop confirmed the order, and this is what it comes to. A person sends it.
* ``short``: some goods are not enough; the customer answers in the chat. A person sends it.
* ``shipped``: the goods left, with the parcel's number. Queued by the shipment itself; sent again
  by a person when the number comes later.

Each is one ``outbox_messages`` row (channel ``line``), sent by the dispatcher like a document is.
The row's event id is made from the order and the words, and is unique, so pressing twice tells
the customer once, while other words (a corrected parcel number) are a new message. The words are
kept with the row: what the person saw is what is sent.
"""
import uuid
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppException
from app.core.money import line_amount
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, ChatOrder, Customer, OutboxMessage, SalesOrder, User
from app.schemas.chat_order_schema import ShortStock
from app.services import line_service
from app.services.order_status_service import amounts, is_pickup, order_url

ORDER_EVENT = "line.order"
RECEIVED, TOTAL, SHORT, SHIPPED = "received", "total", "short", "shipped"
RECEIVED_A_DAY = 5  # to one LINE account
RECEIVED_LINES = 12  # LINE takes 5,000 characters, and a product's name can have 255
TELLABLE = {TOTAL: ("CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP"), SHIPPED: ("SHIPPED", "COMPLETED")}
FAILED = ("DEAD", "CANCELLED")
_NAMESPACE = uuid.UUID("5b0f1c52-6a53-4a5e-9a0b-6f1f0c2c7d11")


# ---------------------------------------------------------------- who is told


def _order_of(db: Session, row: ChatOrder) -> SalesOrder | None:
    return db.get(SalesOrder, row.sales_order_id) if row.sales_order_id else None


def _recipient(db: Session, row: ChatOrder) -> tuple[str | None, str]:
    """``(LINE user id, LINKED | BLOCKED | NONE)``: the account that sent the order, else the one linked
    to its customer. Whether a person blocked the shop is known only of a linked account."""
    user_id = line_service.account_of_order(row)
    if user_id is None:
        order = _order_of(db, row)
        customer = db.get(Customer, order.customer_id) if order and order.customer_id else None
        user_id = customer.line_user_id if customer else None
    if user_id is None:
        return None, "NONE"
    blocked = db.scalar(select(Customer.id).where(Customer.line_user_id == user_id,
                                                  Customer.line_unfollowed_at.is_not(None)).limit(1))
    return user_id, "BLOCKED" if blocked else "LINKED"


# ---------------------------------------------------------------- what is said


def _baht(value: Decimal) -> str:
    return f"{line_service._money(value)} บาท"


def _quantity(line: dict) -> str:
    return f"{Decimal(line['quantity']).normalize():,f} {line['unit'] or ''}".rstrip()


def _received_text(row: ChatOrder) -> str:
    each = [line_amount(Decimal(line["quantity"]), Decimal(line["unit_price"])) for line in row.lines]
    more = len(each) - RECEIVED_LINES
    return "\n".join(filter(None, (
        f"ได้รับออเดอร์เลขที่ {row.id} แล้วครับ",
        *(f"• {line['text']} {_quantity(line)} = {_baht(amount)}"
          for line, amount in zip(row.lines[:RECEIVED_LINES], each)),
        f"และอีก {more} รายการ" if more > 0 else None,
        f"รวมค่าสินค้า {_baht(sum(each))}",
        "มารับเองที่ร้าน" if is_pickup(row) else f"จัดส่งที่ {row.address}",
        f"\nร้านกำลังเช็กของ แล้วจะแจ้งยอดรวม{'' if is_pickup(row) else 'กับค่าส่ง'}ในแชตนี้ ยังไม่ต้องโอนตอนนี้ครับ",
        f"\nดูสถานะออเดอร์: {order_url(row.id)}")))


def _total_text(db: Session, row: ChatOrder, order: SalesOrder) -> str:
    due = amounts(db, order)
    return "\n".join(filter(None, (
        f"ยืนยันออเดอร์ {order.so_number} แล้วครับ",
        f"ค่าสินค้า {_baht(due['goods'])}",
        f"ค่าส่ง {_baht(due['delivery_fee'])}" if due["delivery_fee"] else None,
        f"ภาษีมูลค่าเพิ่ม {_baht(due['other'])}" if due["other"] else None,
        f"ยอดรวม {_baht(due['total'])}",
        f"\nดูออเดอร์และจ่ายเงิน: {order_url(row.id)}")))


def _shipped_text(db: Session, row: ChatOrder, order: SalesOrder) -> str:
    return "\n".join(filter(None, (
        f"ส่งของแล้วครับ ออเดอร์ {order.so_number}",
        f"ขนส่ง {order.carrier}" if order.carrier else None,
        f"เลขพัสดุ {order.tracking_number}" if order.tracking_number else None,
        f"\nดูออเดอร์: {order_url(row.id)}")))


TEXT_OF = {TOTAL: _total_text, SHIPPED: _shipped_text}


def _short_text(row: ChatOrder, data: ShortStock) -> str:
    said = []
    for wanted in data.lines:
        if wanted.position >= len(row.lines or []):
            raise AppException("That line is not in this order", 422)
        line = row.lines[wanted.position]
        unit = line["unit"] or ""
        asked = f"สั่ง {Decimal(line['quantity']).normalize():f} {unit}".rstrip() if line["quantity"] else ""
        left = ("เหลือไม่พอ" if wanted.left is None else "หมด" if wanted.left == 0
                else f"เหลือ {wanted.left.normalize():f} {unit}".rstrip())
        said.append(" ".join(filter(None, (f"• {line['text']}", asked, left))))
    return "\n".join([f"ออเดอร์เลขที่ {row.id} มีของไม่พอครับ", *said, "",
                      "ต้องการรับเท่าที่มี เปลี่ยนสินค้า หรือตัดรายการนี้ออก ตอบในแชตนี้ได้เลยครับ"])


# ---------------------------------------------------------------- queued once


def _sent(db: Session, row: ChatOrder, kind: str) -> list[OutboxMessage]:
    """Newest first."""
    return list(db.scalars(select(OutboxMessage).where(
        OutboxMessage.channel == "line", OutboxMessage.event_type == ORDER_EVENT,
        OutboxMessage.payload["chat_order_id"].astext == str(row.id), OutboxMessage.payload["kind"].astext == kind,
    ).order_by(OutboxMessage.id.desc())))


def _queue(db: Session, row: ChatOrder, kind: str, words: str, username: str | None) -> bool:
    """False when the customer has been told exactly this, or is about to be. One that failed may be
    sent again. ``username`` is the person of the shop who did it, None for what the customer did
    themselves. The caller owns the transaction."""
    failed = sum(m.payload["text"] == words and m.status in FAILED for m in _sent(db, row, kind))
    new_id = db.execute(
        insert(OutboxMessage).values(
            channel="line", event_type=ORDER_EVENT,
            event_id=uuid.uuid5(_NAMESPACE, f"{row.id}:{kind}:{failed}:{words}"),
            payload={"kind": kind, "chat_order_id": row.id, "sales_order_id": row.sales_order_id, "text": words,
                     "requested_by": username})
        .on_conflict_do_nothing(index_elements=["event_id"], index_where=text("channel = 'line'"))
        .returning(OutboxMessage.id)).scalar_one_or_none()
    if new_id is None:
        return False
    if username is not None:
        db.add(AuditLog(username=username, action="LINE_ORDER_MESSAGE", table_name="chat_orders", record_id=row.id,
                        description=f"Queued '{kind}' of chat order {row.id} to LINE (outbox message {new_id})"))
    return True


def _require_reachable(db: Session, row: ChatOrder) -> None:
    line_service._require_sending()
    state = _recipient(db, row)[1]
    if state == "NONE":
        raise AppException("This order did not come from a LINE account we can write to", 409)
    if state == "BLOCKED":
        raise AppException("This customer blocked or removed the shop's LINE account", 409)


# ---------------------------------------------------------------- for the staff pages


def _message_view(message: OutboxMessage) -> dict:
    return {"id": message.id, "kind": message.payload["kind"], "text": message.payload["text"],
            "status": message.status, "last_error": message.last_error, "created_at": message.created_at,
            "sent_at": message.sent_at, "requested_by": message.payload.get("requested_by")}


def _news(db: Session, row: ChatOrder, order: SalesOrder, kind: str) -> dict:
    """``told``: the customer has this very text, or will in a moment."""
    now = settings.public_base_url and order.status in TELLABLE[kind] and not (kind == SHIPPED and is_pickup(row))
    words = TEXT_OF[kind](db, row, order) if now else None
    sent = _sent(db, row, kind)
    return {"kind": kind, "text": words, "sent": [_message_view(m) for m in sent],
            "told": any(m.payload["text"] == words and m.status not in FAILED for m in sent)}


def _chat_order_of(db: Session, sales_order_id: int) -> tuple[SalesOrder, ChatOrder | None]:
    order = db.get(SalesOrder, sales_order_id)
    if order is None:
        raise AppException("Sales Order not found", 404)
    return order, db.scalar(select(ChatOrder).where(ChatOrder.sales_order_id == order.id))


def order_news_service(db: Session, sales_order_id: int) -> dict:
    order, row = _chat_order_of(db, sales_order_id)
    if row is None:
        return {"chat_order_id": None, "recipient": "NONE", "mode": settings.outbound_mode, "ready": False,
                "url": None, "news": []}
    return {"chat_order_id": row.id, "recipient": _recipient(db, row)[1], "mode": settings.outbound_mode,
            "ready": _can_send(), "url": order_url(row.id) if settings.public_base_url else None,
            "news": [_news(db, row, order, kind) for kind in (TOTAL, SHIPPED)]}


def send_order_news_service(db: Session, sales_order_id: int, kind: str, user: User) -> dict:
    with UnitOfWork(db):
        order, row = _chat_order_of(db, sales_order_id)
        if row is None:
            raise AppException("This order did not come from a LINE account we can write to", 409)
        _require_reachable(db, row)
        db.refresh(order, with_for_update=True)  # a cancellation in progress finishes first
        if order.status not in TELLABLE[kind]:
            raise AppException(f"The order is {order.status}; there is nothing to tell the customer yet", 409)
        _queue(db, row, kind, TEXT_OF[kind](db, row, order), user.username)
    return order_news_service(db, sales_order_id)


def short_news_service(db: Session, chat_order_id: int) -> dict:
    row = db.get(ChatOrder, chat_order_id)
    if row is None:
        raise AppException("Chat order not found", 404)
    return {"recipient": _recipient(db, row)[1], "mode": settings.outbound_mode, "ready": _can_send(),
            "sent": [_message_view(m) for m in _sent(db, row, SHORT)]}


def send_short_service(db: Session, chat_order_id: int, data: ShortStock, user: User) -> dict:
    with UnitOfWork(db):
        row = db.execute(select(ChatOrder).where(ChatOrder.id == chat_order_id).with_for_update()).scalar_one_or_none()
        if row is None:
            raise AppException("Chat order not found", 404)
        if row.status != "NEW":
            raise AppException("Someone has already handled this chat order", 409)
        _require_reachable(db, row)
        _queue(db, row, SHORT, _short_text(row, data), user.username)
    return short_news_service(db, chat_order_id)


# ---------------------------------------------------------------- by itself: the order is in, the goods left


def _can_send() -> bool:
    return bool(settings.public_base_url and settings.outbound_mode != "off"
                and (settings.outbound_mode == "simulate" or settings.line_configured))


def tell_received(db: Session, row: ChatOrder) -> None:
    """Part of the customer's own order. Says nothing where they did not sign in with LINE, and never
    stands in the way of ordering. Nobody of the shop is in between, so one account can't use up the
    messages the shop has for the month."""
    if not _can_send() or _recipient(db, row)[1] != "LINKED":
        return
    today = db.scalar(select(func.count()).select_from(ChatOrder).where(
        ChatOrder.channel == row.channel, ChatOrder.sender_id == row.sender_id,
        ChatOrder.received_at > func.now() - timedelta(days=1)))
    if today <= RECEIVED_A_DAY:
        _queue(db, row, RECEIVED, _received_text(row), None)


def tell_shipped(db: Session, order: SalesOrder, user: User) -> None:
    """Part of the shipment's transaction. Says nothing where the customer can't be reached, and never
    stands in the way of shipping."""
    if not _can_send():
        return
    row = db.scalar(select(ChatOrder).where(ChatOrder.sales_order_id == order.id))
    if row is None or is_pickup(row) or _recipient(db, row)[1] != "LINKED":
        return
    _queue(db, row, SHIPPED, _shipped_text(db, row, order), user.username)


# ---------------------------------------------------------------- when it is sent


def build_push(db: Session, payload: dict) -> tuple[str, str]:
    """``(to, text)``. Raises :class:`line_service.CancelSend` when it must not go out any more."""
    row = db.get(ChatOrder, payload.get("chat_order_id"))
    if row is None:
        raise line_service.CancelSend("The order no longer exists")
    order = _order_of(db, row)
    if row.status == "DISMISSED" or (order is not None and order.status == "CANCELLED"):
        raise line_service.CancelSend("The order was cancelled; not sent")
    user_id, state = _recipient(db, row)
    if user_id is None:
        raise line_service.CancelSend("The customer is no longer linked to LINE")
    if state == "BLOCKED":
        raise line_service.CancelSend("The customer blocked or removed the shop's LINE account")
    return user_id, payload["text"]
