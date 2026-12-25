"""/api/v1/counter-sales: what a cashier can reach besides their shift (admins sell here too). Only an admin
chooses the buttons and the discount limit.

What it answers holds no cost, no profit and no books. Every other route refuses a cashier
(``get_current_user``).
"""
from decimal import Decimal

from fastapi import APIRouter, Depends, Query, Request, Response, status

from app.core.dependencies import CounterUser, DatabaseSession, require_admin
from app.core.pagination import phase8_json
from app.middleware.client_ip import resolve_client_ip
from app.models import User
from app.routers.auth_router import authenticate_user
from app.schemas.counter_sale_schema import (
    ApprovalInput,
    CounterSaleInput,
    CounterSettingsInput,
    QuickProductsInput,
    RefundInput,
)
from app.services import counter_approval, counter_refund_service
from app.services import counter_sale_service as service

router = APIRouter(prefix="/counter-sales", tags=["Counter sales"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": phase8_json(data)}


@router.get("/start")
def start(db: DatabaseSession, user: CounterUser):
    return _ok("Ready to sell", service.start_service(db, user))


@router.put("/quick")
def choose_quick_products(data: QuickProductsInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Product buttons saved", service.choose_quick_products_service(db, data.product_ids, user))


@router.put("/settings")
def save_settings(data: CounterSettingsInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Counter settings saved", service.save_settings_service(db, data.cashier_discount_percent, user))


@router.post("/approvals")
def approve(data: ApprovalInput, request: Request, db: DatabaseSession, user: CounterUser):
    """An admin types their name and password at the till. The answer goes with that one bill or refund."""
    admin = counter_approval.sign(
        lambda: authenticate_user(db, data.username, data.password, resolve_client_ip(request)), user)
    matter = counter_approval.Matter(data.purpose, data.client_request_id, data.sale_id)
    return _ok("Approved", {"approval": counter_approval.give(matter, data.amount, admin, user),
                            "approved_by": admin.username})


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


@router.get("/sale")
def sale_by_receipt(db: DatabaseSession, user: CounterUser, receipt: str = Query(min_length=4, max_length=40)):
    """Any sale, for who holds its receipt: what was bought and what of it can still come back."""
    return _ok("Sale retrieved", counter_refund_service.sale_by_receipt_service(db, receipt.strip()))


@router.post("/{sale_id}/refunds", status_code=status.HTTP_201_CREATED)
def refund(sale_id: int, data: RefundInput, response: Response, db: DatabaseSession, user: CounterUser):
    done = counter_refund_service.refund_service(db, sale_id, data, user)
    if done["repeated"]:
        response.status_code = status.HTTP_200_OK
    return _ok("Already given back" if done["repeated"] else "Given back", done)


@router.get("/refunds/{refund_id}/slip")
def refund_slip(refund_id: int, db: DatabaseSession, user: CounterUser):
    content, number = counter_refund_service.refund_slip_service(db, refund_id, user)
    return Response(content=content, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{number}-80mm.pdf"', "Cache-Control": "no-store"})
