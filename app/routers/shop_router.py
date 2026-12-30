"""The order page for customers (Next.js: /shop). No sign-in to IMS: it shows only what the shop put on
it, an order only to whoever has its link or sent it from the same LINE or Facebook account, and bills only
to the account linked to the customer."""
import re
from datetime import date
from decimal import Decimal
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, File, Form, Header, Query, Response, UploadFile, status

from app.core.dependencies import DatabaseSession
from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.schemas.payment_notice_schema import LinkCode
from app.schemas.shop_schema import LineLoginFinish, MessengerOpen, ShopOrderCreate
from app.services import line_login_service, messenger_service, order_status_service, shop_payment_service
from app.services import shop_service as service
from app.services.customer_chat import FACEBOOK, LINE, Account

# Reached through the Next.js app (/api/public/shop); FastAPI itself is never published.
router = APIRouter(prefix="/shop", tags=["Order Page"])
# Paths under /public/ have the stricter rate limit (app/middleware/rate_limit.py).
order_router = APIRouter(prefix="/public/shop-orders", tags=["Order Page"])
payment_router = APIRouter(prefix="/public", tags=["Order Page"])
login_router = APIRouter(prefix="/public/line-login", tags=["Order Page"])

# From the HttpOnly cookie the Next.js app keeps; without a good one the visitor is nobody.
ShopSession = Annotated[str | None, Header(alias="X-Shop-Session", max_length=300)]


def _line_account(session: str | None) -> tuple[Account | None, str | None]:
    """And what LINE calls them; Facebook's name is kept with who wrote to the Page."""
    user_id, name = line_login_service.account_of(session)
    return (Account(LINE, user_id) if user_id else None), name


def _account(session: str | None) -> Account | None:
    """Who opened the page, from LINE or from Messenger."""
    return _line_account(session)[0] or messenger_service.account_of(session)


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": phase8_json(data)}


@router.get("")
def get_catalogue(db: DatabaseSession):
    return _ok("Products retrieved", service.catalogue_service(db))


@router.get("/images/{product_id}", response_class=Response)
def get_picture(product_id: int, db: DatabaseSession):
    return Response(service.picture_service(db, product_id), media_type="image/webp",
                    headers={"Cache-Control": "public, max-age=3600"})


@order_router.post("", status_code=status.HTTP_201_CREATED)
def create_order(data: ShopOrderCreate, response: Response, db: DatabaseSession, session: ShopSession = None):
    """Lands on Chat orders for a person to check. It never makes a sales order and never touches stock."""
    received = service.order_service(db, data, _account(session), _line_account(session)[1])
    if received["repeated"]:
        response.status_code = status.HTTP_200_OK
    return _ok("Already received" if received["repeated"] else "Order received", received)


@order_router.get("")
def my_orders(db: DatabaseSession, session: ShopSession = None):
    """The orders of the account that opened the page; ``signed_in`` false and none without one. ``name``: what
    Facebook calls them, for whoever opened another person's button to see it."""
    account = _account(session)
    return _ok("Orders retrieved", {
        "signed_in": account is not None, "channel": account and account.channel,
        "name": messenger_service.name_of(db, account) if account and account.channel == FACEBOOK else None,
        "orders": order_status_service.my_orders_service(db, account) if account else []})


@order_router.get("/{token}")
def order_status(token: str, db: DatabaseSession):
    return _ok("Order retrieved", order_status_service.status_service(db, token))


def _paid_for(order: str | None, bills: str | None) -> tuple[str | None, list[int]]:
    """An order's token, or the numbers of bills: "12,15"."""
    if (order is None) == (bills is None):
        raise AppException("Choose an order or bills to pay", 422)
    if bills is None:
        return order, []
    if not re.fullmatch(r"[1-9]\d{0,8}(,[1-9]\d{0,8}){0,49}", bills):
        raise AppException("Bill not found", 404)
    return None, [int(number) for number in bills.split(",")]


@payment_router.get("/shop-bills")
def my_bills(db: DatabaseSession, session: ShopSession = None):
    return _ok("Bills retrieved", shop_payment_service.bills_service(db, _account(session)))


@payment_router.post("/shop-bills/link")
def link_customer(data: LinkCode, db: DatabaseSession, session: ShopSession = None):
    return _ok("Linked", shop_payment_service.link_service(db, _account(session), data.code))


@payment_router.get("/shop-bills/{invoice_id}/pdf", response_class=Response,
                    responses={200: {"content": {"application/pdf": {}}}})
def bill_pdf(invoice_id: int, db: DatabaseSession, session: ShopSession = None):
    pdf, name = shop_payment_service.bill_pdf_service(db, _account(session), invoice_id)
    return Response(pdf, media_type="application/pdf", headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(name, safe='')}", "Cache-Control": "private, no-store"})


@payment_router.get("/shop-payments")
def what_to_pay(db: DatabaseSession, session: ShopSession = None,
                order: str | None = Query(default=None, max_length=60), bills: str | None = Query(default=None, max_length=500)):
    return _ok("Payment retrieved", shop_payment_service.ask_service(
        db, _account(session), *_paid_for(order, bills)))


@payment_router.post("/shop-payments", status_code=status.HTTP_201_CREATED)
def send_slip(response: Response, db: DatabaseSession, file: UploadFile = File(...),
              amount: Decimal = Form(..., gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False),
              paid_on: date = Form(...), order: str | None = Form(default=None, max_length=60),
              bills: str | None = Form(default=None, max_length=500), session: ShopSession = None):
    """Lands on Payment notices for a person to check against the bank. It never makes a receipt."""
    received = shop_payment_service.send_slip_service(
        db, _account(session), *_paid_for(order, bills), amount, paid_on, file)
    if received["repeated"]:
        response.status_code = status.HTTP_200_OK
    return _ok("Already received" if received["repeated"] else "Slip received", received)


@login_router.post("/start")
def start_line_login():
    return _ok("Continue at LINE", line_login_service.start_service())


@login_router.post("/finish")
def finish_line_login(data: LineLoginFinish):
    return _ok("Signed in", line_login_service.finish_service(data.code, data.state))


@payment_router.post("/messenger-login")
def open_from_messenger(data: MessengerOpen, db: DatabaseSession):
    return _ok("Signed in", messenger_service.open_service(db, data.key))
