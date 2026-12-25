"""One person at the till, from the change put in the drawer to the count at the end.

- Nobody sells, gives money back or moves cash without an open shift of their own.
- What should be in the drawer = the opening change + cash sales - cash given back
  + cash put in - cash taken out. A sale whose receipt was voided is not counted.
- The count is blind: whoever has the shift open is never told what should be there.
  Closing answers with it, and with what is short or over.
- Closing keeps the figures. A document voided later changes no count signed off before.
- Short or over is not posted to the ledger: the drawer is counted, the books are not.

A sale holds its shift row (shared) until it commits and closing takes the whole row, so
the figures of a closed shift can't miss a sale that was on its way.
"""
from decimal import Decimal

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AdjustmentNote,
    AuditLog,
    CounterCashMove,
    CounterRefund,
    CounterSale,
    CounterShift,
    Invoice,
    PaymentReceipt,
    User,
)
from app.schemas.counter_shift_schema import CashMoveInput, ShiftCloseInput
from app.services.adjustment_visibility import is_admin

NO_SHIFT = "Open a shift first"
ZERO = Decimal("0.00")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, shift: CounterShift, user: User, action: str, detail: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="counter_shifts", record_id=shift.id,
                    description=f"Shift {shift.id}: {detail}"[:500]))


def _open_shift(user: User):
    return select(CounterShift).where(CounterShift.user_id == user.id, CounterShift.closed_at.is_(None))


def working_shift(db: Session, user: User) -> CounterShift:
    """The user's open shift, which can't be closed before this transaction ends."""
    shift = db.scalar(_open_shift(user).with_for_update(read=True))
    if shift is None:
        _error(NO_SHIFT)
    return shift


# ================================================================ figures


def _figures(db: Session, shift: CounterShift) -> dict:
    """Everything that belongs to the shift, added up now."""
    def total(amount, *conditions):
        return func.coalesce(func.sum(amount).filter(*conditions), 0)

    cash, counted = PaymentReceipt.method == "CASH", PaymentReceipt.status == "ISSUED"
    sales = db.execute(
        select(total(CounterSale.amount_due, counted, cash).label("cash_sales"),
               total(CounterSale.amount_due, counted, ~cash).label("transfer_sales"),
               total(Invoice.discount_total, counted).label("discounts"),
               func.count().filter(counted, cash).label("cash_sales_count"),
               func.count().filter(counted, ~cash).label("transfer_sales_count"),
               func.count().filter(~counted).label("voided_count"))
        .select_from(CounterSale).join(PaymentReceipt, PaymentReceipt.id == CounterSale.payment_receipt_id)
        .join(Invoice, Invoice.id == CounterSale.invoice_id).where(CounterSale.shift_id == shift.id)).one()
    refunds = db.execute(
        select(total(CounterRefund.amount, CounterRefund.method == "CASH").label("cash_refunds"),
               total(CounterRefund.amount, CounterRefund.method != "CASH").label("transfer_refunds"),
               func.count().label("refund_count")).where(CounterRefund.shift_id == shift.id)).one()
    moves = db.execute(
        select(total(CounterCashMove.amount, CounterCashMove.amount > 0).label("cash_in"),
               (-total(CounterCashMove.amount, CounterCashMove.amount < 0)).label("cash_out"))
        .where(CounterCashMove.shift_id == shift.id)).one()
    figures = {**sales._mapping, **refunds._mapping, **moves._mapping}
    return {name: value if name.endswith("_count") else Decimal(value).quantize(Decimal("0.01"))
            for name, value in figures.items()}


def _expected(shift: CounterShift, figures: dict) -> Decimal:
    return (shift.opening_cash + figures["cash_sales"] - figures["cash_refunds"]
            + figures["cash_in"] - figures["cash_out"])


def _moves(db: Session, shift: CounterShift) -> list[dict]:
    rows = db.scalars(select(CounterCashMove).where(CounterCashMove.shift_id == shift.id).order_by(CounterCashMove.id))
    return [{"id": m.id, "amount": m.amount, "reason": m.reason, "created_at": m.created_at} for m in rows]


def _mine(db: Session, shift: CounterShift | None) -> dict | None:
    """An open shift as its own person sees it: no figures, so that the count is a count."""
    if shift is None:
        return None
    return {"id": shift.id, "opened_at": shift.opened_at, "opening_cash": shift.opening_cash,
            "cash_moves": _moves(db, shift)}


def _whole(db: Session, shift: CounterShift, username: str, closed_by: str | None) -> dict:
    """A shift with its figures: a closed one, or any for an admin."""
    figures = shift.figures if shift.closed_at is not None else _figures(db, shift)
    expected = shift.expected_cash if shift.closed_at is not None else _expected(shift, figures)
    return {
        "id": shift.id, "username": username, "opened_at": shift.opened_at, "opening_cash": shift.opening_cash,
        "closed_at": shift.closed_at, "closed_by": closed_by, "counted_cash": shift.counted_cash,
        "expected_cash": expected,
        "difference": None if shift.counted_cash is None else shift.counted_cash - expected,
        "note": shift.note, **figures,
    }


# ================================================================ the person at the till


def my_shift(db: Session, user: User) -> dict | None:
    return _mine(db, db.scalar(_open_shift(user)))


def open_shift_service(db: Session, opening_cash: Decimal, user: User) -> dict:
    with UnitOfWork(db):
        shift = CounterShift(user_id=user.id, opening_cash=opening_cash)
        try:
            with db.begin_nested():
                db.add(shift)
                db.flush()
        except IntegrityError:
            _error("A shift is already open")
        db.refresh(shift)
        _audit(db, shift, user, "OPEN_COUNTER_SHIFT", f"opening cash {shift.opening_cash}")
    return _mine(db, shift)


def move_cash_service(db: Session, data: CashMoveInput, user: User) -> dict:
    """Cash put in or taken out for no sale. The same request id again does nothing."""
    amount = data.amount if data.direction == "IN" else -data.amount
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(data.client_request_id, 0))))
        shift = working_shift(db, user)
        done = db.scalar(select(CounterCashMove).where(CounterCashMove.client_request_id == data.client_request_id))
        if done is None:
            db.add(CounterCashMove(client_request_id=data.client_request_id, shift_id=shift.id, amount=amount,
                                   reason=data.reason))
            _audit(db, shift, user, "MOVE_COUNTER_CASH", f"{amount:+}, {data.reason}")
        elif (done.shift_id, done.amount, done.reason) != (shift.id, amount, data.reason):
            _error("This request id was already used for something else")
    return _mine(db, shift)


def close_shift_service(db: Session, shift_id: int, data: ShiftCloseInput, user: User) -> dict:
    """Count the drawer. A shift that is closed already is answered as it was closed (``repeated``)."""
    with UnitOfWork(db):
        shift = db.scalar(select(CounterShift).where(CounterShift.id == shift_id).with_for_update())
        if shift is None or not (is_admin(user) or shift.user_id == user.id):
            _error("Shift not found", status.HTTP_404_NOT_FOUND)
        repeated = shift.closed_at is not None
        if not repeated:
            figures = _figures(db, shift)
            shift.expected_cash = _expected(shift, figures)
            shift.figures = phase8_json(figures)
            shift.counted_cash = data.counted_cash
            shift.closed_at, shift.closed_by_user_id = func.now(), user.id
            shift.note = data.note or None
            db.flush()
            db.refresh(shift)
            _audit(db, shift, user, "CLOSE_COUNTER_SHIFT",
                   f"expected {shift.expected_cash}, counted {shift.counted_cash}, "
                   f"difference {shift.counted_cash - shift.expected_cash:+}")
    return {**_whole(db, shift, *_names(db, shift)), "repeated": repeated}


# ================================================================ the admin's list


def _names(db: Session, shift: CounterShift) -> tuple[str, str | None]:
    names = dict(db.execute(select(User.id, User.username)
                            .where(User.id.in_({shift.user_id, shift.closed_by_user_id} - {None}))).all())
    return names[shift.user_id], names.get(shift.closed_by_user_id)


def list_shifts_service(db: Session, params: ListParams) -> dict:
    """``status``: open, closed, or different (closed with money short or over)."""
    person, closer = aliased(User), aliased(User)
    query = (db.query(CounterShift, person.username, closer.username).join(person, person.id == CounterShift.user_id)
             .outerjoin(closer, closer.id == CounterShift.closed_by_user_id))
    kinds = {"open": CounterShift.closed_at.is_(None), "closed": CounterShift.closed_at.is_not(None),
             "different": CounterShift.counted_cash != CounterShift.expected_cash}
    if params.status:
        if params.status not in kinds:
            _error("Unknown status", status.HTTP_422_UNPROCESSABLE_CONTENT)
        query = query.filter(kinds[params.status])
    if params.search:
        query = query.filter(person.username.icontains(params.search, autoescape=True))
    ordering = resolve_ordering(params, {"opened_at": CounterShift.opened_at, "username": person.username},
                                "opened_at", CounterShift.id)
    rows, total = paginate(query, params, ordering)
    return paginated_body([_whole(db, *row) for row in rows], total, params, "Shifts retrieved")


def shift_detail_service(db: Session, shift_id: int) -> dict:
    """One shift with every cash move and refund in it."""
    shift = db.get(CounterShift, shift_id)
    if shift is None:
        _error("Shift not found", status.HTTP_404_NOT_FOUND)
    refunds = db.execute(
        select(CounterRefund, AdjustmentNote.adjustment_number, PaymentReceipt.receipt_number, User.username)
        .join(AdjustmentNote, AdjustmentNote.id == CounterRefund.adjustment_note_id)
        .join(CounterSale, CounterSale.id == CounterRefund.counter_sale_id)
        .join(PaymentReceipt, PaymentReceipt.id == CounterSale.payment_receipt_id)
        .join(User, User.id == CounterRefund.approved_by_user_id)
        .where(CounterRefund.shift_id == shift.id).order_by(CounterRefund.id))
    return {**_whole(db, shift, *_names(db, shift)), "cash_moves": _moves(db, shift), "refunds": [
        {"id": r.id, "number": number, "receipt_number": receipt, "amount": r.amount, "method": r.method,
         "approved_by": approver, "refunded_at": r.refunded_at} for r, number, receipt, approver in refunds]}
