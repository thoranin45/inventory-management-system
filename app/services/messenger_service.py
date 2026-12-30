"""The shop's Facebook Page in Messenger: what people write or press there, and the way into the order page.

* **Webhook.** Meta calls us for every message and button (:func:`handle_webhook`, signed with the app
  secret). We keep who it was and when: that opens the 24 hours in which the shop may write (customer_chat).
* **Answers.** A button gets an answer from here, queued in the outbox like everything else (channel
  ``messenger``, event ``messenger.reply``) and put together when it is sent. A link code links the account to a
  customer, as in LINE. Anything else people write is left for the staff in the Page's inbox.
* **The order page.** "สั่งสินค้า" is answered with a button of the person's own. Its address says, signed by
  us, which account it was made for, so the page knows who orders without a sign-in. It works for as long
  as the shop may write to them. Somebody who passes the address on lets others order in their name; that
  is why the page says whose name it is, and why the shop's answer leaves the address out.
"""
import hashlib
import hmac
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import NamedTuple

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import CompanyProfile, MessengerContact
from app.schemas.chat_order_schema import _clean
from app.services import customer_chat, line_service, messenger_api, order_status_service, shop_payment_service
from app.services.customer_chat import FACEBOOK, FACEBOOK_USER_ID, Account, CancelSend
from app.services.line_login_service import SESSION_SECONDS, _opened, _signed
from app.services.line_order_service import SEE_ORDER, _baht

REPLY_EVENT = "messenger.reply"
WEBHOOK_PATH = "/api/messenger/webhook"  # the Next.js route that forwards to FastAPI
OPEN_PATH = "/api/public/messenger-login"  # the Next.js route a person's own button opens
WEBHOOK_FIELDS = ("messages", "messaging_postbacks", "messaging_referrals")
MAX_WEBHOOK_EVENTS = 200
ANSWER_WINDOW = timedelta(minutes=15)  # an answer that comes later only confuses
MAX_DUE = 5  # orders and bills named in one answer
_NAMESPACE = uuid.UUID("c2a4a7a0-7a53-4e0c-8a7e-1f7f7a0f7c55")

# What a button sends back to us, and its answer (_ANSWERS).
START, ORDER, MINE, PAY, STAFF = "IMS_START", "IMS_ORDER", "IMS_MY_ORDERS", "IMS_PAY", "IMS_STAFF"
MENU = {ORDER: "สั่งสินค้า", MINE: "ออเดอร์ของฉัน", PAY: "ชำระเงินและแจ้งโอน", STAFF: "คุยกับร้าน"}
FROM_PAGE = "order"  # m.me/{page}?ref=order: the order page sent them to the chat to be known

_STAGE = {"RECEIVED": "ร้านกำลังเช็กของ", "PREPARING": "กำลังเตรียมของ", "READY": "เตรียมของเสร็จแล้ว", "SENT": "ส่งของแล้ว",
          "CANCELLED": "ยกเลิกแล้ว"}


# ---------------------------------------------------------------- settings


def chat_url() -> str | None:
    """Opens the chat; the answer there is the person's own way into the order page."""
    return f"https://m.me/{settings.messenger_page_id}?ref={FROM_PAGE}" if settings.messenger_configured else None


def messenger_status() -> dict:
    return {
        "mode": settings.outbound_mode, "configured": settings.messenger_configured, "page_id": settings.messenger_page_id,
        "webhook_url": f"{settings.public_base_url}{WEBHOOK_PATH}" if settings.public_base_url else None,
        "templates_approved": settings.messenger_templates_approved,
    }


def _require_configured() -> None:
    if not settings.messenger_configured:
        raise AppException("Messenger is not set up on this server", 404)


# ---------------------------------------------------------------- webhook


def verify_webhook(mode: str | None, token: str | None, challenge: str | None) -> str:
    """Meta asks once, when the address is typed in there, whether it is ours."""
    _require_configured()
    if mode != "subscribe" or not hmac.compare_digest((token or "").encode(), settings.messenger_verify_token.encode()):
        raise AppException("Wrong verify token", 403)
    if not challenge or not challenge.isalnum():
        raise AppException("No challenge", 400)
    return challenge


def signature_of(body: bytes, secret: str) -> str:
    """``X-Hub-Signature-256``: of the very bytes Meta sent."""
    return f"sha256={hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()}"


def handle_webhook(db: Session, body: bytes, signature: str | None) -> dict:
    """Check that Meta sent this, then act on each event. The same event again changes nothing."""
    _require_configured()
    if not hmac.compare_digest((signature or "").encode(), signature_of(body, settings.messenger_app_secret).encode()):
        raise AppException("Invalid Meta signature", 401)
    try:
        data = json.loads(body)
    except ValueError:
        raise AppException("The body is not JSON", 400) from None
    if not isinstance(data, dict) or data.get("object") != "page" or not isinstance(data.get("entry"), list):
        raise AppException("Not an event of a Page", 400)
    events = [event for entry in data["entry"] if isinstance(entry, dict) and str(entry.get("id")) == settings.messenger_page_id
              for event in entry.get("messaging") or [] if isinstance(event, dict)]
    heard = [_hear(db, event) for event in events[:MAX_WEBHOOK_EVENTS]]
    return {kind: heard.count(kind) for kind in set(filter(None, heard))}


def _part(event: dict, name: str) -> dict:
    part = event.get(name)
    return part if isinstance(part, dict) else {}


def _hear(db: Session, event: dict) -> str | None:
    """Keep who wrote and when, and queue the answer. The kind of answer, or ``message`` when it is for the staff."""
    user_id = str(_part(event, "sender").get("id") or "")
    message, postback = _part(event, "message"), _part(event, "postback")
    came = (_part(postback, "referral") or _part(event, "referral")).get("ref")
    if not FACEBOOK_USER_ID.fullmatch(user_id) or user_id == settings.messenger_page_id or message.get("is_echo") \
            or not (message or postback or came):
        return None
    now = datetime.now(timezone.utc)
    at = event.get("timestamp")
    at = min(now, datetime.fromtimestamp(at / 1000, timezone.utc)) if isinstance(at, int) and 0 < at < 10 ** 14 else now
    with UnitOfWork(db):
        contact_id = _heard_from(db, user_id, at)
        kind = "message"
        if came == FROM_PAGE:
            kind = ORDER
        elif postback:
            kind = postback["payload"] if postback.get("payload") in (START, *MENU) else "message"
        elif isinstance(message.get("text"), str) and (parsed := line_service.parse_code(message["text"])):
            outcome = line_service.use_link_code(db, Account(FACEBOOK, user_id), parsed[0], "messenger-webhook")
            kind = "message" if outcome == "unknown" and not parsed[1] else "invalid" if outcome == "unknown" else outcome
        if kind != "message" and settings.outbound_mode != "off":
            # Meta sends an event again when our answer got lost
            which = message.get("mid") or postback.get("mid") or event.get("timestamp")
            customer_chat.add_once(db, "messenger", REPLY_EVENT, uuid.uuid5(_NAMESPACE, f"{user_id}:{which}:{kind}"),
                                   {"contact_id": contact_id, "kind": kind})
    return kind


def _heard_from(db: Session, user_id: str, at: datetime) -> int:
    row = insert(MessengerContact).values(user_id=user_id, last_message_at=at)
    return db.scalar(row.on_conflict_do_update(
        index_elements=["user_id"],
        set_={"last_message_at": func.greatest(MessengerContact.last_message_at, row.excluded.last_message_at)})
        .returning(MessengerContact.id))


# ---------------------------------------------------------------- answers


class Answer(NamedTuple):
    text: str
    buttons: tuple[dict, ...] = ()


def _press(kind: str) -> dict:
    return {"type": "postback", "title": MENU[kind], "payload": kind}


def _open(title: str, url: str) -> dict:
    return {"type": "web_url", "title": title, "url": url}


def _company(db: Session) -> str | None:
    company = db.get(CompanyProfile, 1)
    return (company.legal_name_th or company.legal_name_en) if company else None


def _hello(db: Session, account: Account) -> Answer:
    company = _company(db)
    return Answer(f"สวัสดีครับ ยินดีต้อนรับ{f'สู่ {company}' if company else ''}\nสั่งของและเช็กออเดอร์ในแชตนี้ได้เลยครับ",
                  (_press(ORDER), _press(MINE), _press(STAFF)))


def _order(db: Session, account: Account) -> Answer:
    return Answer("เลือกสินค้าและจำนวนจากหน้าร้านได้เลยครับ ร้านจะรู้ว่าเป็นคุณ ไม่ต้องสมัครสมาชิก",
                  (_open("เปิดหน้าสั่งสินค้า", open_url(account)),))


def _mine(db: Session, account: Account) -> Answer:
    orders = order_status_service.my_orders_service(db, account)
    if not orders:
        return Answer("ยังไม่มีออเดอร์จากบัญชีนี้ครับ", (_press(ORDER),))
    last = orders[0]
    number = last["so_number"] or f"เลขที่ {last['id']}"
    stage = "เตรียมของเสร็จแล้ว มารับได้เลยครับ" if last["stage"] == "READY" and last["pickup"] else _STAGE[last["stage"]]
    return Answer(f"ออเดอร์ล่าสุด {number}\n{stage}",
                  (_open(SEE_ORDER, order_status_service.order_url(last["id"])),
                   *((_open("ออเดอร์ทั้งหมด", open_url(account, "again")),) if len(orders) > 1 else ())))


def _pay(db: Session, account: Account) -> Answer:
    owed = shop_payment_service.bills_service(db, account)
    due = [(o["so_number"], o["left"], o["state"]) for o in owed["orders"]] + [(b["number"], b["left"], b["state"]) for b in owed["bills"]]
    if not due:
        return Answer("ตอนนี้ไม่มียอดที่ต้องชำระครับ ถ้าเพิ่งสั่ง ร้านจะแจ้งยอดรวมในแชตนี้ก่อน", (_press(MINE),))
    said = [f"• {number} {_baht(left)}{' (ร้านกำลังตรวจสลิป)' if state == 'CHECKING' else ''}" for number, left, state in due[:MAX_DUE]]
    more = len(due) - len(said)
    only = owed["orders"][0]["id"] if len(due) == 1 and owed["orders"] else None
    return Answer("\n".join(["ยอดที่ต้องชำระครับ", *said, *([f"และอีก {more} รายการ"] if more else [])]),
                  (_open("ชำระเงิน", order_status_service.pay_url(only) if only else open_url(account, "bills")),))


def _staff(db: Session, account: Account) -> Answer:
    return Answer("พิมพ์คำถามไว้ได้เลยครับ พนักงานจะตอบในแชตนี้")


def _linked(db: Session, account: Account) -> Answer:
    company = _company(db)
    return Answer(f"ผูกบัญชี Facebook นี้{f'กับ {company} ' if company else ''}แล้วครับ\nเปิดดูบิลและยอดที่ต้องจ่ายได้จากปุ่มนี้หรือเมนูของแชต",
                  (_press(PAY),))


_ANSWERS = {START: _hello, ORDER: _order, MINE: _mine, PAY: _pay, STAFF: _staff, "linked": _linked,
            "already": lambda db, account: Answer("บัญชี Facebook นี้ผูกไว้แล้วครับ", (_press(PAY),)),
            "invalid": lambda db, account: Answer("รหัสไม่ถูกต้องหรือหมดอายุแล้ว กรุณาขอรหัสใหม่จากร้านครับ")}


def build_answer(db: Session, payload: dict, created_at: datetime | None, now: datetime) -> dict:
    """What to post for a queued answer, from what is true now."""
    contact = db.get(MessengerContact, payload.get("contact_id"))
    if contact is None or payload.get("kind") not in _ANSWERS:
        raise CancelSend("There is nobody to answer any more")
    if created_at is not None and now - created_at > ANSWER_WINDOW:
        raise CancelSend("The answer would come too late (after 15 minutes)")
    answer = _ANSWERS[payload["kind"]](db, Account(FACEBOOK, contact.user_id))
    return messenger_api.message_body(contact.user_id, {"text": answer.text, "buttons": list(answer.buttons)},
                                      answer=True, until=contact.last_message_at + customer_chat.MESSENGER_WINDOW, now=now)


def learn_name(session_factory, contact_id: int, call: messenger_api.Transport) -> None:
    """What Facebook calls them, for staff to find the chat by. Meta tells it only to apps it has allowed to
    ask ("Business Asset User Profile Access"); the shop works without."""
    with session_factory() as db:
        contact = db.get(MessengerContact, contact_id)
        if contact is None or contact.name:
            return
        user_id = contact.user_id
    status_code, answer = call("GET", f"/{user_id}?fields=name,first_name,last_name", None)
    name = answer.get("name") or " ".join(filter(None, (answer.get("first_name"), answer.get("last_name"))))
    name = (_clean(name) or "").encode(errors="ignore").decode()[:100].strip() if isinstance(name, str) else ""
    if status_code == 200 and name:
        with session_factory() as db:
            db.get(MessengerContact, contact_id).name = name
            db.commit()


# ---------------------------------------------------------------- the way into the order page


def open_url(account: Account, view: str | None = None) -> str:
    key = _signed("ims-messenger-open", account.user_id, int(customer_chat.MESSENGER_WINDOW.total_seconds()))
    return f"{settings.public_base_url}{OPEN_PATH}?key={key}{f'&back={view}' if view else ''}"


def open_service(db: Session, key: str) -> dict:
    """The session of the person the button was made for, kept in a cookie by the Next.js app."""
    _require_configured()
    user_id = _opened("ims-messenger-open", key)
    if user_id is None or customer_chat.contact_of(db, user_id) is None:
        raise AppException("This button has expired. Press it again in the chat", 410)
    return {"session": _signed("ims-messenger-session", user_id, SESSION_SECONDS), "seconds": SESSION_SECONDS}


def account_of(session: str | None) -> Account | None:
    user_id = _opened("ims-messenger-session", session) if settings.messenger_configured else None
    return Account(FACEBOOK, user_id) if user_id else None


def name_of(db: Session, account: Account) -> str | None:
    return db.scalar(select(MessengerContact.name).where(MessengerContact.user_id == account.user_id))
