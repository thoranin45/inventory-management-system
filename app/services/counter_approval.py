"""An admin's yes at the till of a cashier: a discount above the cashier's limit, or money given back.

The admin types their own name and password on the cashier's screen. The answer is a
signed note that is good for one bill (or one refund), one cashier, up to one amount, for
a few minutes. It has an audience and no subject, so nobody can sign in with it.
"""
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

import jwt
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core import login_guard
from app.core.exceptions import AppException
from app.core.money import round_money
from app.core.security import ALGORITHM, SECRET_KEY, create_access_token
from app.models import CounterSettings, User
from app.services.adjustment_visibility import is_admin

AUDIENCE = "counter-approval"
GOOD_FOR = timedelta(minutes=10)
DISCOUNT, REFUND = "DISCOUNT", "REFUND"
_SETTINGS_ID = 1
_HUNDRED = Decimal("100")


@dataclass(frozen=True)
class Matter:
    """What is asked: the discount of one bill, or one refund of a sale."""
    purpose: str
    request_id: str
    sale_id: int | None = None

    def claims(self, cashier: User) -> dict:
        return {"purpose": self.purpose, "request": self.request_id, "sale": self.sale_id, "cashier": cashier.id}


def _refuse(message: str):
    raise AppException(message=message, status_code=status.HTTP_403_FORBIDDEN)


def tries_of(cashier: User) -> str:
    """The name under which wrong passwords typed at this cashier's till are counted."""
    return f"counter-approval:{cashier.id}"


def give(matter: Matter, amount: Decimal, admin: User, cashier: User) -> str:
    if not is_admin(admin) or admin.must_change_password:
        _refuse("Only an admin can approve this")
    return create_access_token({**matter.claims(cashier), "aud": AUDIENCE, "admin": admin.id, "amount": str(amount)},
                               GOOD_FOR)


def approver(db: Session, matter: Matter, amount: Decimal, cashier: User, note: str | None) -> int:
    """The id of the admin who said yes to this. An admin at the till needs nobody."""
    if is_admin(cashier):
        return cashier.id
    if note is None:
        _refuse("An admin must approve this")
    try:
        claims = jwt.decode(note, SECRET_KEY, algorithms=[ALGORITHM], audience=AUDIENCE)
    except jwt.InvalidTokenError:
        _refuse("The approval is no longer valid. Ask an admin again")
    asked = matter.claims(cashier)
    if {name: claims.get(name) for name in asked} != asked or amount > Decimal(claims["amount"]):
        _refuse("The approval was for something else. Ask an admin again")
    admin = db.get(User, claims["admin"])
    if admin is None or not admin.is_active or not is_admin(admin):
        _refuse("Only an admin can approve this")
    return admin.id


def sign(sign_in, cashier: User) -> User:
    """``sign_in()`` checks the admin's password. Its 401 becomes a 403: a 401 would sign the cashier out."""
    name = tries_of(cashier)
    wait = login_guard.seconds_until_allowed(name, "")
    if wait:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many requests",
                            headers={"Retry-After": str(wait)})
    try:
        return sign_in()
    except HTTPException as refused:
        if refused.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            raise
        login_guard.record_failure(name)
        _refuse("The admin's name or password is wrong")


# ================================================================ what a cashier may give alone


def cashier_percent(db: Session) -> Decimal:
    kept = db.get(CounterSettings, _SETTINGS_ID)
    return kept.cashier_discount_percent if kept is not None else Decimal("0.00")


def set_cashier_percent(db: Session, percent: Decimal) -> None:
    kept = db.get(CounterSettings, _SETTINGS_ID)
    if kept is None:
        db.add(CounterSettings(id=_SETTINGS_ID, cashier_discount_percent=percent))
    else:
        kept.cashier_discount_percent = percent


def cashier_allowance(percent: Decimal, amounts: list[Decimal]) -> Decimal:
    """The most a cashier takes off a bill of these lines: the percentage of the bill, or of each
    line, whichever rounds to more (both ways of giving exactly that percentage must pass)."""
    return max(round_money(sum(amounts, Decimal("0.00")) * percent / _HUNDRED),
               sum((round_money(amount * percent / _HUNDRED) for amount in amounts), Decimal("0.00")))
