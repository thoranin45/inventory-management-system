"""F5: /api/v1/accounting-pack, one workbook per period for the accountant (Admin only)."""
from datetime import date

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from app.core.dependencies import DatabaseSession, require_admin
from app.services import accounting_pack_service as service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/accounting-pack", tags=["Accounting pack"])


@router.get("")
def pack_summary(db: DatabaseSession, date_from: date | None = None, date_to: date | None = None):
    """Counts and totals of what the export will hold. No dates = last month."""
    return {"success": True, "message": "Accounting pack summary retrieved",
            "data": service.pack_summary_service(db, date_from, date_to)}


@router.get("/export")
def pack_export(db: DatabaseSession, date_from: date | None = None, date_to: date | None = None,
                lang: str = Query("en", pattern="^(en|th)$")):
    content = service.accounting_pack_xlsx(db, date_from, date_to, lang)
    filename = service.export_filename(date_from, date_to)
    return Response(content=content,
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"})
