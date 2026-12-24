"""/api/v1/counter-sales: everything a cashier can reach (admins sell here too). Only an admin chooses the buttons.

What it answers holds no cost, no profit and no books. Every other route refuses a cashier
(``get_current_user``).
"""
from decimal import Decimal

from fastapi import APIRouter, Depends, Query, Response, status

from app.core.dependencies import CounterUser, DatabaseSession, require_admin
from app.core.pagination import phase8_json
from app.models import User
from app.schemas.counter_sale_schema import CounterSaleInput, QuickProductsInput
from app.services import counter_sale_service as service

router = APIRouter(prefix="/counter-sales", tags=["Counter sales"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": phase8_json(data)}


@router.get("/start")
def start(db: DatabaseSession, user: CounterUser):
    return _ok("Ready to sell", service.start_service(db))


@router.put("/quick")
def choose_quick_products(data: QuickProductsInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Product buttons saved", service.choose_quick_products_service(db, data.product_ids, user))


@router.get("/products")
def find_products(db: DatabaseSession, user: CounterUser, search: str = Query(min_length=1, max_length=100)):
    return _ok("Products retrieved", service.find_products_service(db, search.strip()))


@router.get("/basket")
def basket(db: DatabaseSession, user: CounterUser,
           ids: str = Query(pattern=r"^[1-9]\d{0,8}(,[1-9]\d{0,8}){0,99}$", description="Product ids, with commas")):
    """The products of a bill as they are now: one that waited a while, or one whose prices have changed."""
    return _ok("Products retrieved", service.basket_service(db, [int(i) for i in ids.split(",")]))


@router.get("/customers")
def find_customers(db: DatabaseSession, user: CounterUser, search: str = Query(min_length=2, max_length=100)):
    return _ok("Customers retrieved", service.find_customers_service(db, search.strip()))


@router.get("/payment-qr")
def payment_qr(db: DatabaseSession, user: CounterUser,
               amount: Decimal = Query(gt=0, max_digits=10, decimal_places=2)):
    return _ok("Payment QR built", service.payment_qr_service(db, amount))


@router.post("", status_code=status.HTTP_201_CREATED)
def sell(data: CounterSaleInput, response: Response, db: DatabaseSession, user: CounterUser):
    sale = service.sell_service(db, data, user)
    if sale["repeated"]:
        response.status_code = status.HTTP_200_OK
    return _ok("Already sold" if sale["repeated"] else "Sold", sale)


@router.get("/recent")
def recent_sales(db: DatabaseSession, user: CounterUser):
    """The last sales, to print a receipt again. A cashier gets their own."""
    return _ok("Sales retrieved", service.recent_sales_service(db, user))


@router.get("/{sale_id}/receipt")
def receipt_slip(sale_id: int, db: DatabaseSession, user: CounterUser):
    content, number = service.receipt_slip_service(db, sale_id, user)
    return Response(content=content, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{number}-80mm.pdf"', "Cache-Control": "no-store"})
