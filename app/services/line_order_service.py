"""News of an order to the customer who sent it, in LINE or Facebook Messenger (customer_chat).

Four things are told, and only about an order that came from a chat or the order page:

* ``received``: the order from the order page is in, with what was asked. Queued by the order itself.
* ``total``: the shop confirmed the order, and this is what it comes to. A person sends it.
* ``short``: some goods are not enough; the customer answers in the chat. A person sends it.
* ``shipped``: the goods left, with the parcel's number. Queued by the shipment itself; sent again
  by a person when the number comes later.

Each is one ``outbox_messages`` row (channel ``line`` or ``messenger``), sent by the dispatcher like a document is.
The row's event id is made from the order and the words, and is unique, so pressing twice tells
the customer once, while other words (a corrected parcel number) are a new message. The words are
kept with the row: what the person saw is what is sent.
"""
import uuid
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppException
from app.core.money import line_amount
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, ChatOrder, Customer, OutboxMessage, SalesOrder, User
from app.schemas.chat_order_schema import ShortStock
from app.services import customer_chat, line_service, messenger_api
from app.services.customer_chat import BUTTON_TEXT, FACEBOOK, LINE, Link, News, Reach, Template
from app.services.order_status_service import amounts, is_pickup, order_token, order_url, pay_url

ABOUT = "order"
ORDER_EVENT = f"line.{ABOUT}"
RECEIVED, TOTAL, SHORT, SHIPPED = "received", "total", "short", "shipped"
RECEIVED_A_DAY = 5  # to one LINE account
RECEIVED_LINES = 12  # LINE takes 5,000 characters, and a product's name can have 255
SEE_ORDER = "ดูออเดอร์"
TELLABLE = {TOTAL: ("CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP"), SHIPPED: ("SHIPPED", "COMPLETED")}
FAILED = ("DEAD", "CANCELLED")
_NAMESPACE = uuid.UUID("5b0f1c52-6a53-4a5e-9a0b-6f1f0c2c7d11")


# ---------------------------------------------------------------- who is told


def _order_of(db: Session, row: ChatOrder) -> SalesOrder | None:
    return db.get(SalesOrder, row.sales_order_id) if row.sales_order_id else None


def reach_of(db: Session, row: ChatOrder) -> Reach:
    """The account that sent the order, else the one linked to its customer."""
    account = customer_chat.account_of_order(db, row)
    if account is None:
        order = _order_of(db, row)
        account = customer_chat.account_of_customer(db.get(Customer, order.customer_id) if order and order.customer_id else None)
    return customer_chat.reach(db, account)


# ---------------------------------------------------------------- what is said


def _baht(value: Decimal) -> str:
    return f"{line_service._money(value)} บาท"


def _quantity(line: dict) -> str:
    return f"{Decimal(line['quantity']).normalize():,f} {line['unit'] or ''}".rstrip()


def _received_news(row: ChatOrder, channel: str = LINE) -> News:
    each = [line_amount(Decimal(line["quantity"]), Decimal(line["unit_price"])) for line in row.lines]
    # Whoever passes on their way into the page from Messenger may get another person's order (messenger_service),
    # so the address stays out of there.
    where = "มารับเองที่ร้าน" if is_pickup(row) else f"จัดส่งที่ {row.address}" if channel == LINE else None

    def text(shown: int) -> str:
        more = len(each) - shown
        return "\n".join(filter(None, (
            f"ได้รับออเดอร์เลขที่ {row.id} แล้วครับ",
            *(f"• {line['text']} {_quantity(line)} = {_baht(amount)}" for line, amount in zip(row.lines[:shown], each)),
            f"และอีก {more} รายการ" if more > 0 else None,
            f"รวมค่าสินค้า {_baht(sum(each))}", where,
            f"\nร้านกำลังเช็กของ แล้วจะแจ้งยอดรวม{'' if is_pickup(row) else 'กับค่าส่ง'}ในแชตนี้ ยังไม่ต้องโอนตอนนี้ครับ")))

    shown = RECEIVED_LINES
    while channel == FACEBOOK and shown > 1 and len(text(shown)) > BUTTON_TEXT:
        shown -= 1
    return News(text(shown), (Link(SEE_ORDER, order_url(row.id), "ดูสถานะออเดอร์"),),
                Template("ims_order_received", (str(row.id), line_service._money(sum(each))), order_token(row.id)))


def _total_news(db: Session, row: ChatOrder, order: SalesOrder) -> News:
    due = amounts(db, order)
    return News("\n".join(filter(None, (
        f"ยืนยันออเดอร์ {order.so_number} แล้วครับ",
        f"ค่าสินค้า {_baht(due['goods'])}",
        f"ค่าส่ง {_baht(due['delivery_fee'])}" if due["delivery_fee"] else None,
        f"ภาษีมูลค่าเพิ่ม {_baht(due['other'])}" if due["other"] else None,
        f"ยอดรวม {_baht(due['total'])}"))),
        (Link("ชำระเงิน", pay_url(row.id)), Link(SEE_ORDER, order_url(row.id), "ดูออเดอร์และจ่ายเงิน")),
        Template("ims_order_total", (order.so_number, line_service._money(due["total"])), order_token(row.id)))


def _shipped_news(db: Session, row: ChatOrder, order: SalesOrder) -> News:
    return News("\n".join(filter(None, (
        f"ส่งของแล้วครับ ออเดอร์ {order.so_number}",
        f"ขนส่ง {order.carrier}" if order.carrier else None,
        f"เลขพัสดุ {order.tracking_number}" if order.tracking_number else None))),
        (Link(SEE_ORDER, order_url(row.id), "ดูออเดอร์"),),
        Template("ims_order_shipped", (order.so_number, order.carrier or "-", order.tracking_number or "-"),
                 order_token(row.id)))


NEWS_OF = {TOTAL: _total_news, SHIPPED: _shipped_news}


def _short_news(row: ChatOrder, data: ShortStock) -> News:
    """The customer has to answer, so Meta has no template for it: after the 24 hours a person asks by hand."""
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
    return News("\n".join([f"ออเดอร์เลขที่ {row.id} มีของไม่พอครับ", *said, "",
                           "ต้องการรับเท่าที่มี เปลี่ยนสินค้า หรือตัดรายการนี้ออก ตอบในแชตนี้ได้เลยครับ"]))


# ---------------------------------------------------------------- queued once


def _sent(db: Session, row: ChatOrder, kind: str) -> list[OutboxMessage]:
    """Newest first."""
    return list(db.scalars(select(OutboxMessage).where(
        OutboxMessage.event_type.in_([f"{channel}.{ABOUT}" for channel in customer_chat.OUTBOX_CHANNEL.values()]),
        OutboxMessage.payload["chat_order_id"].astext == str(row.id), OutboxMessage.payload["kind"].astext == kind,
    ).order_by(OutboxMessage.id.desc())))


def _queue(db: Session, row: ChatOrder, reached: Reach, kind: str, news: News, username: str | None) -> bool:
    """False when the customer has been told exactly this, or is about to be. One that failed may be
    sent again. ``username`` is the person of the shop who did it, None for what the customer did
    themselves. The caller owns the transaction."""
    channel = reached.account.channel
    words = customer_chat.words_of(news, channel)
    failed = sum(m.payload["text"] == words and m.status in FAILED for m in _sent(db, row, kind))
    new_id = customer_chat.queue(
        db, reached.account, ABOUT, uuid.uuid5(_NAMESPACE, f"{row.id}:{kind}:{failed}:{words}"), news,
        {"kind": kind, "chat_order_id": row.id, "sales_order_id": row.sales_order_id, "requested_by": username})
    if new_id is None:
        return False
    if username is not None:
        app = line_service.APP[channel]
        db.add(AuditLog(username=username, action=f"{channel}_ORDER_MESSAGE", table_name="chat_orders", record_id=row.id,
                        description=f"Queued '{kind}' of chat order {row.id} to {app} (outbox message {new_id})"))
    return True


def _require_reachable(db: Session, row: ChatOrder, *, templated: bool) -> Reach:
    reached = reach_of(db, row)
    state = customer_chat.state_for(reached, templated=templated)
    if state == "NONE":
        raise AppException("This order did not come from an account we can write to", 409)
    if reached.account.channel == LINE:
        line_service._require_sending()
    elif not customer_chat.can_send(FACEBOOK):
        raise AppException("This server is not set up to send to Messenger", 409)
    if state == "BLOCKED":
        raise AppException("This customer blocked or removed the shop's LINE account", 409)
    if state == "LATE":
        raise AppException("More than 24 hours have passed since the customer last wrote. Answer by hand in the Page's inbox", 409)
    return reached


# ---------------------------------------------------------------- for the staff pages


def _message_view(message: OutboxMessage) -> dict:
    return {"id": message.id, "kind": message.payload["kind"], "text": message.payload["text"],
            "status": message.status, "last_error": message.last_error, "created_at": message.created_at,
            "sent_at": message.sent_at, "requested_by": message.payload.get("requested_by")}


def _reach_view(row: ChatOrder, reached: Reach, *, templated: bool) -> dict:
    """``until``: the last moment Messenger takes any words, passed or not."""
    channel = reached.account.channel if reached.account else FACEBOOK if row.channel == FACEBOOK else LINE
    return {"channel": channel, "recipient": customer_chat.state_for(reached, templated=templated),
            "until": reached.until, "mode": settings.outbound_mode, "ready": customer_chat.can_send(channel)}


def _news(db: Session, row: ChatOrder, order: SalesOrder, kind: str, reached: Reach) -> dict:
    """``told``: the customer has this very text, or will in a moment. ``buttons``: under it, in Messenger."""
    now = settings.public_base_url and order.status in TELLABLE[kind] and not (kind == SHIPPED and is_pickup(row))
    news = NEWS_OF[kind](db, row, order) if now else None
    words = news and customer_chat.words_of(news, reached.account.channel if reached.account else LINE)
    sent, late = _sent(db, row, kind), reached.state == "LATE"
    buttons = [SEE_ORDER] if late else [link.button for link in news.links] if news else []
    return {"kind": kind, "text": messenger_api.template_text(news.template) if news and late else words,
            "buttons": buttons if news and reached.account and reached.account.channel == FACEBOOK else [],
            "sent": [_message_view(m) for m in sent],
            "told": any(m.payload["text"] == words and m.status not in FAILED for m in sent)}


def _chat_order_of(db: Session, sales_order_id: int) -> tuple[SalesOrder, ChatOrder | None]:
    order = db.get(SalesOrder, sales_order_id)
    if order is None:
        raise AppException("Sales Order not found", 404)
    return order, db.scalar(select(ChatOrder).where(ChatOrder.sales_order_id == order.id))


def order_news_service(db: Session, sales_order_id: int) -> dict:
    order, row = _chat_order_of(db, sales_order_id)
    if row is None:
        return {"chat_order_id": None, "channel": None, "recipient": "NONE", "until": None,
                "mode": settings.outbound_mode, "ready": False, "url": None, "news": []}
    reached = reach_of(db, row)
    return {"chat_order_id": row.id, **_reach_view(row, reached, templated=True),
            "url": order_url(row.id) if settings.public_base_url else None,
            "news": [_news(db, row, order, kind, reached) for kind in (TOTAL, SHIPPED)]}


def send_order_news_service(db: Session, sales_order_id: int, kind: str, user: User) -> dict:
    with UnitOfWork(db):
        order, row = _chat_order_of(db, sales_order_id)
        if row is None:
            raise AppException("This order did not come from an account we can write to", 409)
        reached = _require_reachable(db, row, templated=True)
        db.refresh(order, with_for_update=True)  # a cancellation in progress finishes first
        if order.status not in TELLABLE[kind]:
            raise AppException(f"The order is {order.status}; there is nothing to tell the customer yet", 409)
        _queue(db, row, reached, kind, NEWS_OF[kind](db, row, order), user.username)
    return order_news_service(db, sales_order_id)


def short_news_service(db: Session, chat_order_id: int) -> dict:
    row = db.get(ChatOrder, chat_order_id)
    if row is None:
        raise AppException("Chat order not found", 404)
    return {**_reach_view(row, reach_of(db, row), templated=False),
            "sent": [_message_view(m) for m in _sent(db, row, SHORT)]}


def send_short_service(db: Session, chat_order_id: int, data: ShortStock, user: User) -> dict:
    with UnitOfWork(db):
        row = db.execute(select(ChatOrder).where(ChatOrder.id == chat_order_id).with_for_update()).scalar_one_or_none()
        if row is None:
            raise AppException("Chat order not found", 404)
        if row.status != "NEW":
            raise AppException("Someone has already handled this chat order", 409)
        reached = _require_reachable(db, row, templated=False)
        _queue(db, row, reached, SHORT, _short_news(row, data), user.username)
    return short_news_service(db, chat_order_id)


# ---------------------------------------------------------------- by itself: the order is in, the goods left


def told(reached: Reach) -> bool:
    """Whether the system may tell them something by itself, for which there is a template too."""
    return customer_chat.state_for(reached, templated=True) == "LINKED" and customer_chat.can_send(reached.account.channel)


def tell_received(db: Session, row: ChatOrder) -> None:
    """Part of the customer's own order. Says nothing where they did not sign in, and never
    stands in the way of ordering. Nobody of the shop is in between, so one account can't use up the
    messages the shop has for the month."""
    reached = reach_of(db, row)
    if not told(reached):
        return
    today = db.scalar(select(func.count()).select_from(ChatOrder).where(
        ChatOrder.channel == row.channel, ChatOrder.sender_id == row.sender_id,
        ChatOrder.received_at > func.now() - timedelta(days=1)))
    if today <= RECEIVED_A_DAY:
        _queue(db, row, reached, RECEIVED, _received_news(row, reached.account.channel), None)


def tell_shipped(db: Session, order: SalesOrder, user: User) -> None:
    """Part of the shipment's transaction. Says nothing where the customer can't be reached, and never
    stands in the way of shipping."""
    row = db.scalar(select(ChatOrder).where(ChatOrder.sales_order_id == order.id))
    if row is None or is_pickup(row) or not told(reached := reach_of(db, row)):
        return
    _queue(db, row, reached, SHIPPED, _shipped_news(db, row, order), user.username)


# ---------------------------------------------------------------- when it is sent


def recipient_of(db: Session, payload: dict, channel: str) -> str:
    """The user id to send to. Raises :class:`line_service.CancelSend` when it must not go out any more."""
    row = db.get(ChatOrder, payload.get("chat_order_id"))
    if row is None:
        raise line_service.CancelSend("The order no longer exists")
    order = _order_of(db, row)
    if row.status == "DISMISSED" or (order is not None and order.status == "CANCELLED"):
        raise line_service.CancelSend("The order was cancelled; not sent")
    return customer_chat.recipient(reach_of(db, row), channel)


def build_push(db: Session, payload: dict) -> tuple[str, str]:
    """``(to, text)`` for LINE."""
    return recipient_of(db, payload, LINE), payload["text"]
