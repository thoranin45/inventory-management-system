"""Orders customers write in a chat.

Another program (n8n) hands in what the customer wrote; nothing is ordered by that. An
admin opens it, checks the customer and the goods the system guessed, and makes a draft
sales order of it, or sets it aside.

A guess is made only when one answer fits. Two products that both fit, or a unit the
product does not have, stay empty for the person: a wrong line costs more than an empty one.
"""
import re
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import ApiKey, AuditLog, ChatOrder, Customer, Product, SalesOrder, User
from app.repositories.product_repository import ProductRepository
from app.repositories.sales_order_repository import SalesOrderRepository
from app.schemas.chat_order_schema import ChatOrderReceive
from app.schemas.sales_order_schema import SalesOrderCreate
from app.services import api_key_service, product_unit_service, sales_order_service

ONE = Decimal("1.000")
PHONE_DIGITS = 9  # 081-234-5678 and +66 81 234 5678 end in the same nine

# "2. ขอสั่งน้ำดื่ม 600 มล. 1,200 ขวดครับ": what, how many, of which unit
_WRITTEN_LINE = re.compile(
    r"^(?:\d{1,2}[.)]\s+|[-*•]\s*)?(?:ขอสั่ง|สั่ง|เอา|ขอ|รับ)?\s*(?P<text>\S.*?)(?:\s+[xX]\s*|[\s:=×*-]*)(?<![\d.,])"
    r"(?P<quantity>\d{1,3}(?:,\d{3})+|\d{1,9}(?:\.\d{1,3})?)\s*"
    r"(?P<unit>[ก-๙a-zA-Z]*?)\s*(?:นะ)?(?:ครับ|ค่ะ|คะ|จ้า|จ้ะ)?\W*$")
_BETWEEN_LINES = re.compile(r"[\n;]|,(?!\d)|\sและ|\sกับ")


# ---------------------------------------------------------------- handed in by a program


def receive_service(db: Session, key: ApiKey, data: ChatOrderReceive) -> tuple[int, bool]:
    """(id, was it here already). The same message again changes nothing."""
    with UnitOfWork(db):
        api_key_service.mark_used(key)
        new_id = db.execute(
            insert(ChatOrder).values(source=key.name, **data.model_dump(exclude={"lines"}),
                                     lines=[line.model_dump(mode="json") for line in data.lines])
            .on_conflict_do_nothing(constraint="uq_chat_orders_message").returning(ChatOrder.id)
        ).scalar_one_or_none()
        if new_id is not None:
            return new_id, False
        return db.execute(select(ChatOrder.id).where(ChatOrder.channel == data.channel,
                                                     ChatOrder.message_id == data.message_id)).scalar_one(), True


# ---------------------------------------------------------------- looked at by a person


def _view(row: ChatOrder, order: SalesOrder | None, handled_by: str | None) -> dict:
    fields = ("id", "channel", "message_id", "source", "sender_name", "phone", "address", "note", "message", "lines",
              "status", "received_at", "handled_at", "sales_order_id")
    return {**{name: getattr(row, name) for name in fields}, "handled_by": handled_by,
            "so_number": order.so_number if order else None, "sales_order_status": order.status if order else None}


def _rows(db: Session):
    return (db.query(ChatOrder, SalesOrder, User.username)
            .outerjoin(SalesOrder, SalesOrder.id == ChatOrder.sales_order_id)
            .outerjoin(User, User.id == ChatOrder.handled_by_user_id))


def list_service(db: Session, params: ListParams) -> dict:
    query = _rows(db)
    if params.status:
        query = query.filter(ChatOrder.status == params.status)
    if params.search:
        query = query.filter(or_(*(column.icontains(params.search, autoescape=True) for column in (
            ChatOrder.sender_name, ChatOrder.phone, ChatOrder.message, SalesOrder.so_number))))
    rows, total = paginate(query, params, resolve_ordering(params, {"id": ChatOrder.id}, "id", ChatOrder.id))
    return paginated_body([_view(*row) for row in rows], total, params, "Chat orders retrieved")


def detail_service(db: Session, chat_order_id: int) -> dict:
    found = _rows(db).filter(ChatOrder.id == chat_order_id).first()
    if found is None:
        raise AppException("Chat order not found", 404)
    row = found[0]
    waiting = row.status == "NEW"
    return {**_view(*found), "customer": _guess_customer(db, row) if waiting else None,
            "guesses": _guess_lines(db, row) if waiting else []}


def _guess_customer(db: Session, row: ChatOrder) -> dict | None:
    """Who this is: the LINE account linked to a customer, whom they ordered as before, or the phone number."""
    def only(query, why):
        found = query.distinct().limit(2).all()
        return {"id": found[0][0], "customer_name": found[0][1], "why": why} if len(found) == 1 else None

    customers = db.query(Customer.id, Customer.customer_name)
    if row.sender_id:
        linked = customers.filter(Customer.line_user_id == row.sender_id) if row.channel == "LINE" else None
        if linked is not None and (match := only(linked, "LINE")):
            return match
        last = (customers.join(SalesOrder, SalesOrder.customer_id == Customer.id)
                .join(ChatOrder, ChatOrder.sales_order_id == SalesOrder.id)
                .filter(ChatOrder.channel == row.channel, ChatOrder.sender_id == row.sender_id)
                .order_by(ChatOrder.id.desc()).first())
        if last:
            return {"id": last[0], "customer_name": last[1], "why": "BEFORE"}
    digits = re.sub(r"\D", "", row.phone or "")[-PHONE_DIGITS:]
    if len(digits) < PHONE_DIGITS:
        return None
    stored = func.right(func.regexp_replace(Customer.phone, r"\D", "", "g"), PHONE_DIGITS)
    return only(customers.filter(stored == digits), "PHONE")


def read_message(message: str) -> list[dict]:
    """The lines of a message that look like "goods, number, unit". Anything else is left out."""
    found = filter(None, (_WRITTEN_LINE.match(part.strip()) for part in _BETWEEN_LINES.split(message)))
    lines = [{"text": m["text"], "quantity": m["quantity"].replace(",", ""), "unit": m["unit"] or None, "code": None}
             for m in found]
    return [line for line in lines if Decimal(line["quantity"]) > 0]


def _guess_lines(db: Session, row: ChatOrder) -> list[dict]:
    if row.lines:
        return [_guess(db, line) for line in row.lines]
    # Read from plain text, so a line counts only when it names one of our products.
    return [guess for guess in (_guess(db, line) for line in read_message(row.message or "")) if guess["product_id"]]


def _guess(db: Session, line: dict) -> dict:
    product, unit = _find_product(db, line)
    written = " ".join(filter(None, (line["text"], _plain(line["quantity"]), line["unit"])))
    if product is None:
        return {"written": written, "product_id": None, "product_name": None, "sku": None, "unit_id": None,
                "unit_factor": ONE, "quantity": None, "unit_price": None}
    named = (line["unit"] or "").casefold()
    unit = unit or next((u for u in product.units if u["unit_name"].casefold() == named), None)
    # "2 ลัง" of a product without cartons is not 2 bottles: the person types it.
    understood = unit is not None or named in ("", (product.unit_name or "").casefold())
    factor = unit["factor"] if unit else ONE
    return {"written": written, "product_id": product.id, "product_name": product.product_name, "sku": product.sku,
            "unit_id": unit["unit_id"] if unit else None, "unit_factor": factor,
            "quantity": _plain(line["quantity"]) if understood else None, "unit_price": product_unit_service.list_price(product, unit)}


def _plain(quantity: str | None) -> str | None:
    return None if quantity is None else f"{Decimal(quantity).normalize():f}"


def _find_product(db: Session, line: dict) -> tuple[Product | None, dict | None]:
    """The one active product a line means, and its carton when the code is the one on the carton."""
    repo = ProductRepository(db)
    active = db.query(Product).filter(Product.is_active.is_(True))
    if line.get("product_id"):  # chosen on the order page (shop_service): nothing to guess
        return active.filter(Product.id == line["product_id"]).first(), None
    for code in filter(None, (line["code"], line["text"])):
        product = active.filter(or_(func.lower(Product.sku) == code.lower(), Product.barcode == code)).first()
        if product:
            return product, None
        packed = repo.unit_with_barcode(code)
        if packed and packed.product.is_active:
            return packed.product, next(u for u in packed.product.units if u["unit_id"] == packed.from_unit_id)
    words = line["text"].split()
    found = active.filter(*(Product.product_name.icontains(word, autoescape=True) for word in words)).limit(50).all()
    exact = [p for p in found if p.product_name.casefold() == line["text"].casefold()]
    fits = exact or found
    return (fits[0] if len(fits) == 1 else None), None


# ---------------------------------------------------------------- done with


def _lock(db: Session, chat_order_id: int, expected: str) -> ChatOrder:
    row = db.execute(select(ChatOrder).where(ChatOrder.id == chat_order_id).with_for_update()).scalar_one_or_none()
    if row is None:
        raise AppException("Chat order not found", 404)
    if row.status != expected:
        raise AppException("Someone has already handled this chat order" if expected == "NEW"
                           else "This chat order is not set aside", 409)
    return row


def _handled(row: ChatOrder, status: str, user: User | None) -> None:
    row.status = status
    row.handled_at = datetime.now(timezone.utc) if user else None
    row.handled_by_user_id = user.id if user else None


def create_order_service(db: Session, sales_order_repo: SalesOrderRepository, chat_order_id: int,
                         data: SalesOrderCreate, user: User) -> dict:
    """The draft and the link to it are one step, so a message never becomes two orders."""
    with UnitOfWork(db):
        row = _lock(db, chat_order_id, "NEW")
        order = sales_order_service.add_draft(db, sales_order_repo, data, user, detail=f"From chat order {row.id}")
        row.sales_order_id = order.id
        _handled(row, "ORDERED", user)
    return {"sales_order_id": order.id, "so_number": order.so_number, "status": order.status,
            "shipment_number": None, "total_amount": float(order.total_amount)}


def dismiss_service(db: Session, chat_order_id: int, user: User) -> dict:
    return _set_aside(db, chat_order_id, user, "NEW", "DISMISSED", "DISMISS_CHAT_ORDER")


def reopen_service(db: Session, chat_order_id: int, user: User) -> dict:
    return _set_aside(db, chat_order_id, user, "DISMISSED", "NEW", "REOPEN_CHAT_ORDER")


def _set_aside(db: Session, chat_order_id: int, user: User, before: str, after: str, action: str) -> dict:
    with UnitOfWork(db):
        row = _lock(db, chat_order_id, before)
        _handled(row, after, user if after == "DISMISSED" else None)
        db.add(AuditLog(username=user.username, action=action, table_name="chat_orders", record_id=row.id,
                        description=f"Chat order {row.id} from {row.sender_name or row.channel}"[:500]))
    return {"id": row.id, "status": row.status}
