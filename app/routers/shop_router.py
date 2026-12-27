"""The order page for customers (Next.js: /shop). No sign-in: it shows only what the shop put on it."""
from fastapi import APIRouter, Response, status

from app.core.dependencies import DatabaseSession
from app.core.pagination import phase8_json
from app.schemas.shop_schema import ShopOrderCreate
from app.services import shop_service as service

# Reached through the Next.js app (/api/public/shop); FastAPI itself is never published.
router = APIRouter(prefix="/shop", tags=["Order Page"])
# Paths under /public/ have the stricter rate limit (app/middleware/rate_limit.py).
order_router = APIRouter(prefix="/public/shop-orders", tags=["Order Page"])


@router.get("")
def get_catalogue(db: DatabaseSession):
    return {"success": True, "message": "Products retrieved", "data": phase8_json(service.catalogue_service(db))}


@router.get("/images/{product_id}", response_class=Response)
def get_picture(product_id: int, db: DatabaseSession):
    return Response(service.picture_service(db, product_id), media_type="image/webp",
                    headers={"Cache-Control": "public, max-age=3600"})


@order_router.post("", status_code=status.HTTP_201_CREATED)
def create_order(data: ShopOrderCreate, response: Response, db: DatabaseSession):
    """Lands on Chat orders for a person to check. It never makes a sales order and never touches stock."""
    received = service.order_service(db, data)
    if received["repeated"]:
        response.status_code = status.HTTP_200_OK
    return {"success": True, "message": "Already received" if received["repeated"] else "Order received", "data": received}
