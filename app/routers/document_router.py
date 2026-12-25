"""/api/v1/documents: the history of a document, the ones it is linked to, and notes for the team."""
from typing import Annotated

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, StringConstraints

from app.core.dependencies import DatabaseSession, require_warehouse
from app.models import User
from app.services import document_trail_service as service

router = APIRouter(dependencies=[Depends(require_warehouse)], prefix="/documents", tags=["Documents"])

DocumentId = Annotated[int, Path(gt=0)]


class NoteInput(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


@router.get("/{document_type}/{document_id}/trail")
def document_trail(document_type: service.TrailDocument, document_id: DocumentId, db: DatabaseSession,
                   user: User = Depends(require_warehouse)):
    return {"success": True, "message": "Document history retrieved",
            "data": service.trail_service(db, document_type, document_id, user)}


@router.post("/{document_type}/{document_id}/notes", status_code=201)
def add_note(document_type: service.TrailDocument, document_id: DocumentId, data: NoteInput, db: DatabaseSession,
             user: User = Depends(require_warehouse)):
    service.add_note_service(db, document_type, document_id, data.text, user)
    return {"success": True, "message": "Note added", "data": None}
