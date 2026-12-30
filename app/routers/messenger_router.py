"""The webhook of the shop's Facebook Page. Meta's servers call it, without a sign-in.

* ``GET /api/v1/messenger/webhook``: once, when its address is typed in at Meta; answered when Meta says our
  verify token.
* ``POST``: every message and button. Each call must carry a valid ``X-Hub-Signature-256`` (HMAC of the body
  with the app secret). Meta waits 5 seconds: the answers to people are queued, not sent from here.

Reached through the Next.js app (``/api/messenger/webhook``); FastAPI itself is never published.
"""
from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import PlainTextResponse, Response
from starlette.concurrency import run_in_threadpool

from app.core.dependencies import DatabaseSession
from app.services import messenger_service

router = APIRouter(prefix="/messenger", tags=["Messenger"])

MAX_WEBHOOK_BYTES = 256 * 1024


@router.get("/webhook", response_class=PlainTextResponse)
def verify_webhook(mode: str | None = Query(default=None, alias="hub.mode", max_length=50),
                   token: str | None = Query(default=None, alias="hub.verify_token", max_length=300),
                   challenge: str | None = Query(default=None, alias="hub.challenge", max_length=200)):
    return messenger_service.verify_webhook(mode, token, challenge)


@router.post("/webhook")
async def messenger_webhook(request: Request, db: DatabaseSession,
                            x_hub_signature_256: str | None = Header(default=None, max_length=200)):
    body = await request.body()
    if len(body) > MAX_WEBHOOK_BYTES:
        return Response(status_code=413)
    # Database work runs in the thread pool, like a plain (sync) route.
    heard = await run_in_threadpool(messenger_service.handle_webhook, db, body, x_hub_signature_256)
    return {"success": True, "message": "Events received", "data": heard}
