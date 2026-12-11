"""F4b: /api/v1/supplier-bills and /api/v1/payment-vouchers (Admin only, including reads).

AP aging lives under /api/v1/supplier-bills/ap-aging.
"""
from datetime import date

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy import select

from app.core.dependencies import DatabaseSession, require_admin
from app.core.exceptions import AppException
from app.core.pagination import ListParams, list_params
from app.models import PaymentVoucher, SupplierBill, User
from app.schemas.invoice_schema import VoidInput
from app.schemas.payables_schema import PaymentVoucherInput, SupplierBillInput
from app.services import payables_service as service
from app.services.company_profile_service import get_company_logo_png
from app.services.payables_pdf import render_voucher_pdf

bill_router = APIRouter(dependencies=[Depends(require_admin)], prefix="/supplier-bills", tags=["Supplier bills"])
voucher_router = APIRouter(dependencies=[Depends(require_admin)], prefix="/payment-vouchers",
                           tags=["Payment vouchers"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


# ---------------------------------------------------------------- bills


@bill_router.get("")
def list_bills(db: DatabaseSession, params: ListParams = Depends(list_params),
               supplier_id: int | None = Query(default=None, gt=0),
               purchase_order_id: int | None = Query(default=None, gt=0),
               payment: str | None = Query(default=None, pattern="^(open|paid)$")):
    return service.list_bills_service(db, params, supplier_id, purchase_order_id, payment)


@bill_router.get("/ap-aging")
def ap_aging(db: DatabaseSession, as_of: date | None = None):
    return _ok("AP aging retrieved", service.ap_aging_service(db, as_of))


@bill_router.get("/ap-aging/export")
def ap_aging_export(db: DatabaseSession, as_of: date | None = None, lang: str = Query("en", pattern="^(en|th)$")):
    return Response(content=service.ap_aging_xlsx(db, as_of, lang),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="ap_aging.xlsx"',
                             "Cache-Control": "no-store"})


@bill_router.get("/po-lines")
def po_lines(db: DatabaseSession, purchase_order_id: int = Query(..., gt=0),
             exclude_bill_id: int | None = Query(default=None, gt=0)):
    return _ok("Purchase order lines retrieved", service.po_lines_service(db, purchase_order_id, exclude_bill_id))


@bill_router.get("/billable-pos")
def billable_pos(db: DatabaseSession, supplier_id: int = Query(..., gt=0)):
    return _ok("Billable purchase orders retrieved", service.billable_pos_service(db, supplier_id))


@bill_router.post("", status_code=201)
def create_bill(data: SupplierBillInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Supplier bill draft created", service.create_bill_service(db, data, user))


@bill_router.get("/{bill_id}")
def get_bill(bill_id: int, db: DatabaseSession):
    return _ok("Supplier bill retrieved", service.get_bill_service(db, bill_id))


@bill_router.put("/{bill_id}")
def update_bill(bill_id: int, data: SupplierBillInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Supplier bill draft updated", service.update_bill_service(db, bill_id, data, user))


@bill_router.delete("/{bill_id}")
def delete_bill(bill_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Supplier bill draft deleted", service.delete_bill_service(db, bill_id, user))


@bill_router.post("/{bill_id}/issue")
def issue_bill(bill_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Supplier bill issued", service.issue_bill_service(db, bill_id, user))


@bill_router.post("/{bill_id}/void")
def void_bill(bill_id: int, data: VoidInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Supplier bill voided", service.void_bill_service(db, bill_id, data.reason, user))


# ---------------------------------------------------------------- vouchers


@voucher_router.get("")
def list_vouchers(db: DatabaseSession, params: ListParams = Depends(list_params),
                  supplier_id: int | None = Query(default=None, gt=0),
                  bill_id: int | None = Query(default=None, gt=0)):
    return service.list_vouchers_service(db, params, supplier_id, bill_id)


@voucher_router.post("", status_code=201)
def create_voucher(data: PaymentVoucherInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Payment voucher recorded", service.create_voucher_service(db, data, user))


@voucher_router.get("/{voucher_id}")
def get_voucher(voucher_id: int, db: DatabaseSession):
    return _ok("Payment voucher retrieved", service.get_voucher_service(db, voucher_id))


@voucher_router.post("/{voucher_id}/void")
def void_voucher(voucher_id: int, data: VoidInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Payment voucher voided", service.void_voucher_service(db, voucher_id, data.reason, user))


@voucher_router.get("/{voucher_id}/pdf")
def voucher_pdf(voucher_id: int, db: DatabaseSession):
    voucher = db.get(PaymentVoucher, voucher_id)
    if voucher is None:
        raise AppException("Payment voucher not found", 404)
    ids = [a.supplier_bill_id for a in voucher.allocations]
    bills = {b.id: b for b in db.execute(select(SupplierBill).where(SupplierBill.id.in_(ids))).scalars()} \
        if ids else {}
    return Response(content=render_voucher_pdf(voucher, bills, logo=get_company_logo_png(db)), media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{voucher.voucher_number}.pdf"', "Cache-Control": "no-store"})
