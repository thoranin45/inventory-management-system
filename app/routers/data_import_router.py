"""/api/v1/imports: Excel templates, check-before-save preview and all-or-nothing import (Admin only)."""
from typing import Annotated

from fastapi import APIRouter, Depends, File, Header, Path, Query, UploadFile
from fastapi.responses import Response

from app.core.config import settings
from app.core.dependencies import DatabaseSession, require_admin
from app.models import User
from app.services import data_import_service as service
from app.services.import_sheets import template_filename, template_xlsx

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/imports", tags=["Data import"])

Kind = Annotated[str, Path(pattern="^(products|customers|suppliers|opening_stock)$")]
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _read_upload(file: UploadFile) -> bytes:
    # One byte past the limit is enough to know the file is too large.
    return file.file.read(settings.max_upload_bytes + 1)


@router.get("/{kind}/template")
def download_template(kind: Kind, lang: str = Query("th", pattern="^(en|th)$")):
    """A blank sheet with the column names, plus an instructions sheet with an example."""
    return Response(content=template_xlsx(kind, lang), media_type=XLSX,
                    headers={"Content-Disposition": f'attachment; filename="{template_filename(kind, lang)}"',
                             "Cache-Control": "no-store"})


@router.post("/{kind}/preview")
def preview_import(kind: Kind, db: DatabaseSession, file: UploadFile = File(...)):
    """Check every row and report problems. Saves nothing."""
    data = service.preview(db, kind, _read_upload(file), settings.max_upload_bytes)
    return {"success": True, "message": "Import file checked", "data": data}


@router.post("/{kind}/commit")
def commit_import(
    kind: Kind,
    db: DatabaseSession,
    file: UploadFile = File(...),
    current_user: User = Depends(require_admin),
    operation_key: str = Header(alias="Idempotency-Key", max_length=128, pattern=r"^[A-Za-z0-9._:-]+$"),
):
    """Save every row of the file, or nothing if any row has a problem."""
    data = service.commit(db, kind, _read_upload(file), settings.max_upload_bytes, current_user, operation_key)
    message = "Import already completed" if data.get("replayed") else "Import completed"
    return {"success": True, "message": message, "data": data}
