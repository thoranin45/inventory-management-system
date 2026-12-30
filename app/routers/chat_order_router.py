"""Orders written in a chat: a program hands them in with a key, an admin turns them into draft sales orders."""
from fastapi import APIRouter, Depends, Header, Response, status

from app.core.dependencies import (
    CustomerRepositoryDependency,
    DatabaseSession,
    SalesOrderRepositoryDependency,
    require_admin,
)
from app.core.pagination import ListParams, list_params, phase8_json
from app.models import ApiKey, User
from app.schemas.chat_order_schema import ChatOrderReceive, ChatSalesOrderCreate, ShortStock
from app.services import api_key_service, line_order_service
from app.services import chat_order_service as service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/chat-orders", tags=["Chat Orders"])
# Reached through the Next.js app (/api/public/chat-orders); FastAPI itself is never published.
# Paths under /public/ have a rate limit of their own (app/middleware/rate_limit.py).
public_router = APIRouter(prefix="/public/chat-orders", tags=["Chat Orders"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": phase8_json(data)}


def require_api_key(db: DatabaseSession, authorization: str | None = Header(default=None, max_length=300)) -> ApiKey:
    return api_key_service.key_of_request(db, authorization)


@public_router.post("", status_code=status.HTTP_201_CREATED)
def receive_chat_order(data: ChatOrderReceive, response: Response, db: DatabaseSession,
                       key: ApiKey = Depends(require_api_key)):
    """The key may do this and nothing else. It never makes a sales order and never touches stock."""
    order_id, repeated = service.receive_service(db, key, data)
    if repeated:
        response.status_code = status.HTTP_200_OK
    return _ok("Already received" if repeated else "Chat order received", {"id": order_id, "repeated": repeated})


@router.get("")
def list_chat_orders(db: DatabaseSession, params: ListParams = Depends(list_params)):
    return service.list_service(db, params)


@router.get("/{chat_order_id}")
def get_chat_order(chat_order_id: int, db: DatabaseSession):
    return _ok("Chat order retrieved", service.detail_service(db, chat_order_id))


@router.post("/{chat_order_id}/sales-order", status_code=status.HTTP_201_CREATED)
def order_chat_order(chat_order_id: int, data: ChatSalesOrderCreate, db: DatabaseSession,
                     sales_order_repo: SalesOrderRepositoryDependency, customer_repo: CustomerRepositoryDependency,
                     user: User = Depends(require_admin)):
    return _ok("Sales order created", service.create_order_service(
        db, sales_order_repo, customer_repo, chat_order_id, data, user))


@router.get("/{chat_order_id}/line")
def chat_order_line(chat_order_id: int, db: DatabaseSession):
    """Whether the customer can be asked in LINE, and what they were asked."""
    return _ok("LINE messages retrieved", line_order_service.short_news_service(db, chat_order_id))


@router.post("/{chat_order_id}/line-short")
def ask_about_short_stock(chat_order_id: int, data: ShortStock, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Message queued", line_order_service.send_short_service(db, chat_order_id, data, user))


@router.post("/{chat_order_id}/dismiss")
def dismiss_chat_order(chat_order_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Chat order set aside", service.dismiss_service(db, chat_order_id, user))


@router.post("/{chat_order_id}/reopen")
def reopen_chat_order(chat_order_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Chat order opened again", service.reopen_service(db, chat_order_id, user))
