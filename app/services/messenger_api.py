"""Talking to Meta for the shop's Facebook Page: what a message looks like, the message templates, the call.

Written from Meta's documentation of the Messenger Platform as read on 30 December 2026 (Graph API v26.0).
"""
import re
from datetime import datetime
from typing import Callable, NamedTuple

import httpx

from app.core.config import settings
from app.services.customer_chat import BUTTON_TEXT, CancelSend, Template
from app.services.order_status_service import ORDER_LINK

GRAPH_API = "https://graph.facebook.com/v26.0"
LONGEST_TEXT = 2000  # without buttons
TEMPLATE_LANGUAGE = "th"

# (HTTP method, path, JSON body or None) -> (HTTP status, parsed JSON or {}). Tests pass a fake.
Transport = Callable[[str, str, "dict | None"], tuple[int, dict]]


class Approved(NamedTuple):
    """A template as Meta is asked to approve it. Its text may not start or end with a value."""

    text: str
    examples: tuple[str, ...]
    button: str | None = None  # opens the order, whose token is the end of the address


# Changing a text here changes nothing at Meta: a new text needs a new name, and Meta's approval.
TEMPLATES = {
    "ims_order_received": Approved(
        "ได้รับออเดอร์เลขที่ {{1}} แล้วครับ\nรวมค่าสินค้า {{2}} บาท\nร้านกำลังเช็กของ แล้วจะแจ้งยอดรวมในแชตนี้ ยังไม่ต้องโอนตอนนี้ครับ",
        ("44", "725.00"), "ดูออเดอร์"),
    "ims_order_total": Approved(
        "ยืนยันออเดอร์ {{1}} แล้วครับ\nยอดรวม {{2}} บาท\nกดปุ่มด้านล่างเพื่อดูรายการและชำระเงิน",
        ("SO-000231", "785.00"), "ดูออเดอร์"),
    "ims_order_shipped": Approved(
        "อัปเดตคำสั่งซื้อ\nออเดอร์ {{1}} จัดส่งแล้ว\nขนส่ง {{2}}\nเลขพัสดุ {{3}}\nกดปุ่มด้านล่างเพื่อดูออเดอร์",
        ("SO-000231", "ขนส่งตัวอย่าง", "TH0123456789"), "ดูออเดอร์"),
    "ims_slip_received": Approved(
        "ได้รับสลิป {{1}} บาท สำหรับ {{2}} แล้วครับ\nร้านกำลังตรวจว่าเงินเข้าแล้ว เสร็จแล้วจะแจ้งในแชตนี้ครับ",
        ("785.00", "ออเดอร์ SO-000231")),
    "ims_payment_received": Approved(
        "ได้รับเงิน {{1}} บาท สำหรับ {{2}} แล้วครับ\nขอบคุณครับ", ("785.00", "ออเดอร์ SO-000231")),
    "ims_payment_refused": Approved(
        "ร้านยังยืนยันยอดโอน {{1}} บาท สำหรับ {{2}} ไม่ได้ครับ\nเหตุผล: {{3}}\nส่งสลิปใหม่หรือสอบถามในแชตนี้ได้เลยครับ",
        ("785.00", "ออเดอร์ SO-000231", "ยังไม่พบยอดนี้ในบัญชีของร้าน")),
}


def _value(value: str) -> str:
    """A value stands inside a line of the template."""
    return re.sub(r"\s+", " ", str(value)).strip() or "-"


def template_text(template: Template) -> str:
    """What the customer reads."""
    values = [_value(value) for value in template.values]
    return re.sub(r"\{\{(\d)\}\}", lambda found: values[int(found[1]) - 1], TEMPLATES[template.name].text)


def template_requests() -> list[dict]:
    """What Meta is asked to approve (POST /{page}/message_templates)."""
    requests = []
    for name, template in TEMPLATES.items():
        parts = [{"type": "BODY", "text": template.text, "example": {"body_text": [list(template.examples)]}}]
        if template.button:
            link = ORDER_LINK.format(settings.public_base_url)
            parts.append({"type": "BUTTONS", "buttons": [{"type": "URL", "text": template.button, "url": f"{link}{{{{1}}}}",
                                                          "example": {"url_suffix_example": f"{link}44-example"}}]})
        requests.append({"name": name, "language": TEMPLATE_LANGUAGE, "category": "UTILITY", "components": parts})
    return requests


# ---------------------------------------------------------------- one message


def _words(payload: dict) -> dict:
    text, buttons = payload["text"], payload.get("buttons") or []
    if buttons and len(text) <= BUTTON_TEXT:
        return {"attachment": {"type": "template", "payload": {"template_type": "button", "text": text, "buttons": buttons}}}
    links = "".join(f"\n\n{b['title']}: {b['url']}" for b in buttons if "url" in b)
    return {"text": f"{text[:LONGEST_TEXT - 1 - len(links)]}{links}"}


def _templated(template: dict) -> dict:
    parts = [{"type": "body", "parameters": [{"type": "text", "text": _value(value)} for value in template["values"]]}]
    if template["suffix"]:
        parts.append({"type": "buttons", "parameters": [{"type": "URL", "url": template["suffix"]}]})
    return {"template": {"name": template["name"], "language": {"code": TEMPLATE_LANGUAGE}, "components": parts}}


def message_body(user_id: str, payload: dict, *, answer: bool, until: datetime, now: datetime) -> dict:
    """What to post for a queued message: any words while Messenger takes them, else its template."""
    to = {"recipient": {"id": user_id}}
    if now < until:
        return {**to, "messaging_type": "RESPONSE" if answer else "UPDATE", "message": _words(payload)}
    if not payload.get("template"):
        raise CancelSend("More than 24 hours have passed since the customer last wrote; answer by hand in the Page's inbox")
    if not settings.messenger_templates_approved:
        raise CancelSend("More than 24 hours have passed since the customer last wrote, and the message templates "
                         "are not turned on (MESSENGER_TEMPLATES_APPROVED)")
    return {**to, "messaging_type": "UTILITY", "message": _templated(payload["template"])}


def http_transport(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    # In a header: an address with the token in it would end up in logs.
    headers = {"Authorization": f"Bearer {settings.messenger_page_access_token}"}
    with httpx.Client(base_url=GRAPH_API, timeout=settings.webhook_timeout_seconds, follow_redirects=False) as client:
        response = client.request(method, path, json=body, headers=headers)
    try:
        answer = response.json()
    except ValueError:
        answer = {}
    return response.status_code, answer if isinstance(answer, dict) else {}


def error_of(answer: dict) -> dict:
    """Meta's ``error``: code, error_subcode, message, is_transient."""
    error = answer.get("error")
    return error if isinstance(error, dict) else {}
