"""What a customer can look up about an order they sent from a chat or the order page.

The permission is either the order's own link, which holds an HMAC of its number like a document
link does, or the LINE or Facebook account that sent the order. Neither shows a name, a phone number, an
address or the shop's notes: a link can be passed on.
"""
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.config import settings
from app.models import ChatOrder, Product, SalesOrder, SalesOrderItem
from app.services import line_service, order_payment_service
from app.services.customer_chat import FACEBOOK, LINE, Account

LINK_DAYS = 90  # after the customer sent the order
MY_ORDERS = 20
SHOP_SOURCE = {LINE: "LINE order page", FACEBOOK: "Messenger order page"}  # ChatOrder.source of an order from our own page
ORDER_LINK = "{}/shop?view=order&order="  # the token ends it, so that a template of Meta can have it
_PURPOSE = "ims-order-status"
_STAGES = {"DRAFT": "RECEIVED", "CONFIRMED": "PREPARING", "PICKING": "PREPARING", "PACKING": "PREPARING",
           "READY_TO_SHIP": "READY", "SHIPPED": "SENT", "COMPLETED": "SENT", "CANCELLED": "CANCELLED"}


def order_token(chat_order_id: int) -> str:
    return line_service.signed_id(_PURPOSE, chat_order_id)


def order_url(chat_order_id: int) -> str:
    return f"{ORDER_LINK.format(settings.public_base_url)}{order_token(chat_order_id)}"


def pay_url(chat_order_id: int) -> str:
    return f"{settings.public_base_url}/shop?view=pay&order={order_token(chat_order_id)}"


def is_pickup(row: ChatOrder) -> bool:
    """The order page asks for an address unless the customer comes for the goods."""
    return row.source in SHOP_SOURCE.values() and row.address is None


def _stage(row: ChatOrder, order: SalesOrder | None) -> str:
    if row.status == "DISMISSED":
        return "CANCELLED"
    return _STAGES.get(order.status, "RECEIVED") if order else "RECEIVED"


def amounts(db: Session, order: SalesOrder) -> dict:
    """What the customer pays. ``other``: VAT on top of the prices, and what the invoice added."""
    total = order_payment_service.amounts_due(db, [order.id])[order.id]
    fee = order.delivery_fee or Decimal("0.00")
    return {"goods": order.total_amount, "delivery_fee": fee, "other": total - order.total_amount - fee, "total": total}


def _asked(row: ChatOrder) -> list[dict]:
    return [{"text": line["text"], "quantity": line["quantity"], "unit": line["unit"]} for line in row.lines or []]


def _agreed(db: Session, order: SalesOrder) -> list[dict]:
    """The lines as the shop confirmed them, which may differ from what was asked."""
    return [{"text": name, "quantity": f"{(item.quantity / item.unit_factor).normalize():f}",
             "unit": item.unit_name or item.base_unit_name}
            for item, name in db.execute(
                select(SalesOrderItem, Product.product_name).join(Product, Product.id == SalesOrderItem.product_id)
                .where(SalesOrderItem.sales_order_id == order.id).order_by(SalesOrderItem.id))]


def _payment(db: Session, order: SalesOrder) -> dict:
    return order_payment_service.told_to_customer(
        db, order_payment_service.left_on_order(db, order), order_payment_service.notices_of_order(order.id))


def _view(db: Session, row: ChatOrder, order: SalesOrder | None) -> dict:
    stage = _stage(row, order)
    agreed = order is not None and stage in ("PREPARING", "READY", "SENT")
    sent = agreed and stage == "SENT"
    return {
        "id": row.id, "token": order_token(row.id), "stage": stage, "received_at": row.received_at,
        "so_number": order.so_number if agreed else None, "pickup": is_pickup(row),
        "lines": _agreed(db, order) if agreed else _asked(row),
        "amounts": amounts(db, order) if agreed else None, "payment": _payment(db, order) if agreed else None,
        "shipped_at": order.shipped_at if sent else None,
        "carrier": order.carrier if sent else None, "tracking_number": order.tracking_number if sent else None,
    }


def _rows(db: Session):
    return db.query(ChatOrder, SalesOrder).outerjoin(SalesOrder, SalesOrder.id == ChatOrder.sales_order_id)


def find_order(db: Session, token: str) -> tuple[ChatOrder, SalesOrder | None]:
    row_id = line_service.id_of(_PURPOSE, token)
    found = _rows(db).filter(ChatOrder.id == row_id).first() if row_id is not None else None
    if found is None:
        raise AppException("Order not found", 404)
    if line_service._aware(found[0].received_at) + timedelta(days=LINK_DAYS) < line_service._now():
        raise AppException("This link has expired", 410)
    return found


def status_service(db: Session, token: str) -> dict:
    return _view(db, *find_order(db, token))


def my_orders_service(db: Session, account: Account) -> list[dict]:
    """The newest orders this account sent, with what it takes to order the same again."""
    rows = (_rows(db).filter(ChatOrder.channel == account.channel, ChatOrder.sender_id == account.user_id)
            .order_by(ChatOrder.id.desc()).limit(MY_ORDERS))
    return [{**_view(db, row, order), "sales_order_id": row.sales_order_id,
             "again": [{"product_id": line["product_id"], "unit_id": line.get("unit_id"), "quantity": line["quantity"],
                        "text": line["text"], "unit": line["unit"], "unit_price": line.get("unit_price")}
                       for line in row.lines or [] if line.get("product_id")]}
            for row, order in rows]
