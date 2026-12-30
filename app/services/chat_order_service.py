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

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, resolve_ordering
from app.core.thai_address import address_values
from app.core.unit_of_work import UnitOfWork
from app.models import WALK_IN_NAME, ApiKey, AuditLog, ChatOrder, Customer, MessengerContact, Product, SalesOrder, User
from app.repositories.customer_repository import CustomerRepository
from app.repositories.product_repository import ProductRepository
from app.repositories.sales_order_repository import SalesOrderRepository
from app.schemas.chat_order_schema import ChatContact, ChatOrderReceive, ChatSalesOrderCreate
from app.schemas.customer_schema import CustomerCreate
from app.services import (
    api_key_service, customer_chat, customer_service, line_service, product_unit_service, sales_order_service,
)
from app.services.customer_chat import FACEBOOK, LINE, Account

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


def _view(row: ChatOrder, order: SalesOrder | None, handled_by: str | None, messenger_name: str | None) -> dict:
    fields = ("id", "channel", "message_id", "source", "sender_name", "line_name", "phone", "address", "note", "message",
              "lines", "status", "received_at", "handled_at", "sales_order_id")
    return {**{name: getattr(row, name) for name in fields}, "messenger_name": messenger_name, "handled_by": handled_by,
            "so_number": order.so_number if order else None, "sales_order_status": order.status if order else None}


def _rows(db: Session):
    return (db.query(ChatOrder, SalesOrder, User.username, MessengerContact.name)
            .outerjoin(SalesOrder, SalesOrder.id == ChatOrder.sales_order_id)
            .outerjoin(MessengerContact, and_(ChatOrder.channel == FACEBOOK, MessengerContact.user_id == ChatOrder.sender_id))
            .outerjoin(User, User.id == ChatOrder.handled_by_user_id))


def list_service(db: Session, params: ListParams) -> dict:
    query = _rows(db)
    if params.status:
        query = query.filter(ChatOrder.status == params.status)
    if params.search:
        query = query.filter(or_(*(column.icontains(params.search, autoescape=True) for column in (
            ChatOrder.sender_name, ChatOrder.line_name, MessengerContact.name, ChatOrder.phone, ChatOrder.message,
            SalesOrder.so_number))))
    rows, total = paginate(query, params, resolve_ordering(params, {"id": ChatOrder.id}, "id", ChatOrder.id))
    return paginated_body([_view(*row) for row in rows], total, params, "Chat orders retrieved")


def detail_service(db: Session, chat_order_id: int) -> dict:
    found = _rows(db).filter(ChatOrder.id == chat_order_id).first()
    if found is None:
        raise AppException("Chat order not found", 404)
    row = found[0]
    waiting = row.status == "NEW"
    account = customer_chat.account_of_order(db, row)
    return {**_view(*found), "line_account": account is not None and account.channel == LINE,
            "messenger_account": account is not None and account.channel == FACEBOOK,
            "customer": _guess_customer(db, row) if waiting else None,
            "guesses": _guess_lines(db, row) if waiting else []}


def _guess_customer(db: Session, row: ChatOrder) -> dict | None:
    """Who this is: the LINE or Facebook account linked to a customer, whom they ordered as before, or the phone number.
    Never the walk-in customer: that is nobody, and would keep the next orders from getting a name too."""
    def view(customer, why):
        return {"id": customer.id, "customer_name": customer.customer_name, "phone": customer.phone,
                "address": customer.address, "line_status": customer.line_status,
                "messenger_status": customer.messenger_status, "why": why}

    def only(query, why):
        found = query.limit(2).all()
        return view(found[0], why) if len(found) == 1 else None

    customers = db.query(Customer).filter(Customer.is_walk_in.is_(False),
                                          Customer.customer_name.is_distinct_from(WALK_IN_NAME))
    if row.sender_id:
        linked = customers.filter(customer_chat.linked_to(Account(row.channel, row.sender_id))) if row.channel != "OTHER" else None
        if linked is not None and (match := only(linked, row.channel)):
            return match
        last = (customers.join(SalesOrder, SalesOrder.customer_id == Customer.id)
                .join(ChatOrder, ChatOrder.sales_order_id == SalesOrder.id)
                .filter(ChatOrder.channel == row.channel, ChatOrder.sender_id == row.sender_id)
                .order_by(ChatOrder.id.desc()).first())
        if last:
            return view(last, "BEFORE")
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


def _buyer(db: Session, customer_repo: CustomerRepository, row: ChatOrder, data: ChatSalesOrderCreate,
           user: User) -> tuple[Customer, str]:
    """Whose order it is, and what became of them for the history. A new customer is made only when a person says
    so: anybody can send the order page any name and number."""
    said = ""
    if data.new_customer:
        customer = customer_service.add_customer(customer_repo, CustomerCreate(
            customer_type="INDIVIDUAL", **data.new_customer.model_dump()))
        db.flush()
        said = f"New customer {customer.id}. "
    else:
        customer = db.execute(select(Customer).where(Customer.id == data.customer_id).with_for_update()).scalar_one_or_none()
        if customer is None:
            raise AppException("Customer not found", 404)
        if data.customer_contact and _keep_contact(customer, data.customer_contact):
            said = f"Contact details kept with customer {customer.id}. "
    for channel, wanted in ((LINE, data.link_line), (FACEBOOK, data.link_messenger)):
        if wanted:
            account = customer_chat.account_of_order(db, row)
            if account is None or account.channel != channel:
                raise AppException(f"This order did not come from a {line_service.APP[channel]} account", 409)
            line_service.link_from_order(db, customer, account, user.username, row.id)
    return customer, said


def _keep_contact(customer: Customer, contact: ChatContact) -> bool:
    """Fills what is empty and changes nothing that is there."""
    if customer.stands_for_everybody:
        raise AppException("The walk-in customer has no contact details", 409)
    kept = {}
    if contact.phone and not customer.phone:
        kept["phone"] = contact.phone
    if contact.address_parts and not contact.address_parts.is_empty() and not customer.address:
        kept.update(address_values("address", contact.address_parts))
    for name, value in kept.items():
        setattr(customer, name, value)
    return bool(kept)


def create_order_service(db: Session, sales_order_repo: SalesOrderRepository, customer_repo: CustomerRepository,
                         chat_order_id: int, data: ChatSalesOrderCreate, user: User) -> dict:
    """The customer, the draft and the link to it are one step, so a message never becomes two orders and a
    draft that can't be made leaves no customer behind."""
    with UnitOfWork(db):
        row = _lock(db, chat_order_id, "NEW")
        customer, said = _buyer(db, customer_repo, row, data, user)
        order = sales_order_service.add_draft(db, sales_order_repo, data.model_copy(update={"customer_id": customer.id}),
                                              user, detail=f"{said}From chat order {row.id}")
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
