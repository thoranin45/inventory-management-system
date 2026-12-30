"""The order page for customers.

It shows only the products the shop put on it (``Product.sell_in_line``), never stock, cost or
SKU. An order becomes a chat order: a person checks it before it is a sales order, so nothing
here reserves or moves stock.
"""
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.core.exceptions import AppException, ProductNotFoundException
from app.core.money import line_amount
from app.core.safe_paths import resolve_within
from app.core.unit_of_work import UnitOfWork
from app.models import ChatOrder, CompanyProfile, Product
from app.repositories.product_repository import ProductRepository
from app.schemas.shop_schema import ShopOrderCreate
from app.services import line_order_service, messenger_service
from app.services.customer_chat import LINE, Account
from app.services.order_status_service import SHOP_SOURCE, order_token
from app.services.product_unit_service import list_price

PICKUP = "มารับเองที่ร้าน"
PICTURE_FOLDER = Path("uploads/products")
PICTURE_SIZE = (480, 480)


# ---------------------------------------------------------------- what is on the page


def _on_page(db: Session):
    return ProductRepository(db).list_query().filter(Product.sell_in_line.is_(True))


def _choices(product: Product) -> list[dict]:
    """The units it can be ordered in, its own first. One without a price can't be."""
    units = [(None, product.unit_name, None), *((u["unit_id"], u["unit_name"], u) for u in product.units)]
    return [{"unit_id": unit_id, "unit_name": name, "factor": unit["factor"] if unit else None, "price": price}
            for unit_id, name, unit in units if (price := list_price(product, unit)) is not None]


def catalogue_service(db: Session) -> dict:
    company = db.get(CompanyProfile, 1)
    products = _on_page(db).options(joinedload(Product.category)).order_by(Product.product_name, Product.id)
    return {
        "line_login": settings.line_login_configured, "messenger": messenger_service.chat_url(),
        "shop": {"name_th": company.legal_name_th if company else None, "name_en": company.legal_name_en if company else None},
        "products": [{"id": p.id, "name": p.product_name, "category": p.category.category_name if p.category else None,
                      "has_image": p.image_url is not None, "choices": choices}
                     for p in products if (choices := _choices(p))],
    }


def picture_service(db: Session, product_id: int) -> bytes:
    """A small copy: the uploaded picture can be 5 MB, which is a lot for a list on a phone."""
    product = _on_page(db).filter(Product.id == product_id).first()
    if product is None or not product.image_url:
        raise ProductNotFoundException()
    path = resolve_within(PICTURE_FOLDER, Path(product.image_url).name)
    try:
        return _small(str(path), path.stat().st_mtime_ns)
    except OSError:
        raise ProductNotFoundException() from None


@lru_cache(maxsize=200)
def _small(path: str, changed: int) -> bytes:  # `changed`: a new picture under the same name is another one
    with Image.open(path) as picture:
        small = ImageOps.exif_transpose(picture)
        small.thumbnail(PICTURE_SIZE)
        out = BytesIO()
        small.convert("RGBA").save(out, "WEBP", quality=80)
        return out.getvalue()


# ---------------------------------------------------------------- an order


def _lines(db: Session, data: ShopOrderCreate) -> list[dict]:
    products = {p.id: p for p in _on_page(db).filter(Product.id.in_({line.product_id for line in data.lines}))}
    lines = []
    for wanted in data.lines:
        product = products.get(wanted.product_id)
        choice = next((c for c in _choices(product) if c["unit_id"] == wanted.unit_id), None) if product else None
        if choice is None or choice["price"] != wanted.unit_price:
            raise AppException("The products or prices have changed. Check the cart again", 409)
        lines.append({"text": product.product_name, "quantity": str(wanted.quantity), "unit": choice["unit_name"],
                      "code": product.sku, "product_id": product.id, "unit_id": wanted.unit_id,
                      "unit_price": str(choice["price"])})
    return lines


def _message(data: ShopOrderCreate, lines: list[dict]) -> str:
    """What the person who checks it reads, with the prices the customer saw."""
    amounts = [line_amount(line.quantity, line.unit_price) for line in data.lines]
    written = [f"{line['text']} {sent.quantity.normalize():,f} {line['unit'] or ''}".rstrip()
               + f" x {sent.unit_price:,.2f} = {amount:,.2f}"
               for sent, line, amount in zip(data.lines, lines, amounts)]
    return "\n".join([*written, f"รวมค่าสินค้า {sum(amounts):,.2f} บาท", PICKUP if data.pickup else "ให้จัดส่ง"])


def _received(db: Session, message_id: str) -> ChatOrder | None:
    """Whoever sent it: they may have signed in, or out, before they tried again."""
    return db.execute(select(ChatOrder).where(ChatOrder.channel.in_(SHOP_SOURCE), ChatOrder.message_id == message_id)
                      .order_by(ChatOrder.id).limit(1)).scalar_one_or_none()


def _is_same(row: ChatOrder, contact: dict, data: ShopOrderCreate) -> bool:
    kept = [(line["product_id"], line["unit_id"], Decimal(line["quantity"]), Decimal(line["unit_price"])) for line in row.lines]
    sent = [(line.product_id, line.unit_id, line.quantity, line.unit_price) for line in data.lines]
    return kept == sent and all(getattr(row, name) == value for name, value in contact.items())


def order_service(db: Session, data: ShopOrderCreate, account: Account | None = None,
                  line_name: str | None = None) -> dict:
    """``account``: who opened the page, when it is known, and ``line_name`` what LINE calls them. They are
    told what the shop received. An order from nobody we know counts as one from LINE's menu. The same key
    again makes no second order and no second message, whatever happened to prices since. ``changed`` tells
    a customer who edited the cart and sent it again that the shop has the first version."""
    message_id = f"shop:{data.order_key}"
    channel = account.channel if account else LINE
    contact = {"sender_name": data.name, "phone": data.phone, "address": data.address,
               "note": " · ".join(filter(None, (PICKUP if data.pickup else None, data.note))) or None}
    with UnitOfWork(db):
        row, new_id = _received(db, message_id), None
        if row is None:
            lines = _lines(db, data)
            new_id = db.execute(
                insert(ChatOrder).values(channel=channel, message_id=message_id, source=SHOP_SOURCE[channel],
                                         sender_id=account and account.user_id, line_name=line_name, **contact, lines=lines,
                                         message=_message(data, lines))
                .on_conflict_do_nothing(constraint="uq_chat_orders_message").returning(ChatOrder.id)
            ).scalar_one_or_none()
            row = _received(db, message_id)
        if new_id is not None:
            line_order_service.tell_received(db, row)
        return {"id": row.id, "repeated": new_id is None, "changed": not _is_same(row, contact, data),
                "token": order_token(row.id)}
