"""/api/v1/payment-notices: payments customers told the shop of with a slip (Admin only, including reads)."""
from urllib.parse import quote

from fastapi import APIRouter, Depends, Response

from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.payment_notice_schema import NoticeMoneyIn, NoticeReceipt, NoticeRefused
from app.services import payment_notice_service as service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/payment-notices", tags=["Payment Notices"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@router.get("")
def list_payment_notices(db: DatabaseSession, params: ListParams = Depends(list_params)):
    return service.list_service(db, params)


@router.get("/{notice_id}")
def get_payment_notice(notice_id: int, db: DatabaseSession):
    return _ok("Payment notice retrieved", service.detail_service(db, notice_id))


@router.get("/{notice_id}/slip", response_class=Response,
            responses={200: {"content": {"application/pdf": {}, "image/jpeg": {}}}})
def get_slip(notice_id: int, db: DatabaseSession):
    content, content_type, file_name = service.slip_service(db, notice_id)
    fallback = "slip." + file_name.rsplit(".", 1)[-1]
    return Response(content=content, media_type=content_type, headers={
        "Content-Disposition": f"inline; filename=\"{fallback}\"; filename*=UTF-8''{quote(file_name, safe='')}",
        "Cache-Control": "private, no-store"})


@router.post("/{notice_id}/paid")
def mark_order_paid(notice_id: int, data: NoticeMoneyIn, db: DatabaseSession, user: User = Depends(require_admin)):
    """For an order that has no invoice yet. A receipt is recorded with POST /payment-receipts instead."""
    return _ok("Order marked as paid", service.paid_service(db, notice_id, data, user))


@router.post("/{notice_id}/receipt")
def use_receipt(notice_id: int, data: NoticeReceipt, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Receipt linked", service.use_receipt_service(db, notice_id, data.payment_receipt_id, user))


@router.post("/{notice_id}/refuse")
def refuse(notice_id: int, data: NoticeRefused, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Payment notice refused", service.refuse_service(db, notice_id, data.reason, user))
