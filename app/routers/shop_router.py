"""The order page for customers (Next.js: /shop). No sign-in to IMS: it shows only what the shop put on
it, and an order only to whoever has its link or sent it from the same LINE account."""
from typing import Annotated

from fastapi import APIRouter, Header, Response, status

from app.core.dependencies import DatabaseSession
from app.core.pagination import phase8_json
from app.schemas.shop_schema import LineLoginFinish, ShopOrderCreate
from app.services import line_login_service, order_status_service
from app.services import shop_service as service

# Reached through the Next.js app (/api/public/shop); FastAPI itself is never published.
router = APIRouter(prefix="/shop", tags=["Order Page"])
# Paths under /public/ have the stricter rate limit (app/middleware/rate_limit.py).
order_router = APIRouter(prefix="/public/shop-orders", tags=["Order Page"])
login_router = APIRouter(prefix="/public/line-login", tags=["Order Page"])

# From the HttpOnly cookie the Next.js app keeps; without a good one the visitor is nobody.
ShopSession = Annotated[str | None, Header(alias="X-Shop-Session", max_length=300)]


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
    received = service.order_service(db, data, line_login_service.user_of(session))
    if received["repeated"]:
        response.status_code = status.HTTP_200_OK
    return _ok("Already received" if received["repeated"] else "Order received", received)


@order_router.get("")
def my_orders(db: DatabaseSession, session: ShopSession = None):
    """The orders of the LINE account that signed in; ``signed_in`` false and none without one."""
    user_id = line_login_service.user_of(session)
    return _ok("Orders retrieved", {
        "signed_in": user_id is not None,
        "orders": order_status_service.my_orders_service(db, user_id) if user_id else []})


@order_router.get("/{token}")
def order_status(token: str, db: DatabaseSession):
    return _ok("Order retrieved", order_status_service.status_service(db, token))


@login_router.post("/start")
def start_line_login():
    return _ok("Continue at LINE", line_login_service.start_service())


@login_router.post("/finish")
def finish_line_login(data: LineLoginFinish):
    return _ok("Signed in", line_login_service.finish_service(data.code, data.state))
