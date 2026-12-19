"""I0: /api/v1/integrations — webhooks and the outbound message log (Admin only).
I1: /api/v1/integrations/email — email a document (PDF attached), its history, a test email."""
from fastapi import APIRouter, Depends, Query

from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.outbox_schema import DocumentEmailCreate, TestEmailCreate, WebhookCreate, WebhookUpdate
from app.services import email_service
from app.services import outbox_service as service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/integrations", tags=["Integrations"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@router.get("/status")
def integration_status():
    return _ok("Integration status retrieved", {**service.status_service(), "email": email_service.email_status()})


@router.get("/webhooks")
def list_webhooks(db: DatabaseSession):
    return _ok("Webhooks retrieved", service.list_endpoints_service(db))


@router.post("/webhooks", status_code=201)
def create_webhook(data: WebhookCreate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Webhook created", service.create_endpoint_service(db, data, user))


@router.patch("/webhooks/{webhook_id}")
def update_webhook(webhook_id: int, data: WebhookUpdate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Webhook updated", service.update_endpoint_service(db, webhook_id, data, user))


@router.post("/webhooks/{webhook_id}/rotate-secret")
def rotate_webhook_secret(webhook_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Webhook secret replaced", service.rotate_secret_service(db, webhook_id, user))


@router.post("/webhooks/{webhook_id}/test", status_code=201)
def test_webhook(webhook_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Test message queued", service.send_test_service(db, webhook_id, user))


@router.delete("/webhooks/{webhook_id}")
def delete_webhook(webhook_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Webhook deleted", service.delete_endpoint_service(db, webhook_id, user))


@router.get("/outbox")
def list_outbox(db: DatabaseSession, params: ListParams = Depends(list_params),
                webhook_id: int | None = Query(default=None, gt=0)):
    return service.list_messages_service(db, params, webhook_id)


@router.post("/outbox/{message_id}/retry")
def retry_outbox_message(message_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Message queued again", service.retry_message_service(db, message_id, user))


# ---------------------------------------------------------------- I1: email


@router.get("/email/defaults")
def email_defaults(db: DatabaseSession, kind: str = Query(min_length=1, max_length=32),
                   doc_id: int = Query(gt=0)):
    return _ok("Email defaults retrieved", email_service.defaults_service(db, kind, doc_id))


@router.get("/email/messages")
def document_emails(db: DatabaseSession, kind: str = Query(min_length=1, max_length=32),
                    doc_id: int = Query(gt=0)):
    return _ok("Document emails retrieved", email_service.history_service(db, kind, doc_id))


@router.post("/email/send", status_code=201)
def send_document_email(data: DocumentEmailCreate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Email queued", email_service.queue_document_service(db, data, user))


@router.post("/email/test", status_code=201)
def send_test_email(data: TestEmailCreate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Test email queued", email_service.queue_test_service(db, data.to, user))
