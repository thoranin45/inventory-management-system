"""I0: /api/v1/integrations — webhooks, the outbound message log, and API keys (Admin only).
I1: /api/v1/integrations/email — email a document (PDF attached), its history, a test email.
I2: /api/v1/integrations/line — link customers to LINE, send documents (a link to the PDF), the links.
/api/v1/integrations/messenger — undo the link of a customer to a Facebook account."""
from fastapi import APIRouter, Depends, Query

from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.chat_order_schema import ApiKeyCreate
from app.schemas.outbox_schema import (
    DocumentEmailCreate, LineDocumentCreate, TestEmailCreate, WebhookCreate, WebhookUpdate,
)
from app.services import api_key_service, email_service, line_service, messenger_service
from app.services import outbox_service as service
from app.services.customer_chat import FACEBOOK

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/integrations", tags=["Integrations"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@router.get("/status")
def integration_status():
    return _ok("Integration status retrieved", {**service.status_service(), "email": email_service.email_status(),
                                                "line": line_service.line_status(),
                                                "messenger": messenger_service.messenger_status()})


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


# ------------------------------------- keys to hand in chat orders with (docs/integrations.md)


@router.get("/api-keys")
def list_api_keys(db: DatabaseSession):
    return _ok("API keys retrieved", api_key_service.list_keys_service(db))


@router.post("/api-keys", status_code=201)
def create_api_key(data: ApiKeyCreate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("API key created", api_key_service.create_key_service(db, data.name, user))


@router.delete("/api-keys/{key_id}")
def delete_api_key(key_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    api_key_service.delete_key_service(db, key_id, user)
    return _ok("API key deleted", {"id": key_id, "deleted": True})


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


# ---------------------------------------------------------------- I2: LINE


@router.get("/line/customers/{customer_id}")
def customer_line(customer_id: int, db: DatabaseSession):
    return _ok("LINE link retrieved", line_service.customer_line_service(db, customer_id))


@router.post("/line/customers/{customer_id}/link-code", status_code=201)
def create_line_link_code(customer_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("LINE link code created", line_service.create_link_code_service(db, customer_id, user))


@router.delete("/line/customers/{customer_id}/link")
def remove_line_link(customer_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("LINE link removed", line_service.unlink_service(db, customer_id, user))


@router.delete("/messenger/customers/{customer_id}/link")
def remove_messenger_link(customer_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Messenger link removed", line_service.unlink_service(db, customer_id, user, FACEBOOK))


@router.get("/line/defaults")
def line_defaults(db: DatabaseSession, kind: str = Query(min_length=1, max_length=32), doc_id: int = Query(gt=0)):
    return _ok("LINE defaults retrieved", line_service.defaults_service(db, kind, doc_id))


@router.get("/line/messages")
def line_messages(db: DatabaseSession, kind: str = Query(min_length=1, max_length=32), doc_id: int = Query(gt=0)):
    return _ok("LINE messages retrieved", line_service.history_service(db, kind, doc_id))


@router.post("/line/send", status_code=201)
def send_line_document(data: LineDocumentCreate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("LINE message queued", line_service.queue_document_service(db, data, user))


@router.get("/line/document-links")
def document_links(db: DatabaseSession, kind: str = Query(min_length=1, max_length=32), doc_id: int = Query(gt=0)):
    return _ok("Document links retrieved", line_service.links_service(db, kind, doc_id))


@router.post("/line/document-links/{link_id}/revoke")
def revoke_document_link(link_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Document link cancelled", line_service.revoke_link_service(db, link_id, user))
