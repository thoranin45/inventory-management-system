"""I2: the two routes outsiders reach, without a sign-in.

* ``POST /api/v1/line/webhook`` — LINE's servers call it; every call must carry
  a valid ``X-Line-Signature`` (HMAC of the body with the channel secret).
* ``GET /api/v1/public/documents/{token}`` — a customer opens a document link
  sent through LINE; the unguessable token is the permission, and the link
  stops working when it expires, is cancelled, or the document is voided.

Both are reached through the Next.js app (``/api/line/webhook`` and
``/d/{token}``); FastAPI itself is never published.
"""
from fastapi import APIRouter, Header, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from app.core.dependencies import DatabaseSession
from app.services import line_service

router = APIRouter(tags=["LINE"])

MAX_WEBHOOK_BYTES = 256 * 1024


@router.post("/line/webhook")
async def line_webhook(request: Request, db: DatabaseSession,
                       x_line_signature: str | None = Header(default=None, max_length=200)):
    body = await request.body()
    if len(body) > MAX_WEBHOOK_BYTES:
        return Response(status_code=413)
    # Database work runs in the thread pool, like a plain (sync) route.
    outcome = await run_in_threadpool(line_service.handle_webhook, db, body, x_line_signature)
    return {"success": True, "message": "Events received", "data": outcome}


@router.get("/public/documents/{token}")
def open_document(token: str, db: DatabaseSession):
    pdf, filename = line_service.open_document_service(db, token)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
            "Referrer-Policy": "no-referrer",
        },
    )
