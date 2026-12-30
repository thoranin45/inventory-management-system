"""Which LINE account opened the order page (LINE Login).

The page works without this. With it, an order carries the customer's LINE user id, so the shop
sees who ordered, and the customer sees their own orders on any phone.

Inside LINE's own browser the sign-in needs no password; the first time LINE asks the person to
allow it. LINE hands our callback a code, and only the server trades it, with the channel's
secret, for an ID token that LINE then checks again. The browser never tells us a user id.

The result is a short signed text (the user id and what LINE calls them) the Next.js app keeps in an
HttpOnly cookie. It opens the order page's own data for that LINE account and nothing else: it is not a
sign-in to IMS.
"""
import base64
import hashlib
import hmac
import re
import secrets
import time
from typing import Callable
from urllib.parse import urlencode

import httpx

from app.core.config import settings
from app.core.exceptions import AppException
from app.schemas.chat_order_schema import _clean
from app.services.line_service import LINE_API, _USER_ID_RE

AUTHORIZE_URL = "https://access.line.me/oauth2/v2.1/authorize"
ISSUER = "https://access.line.me"
CALLBACK_PATH = "/api/public/line-login/callback"  # the Next.js route LINE sends the person back to
LOGIN_SECONDS = 600  # to finish signing in
SESSION_SECONDS = 12 * 3600
USER_ID_LENGTH = 33  # "U" and 32 digits
NAME_BYTES = 90  # keeps the session under the 300 characters its header may have

Transport = Callable[[str, dict], tuple[int, dict]]


def _mac(purpose: str, value: str) -> str:
    return hmac.new(settings.secret_key.encode(), f"{purpose}:{value}".encode(), hashlib.sha256).hexdigest()


def _signed(purpose: str, value: str, seconds: int) -> str:
    body = f"{value}.{int(time.time()) + seconds}"
    return f"{body}.{_mac(purpose, body)}"


def _opened(purpose: str, token: str | None) -> str | None:
    """The value of a signed text that has not expired."""
    match = re.fullmatch(r"([A-Za-z0-9_-]{1,160})\.(\d{1,12})\.([0-9a-f]{64})", token or "")
    if match is None:
        return None
    body = f"{match[1]}.{match[2]}"
    if not hmac.compare_digest(_mac(purpose, body), match[3]) or int(match[2]) <= time.time():
        return None
    return match[1]


def _require_configured() -> None:
    if not settings.line_login_configured:
        raise AppException("LINE sign-in is not set up on this server", 404)


def _callback_url() -> str:
    return f"{settings.public_base_url}{CALLBACK_PATH}"


def start_service() -> dict:
    """Where to send the browser, and the ``state`` it must come back with."""
    _require_configured()
    state = _signed("ims-line-login", secrets.token_urlsafe(24), LOGIN_SECONDS)
    return {"state": state, "url": f"{AUTHORIZE_URL}?" + urlencode({
        "response_type": "code", "client_id": settings.line_login_channel_id, "redirect_uri": _callback_url(),
        "state": state, "scope": "openid profile", "nonce": _nonce(state), "bot_prompt": "normal"})}


def _nonce(state: str) -> str:
    return _mac("ims-line-nonce", state)


def finish_service(code: str, state: str, transport: Transport | None = None) -> dict:
    """The session of the LINE account that signed in. The Next.js app has checked that ``state``
    is the one this browser started with."""
    _require_configured()
    if _opened("ims-line-login", state) is None:
        raise AppException("This sign-in has expired. Open the page again", 400)
    call = transport or http_transport
    channel = settings.line_login_channel_id
    status_code, answer = call("/oauth2/v2.1/token", {
        "grant_type": "authorization_code", "code": code, "redirect_uri": _callback_url(),
        "client_id": channel, "client_secret": settings.line_login_channel_secret})
    id_token = answer.get("id_token") if status_code == 200 else None
    if not isinstance(id_token, str):
        raise AppException("LINE did not accept this sign-in", 502 if status_code >= 500 else 400)
    status_code, who = call("/oauth2/v2.1/verify", {"id_token": id_token, "client_id": channel, "nonce": _nonce(state)})
    user_id = who.get("sub")
    if not (status_code == 200 and who.get("iss") == ISSUER and str(who.get("aud")) == channel
            and isinstance(user_id, str) and _USER_ID_RE.fullmatch(user_id)):
        raise AppException("LINE did not accept this sign-in", 502 if status_code >= 500 else 400)
    return {"session": _signed("ims-line-session", user_id + _packed(who.get("name")), SESSION_SECONDS),
            "seconds": SESSION_SECONDS}


def _packed(name) -> str:
    """The name of the LINE account, in the letters a session may have; it travels behind the user id."""
    text = (_clean(name) or "") if isinstance(name, str) else ""
    whole = text.encode(errors="ignore")[:NAME_BYTES].decode(errors="ignore")
    return base64.urlsafe_b64encode(whole.encode()).decode().rstrip("=")


def account_of(session: str | None) -> tuple[str | None, str | None]:
    """``(LINE user id, what LINE calls them)`` of a session; nothing without one, or when it is too old."""
    value = _opened("ims-line-session", session) if settings.line_login_configured else None
    if value is None:
        return None, None
    packed = value[USER_ID_LENGTH:]
    return value[:USER_ID_LENGTH], base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)).decode() or None


def user_of(session: str | None) -> str | None:
    return account_of(session)[0]


def http_transport(path: str, form: dict) -> tuple[int, dict]:
    try:
        with httpx.Client(base_url=LINE_API, timeout=settings.webhook_timeout_seconds, follow_redirects=False) as client:
            response = client.post(path, data=form)
        body = response.json()
    except (httpx.HTTPError, ValueError):
        return 503, {}
    return response.status_code, body if isinstance(body, dict) else {}
