"""GL4: /api/v1/attachments, the files kept with a document.

Signed-in users; the service decides per document who may see its files
(finance documents and the journal: Admin only). Reading a slip before its
document exists and removing a file are Admin only.
"""
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response

from app.core.dependencies import DatabaseSession, require_admin, require_warehouse
from app.models import User
from app.services import attachment_service as service

router = APIRouter(dependencies=[Depends(require_warehouse)], prefix="/attachments", tags=["Attachments"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@router.get("")
def list_attachments(db: DatabaseSession, document_type: service.AttachmentDocument,
                     document_id: int = Query(..., gt=0), user: User = Depends(require_warehouse)):
    return _ok("Attached files retrieved",
               service.list_attachments_service(db, document_type, document_id, user))


@router.post("", status_code=201)
def add_attachment(db: DatabaseSession, document_type: service.AttachmentDocument = Form(...),
                   document_id: int = Form(..., gt=0), file: UploadFile = File(...),
                   user: User = Depends(require_warehouse)):
    return _ok("File attached", service.add_attachment_service(db, document_type, document_id, file, user))


@router.post("/slip")
def read_slip(db: DatabaseSession, file: UploadFile = File(...),
              sales_order_id: int | None = Query(default=None, gt=0), _: User = Depends(require_admin)):
    return _ok("Slip read", service.read_slip_service(db, file, sales_order_id))


@router.get("/{attachment_id}/file", response_class=Response,
            responses={200: {"content": {"application/pdf": {}, "image/jpeg": {}}}})
def attachment_file(attachment_id: int, db: DatabaseSession, user: User = Depends(require_warehouse)):
    content, content_type, file_name = service.attachment_file_service(db, attachment_id, user)
    # Thai file names need the RFC 5987 form; the plain one is for old clients.
    fallback = "attachment." + file_name.rsplit(".", 1)[-1]
    return Response(content=content, media_type=content_type, headers={
        "Content-Disposition": f"inline; filename=\"{fallback}\"; filename*=UTF-8''{quote(file_name, safe='')}",
        "Cache-Control": "private, no-store"})


@router.delete("/{attachment_id}")
def remove_attachment(attachment_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Attached file removed", service.remove_attachment_service(db, attachment_id, user))
