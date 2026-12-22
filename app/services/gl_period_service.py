"""GL0-GL2: fiscal years, their monthly periods, and closing them (Admin only).

Fiscal years follow each other without a gap or an overlap, so every date
from the first year on belongs to exactly one period. A year is 12 months; a
company's first (or changed) year may be shorter. A year set up by mistake can
be deleted while nothing has been posted in it.

Closing (GL2): the closed periods are always the oldest ones, without a gap.
Closing a period closes every open one before it; reopening one reopens every
closed one after it. A period closes once it has ended and every document
dated in it is posted. Nothing is posted into a CLOSED period (the posting
service and a database trigger both refuse), so its figures stay as reported.
A year needs no closing entry: reports carry earlier years' profit forward.
"""
from datetime import date, timedelta

from fastapi import status
from sqlalchemy import case, exists, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import AccountingPeriod, AuditLog, FiscalYear, GlPosting, GlPostingSettings, JournalEntry, User
from app.schemas.gl_schema import FiscalYearInput
from app.services.gl_document_posting import not_recorded
from app.services.gl_posting_service import current_opening

YEAR_LOCK_KEY = 0x474C_0002  # "GL" 2


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, user: User, action: str, year: FiscalYear) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="fiscal_years", record_id=year.id,
                    description=f"{year.name}: {year.start_date} to {year.end_date}, {len(year.periods)} periods"))


def _month_after(day: date, months: int) -> date:
    """The first day of the month ``months`` after ``day``'s month."""
    index = day.year * 12 + day.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


def _default_name(start: date, end: date) -> str:
    return str(start.year) if start.year == end.year else f"{start.year}/{end.year}"


def _view(year: FiscalYear, has_entries: bool) -> dict:
    return {
        "id": year.id,
        "name": year.name,
        "start_date": year.start_date,
        "end_date": year.end_date,
        "has_entries": has_entries,
        "periods": [{"id": p.id, "period_no": p.period_no, "start_date": p.start_date, "end_date": p.end_date,
                     "status": p.status} for p in year.periods],
    }


def _entries_in_year():
    return (exists().where(JournalEntry.period_id == AccountingPeriod.id,
                           AccountingPeriod.fiscal_year_id == FiscalYear.id))


def list_fiscal_years_service(db: Session) -> list[dict]:
    """Newest first, each with its periods in order."""
    rows = db.execute(select(FiscalYear, _entries_in_year()).options(selectinload(FiscalYear.periods))
                      .order_by(FiscalYear.start_date.desc())).all()
    return [_view(year, used) for year, used in rows]


def create_fiscal_year_service(db: Session, data: FiscalYearInput, user: User) -> dict:
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(YEAR_LOCK_KEY)))
        start = data.start_date
        after = _month_after(start, data.months)
        end = after - timedelta(days=1)
        first, last = db.execute(select(func.min(FiscalYear.start_date), func.max(FiscalYear.end_date))).one()
        if first is not None and start != last + timedelta(days=1) and after != first:
            _error(f"Fiscal years must follow each other: the next one starts on {last + timedelta(days=1)}")
        if first is not None and start < first and db.execute(
                select(exists().where(AccountingPeriod.status == "CLOSED"))).scalar():
            _error("A year can't be added before a closed period")
        name = data.name or _default_name(start, end)
        if db.execute(select(FiscalYear.id).where(FiscalYear.name == name)).first() is not None:
            _error("A fiscal year with this name already exists")
        year = FiscalYear(name=name, start_date=start, end_date=end, created_by_user_id=user.id)
        for i in range(data.months):
            year.periods.append(AccountingPeriod(
                period_no=i + 1, start_date=_month_after(start, i),
                end_date=_month_after(start, i + 1) - timedelta(days=1), status="OPEN"))
        db.add(year)
        db.flush()
        _audit(db, user, "CREATE_FISCAL_YEAR", year)
    return _view(year, False)


def delete_fiscal_year_service(db: Session, year_id: int, user: User) -> dict:
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(YEAR_LOCK_KEY)))
        year = db.get(FiscalYear, year_id)
        if year is None:
            _error("Fiscal year not found", status.HTTP_404_NOT_FOUND)
        # Wait for postings in progress (they hold the period FOR SHARE), then look.
        period_ids = db.execute(select(AccountingPeriod.id).where(AccountingPeriod.fiscal_year_id == year.id)
                                .with_for_update()).scalars().all()
        if db.execute(select(exists().where(JournalEntry.period_id.in_(period_ids)))).scalar():
            _error("A fiscal year with journal entries can't be deleted")
        first, last = db.execute(select(func.min(FiscalYear.start_date), func.max(FiscalYear.start_date))).one()
        if year.start_date not in (first, last):
            _error("Only the first or the last fiscal year can be deleted")
        _audit(db, user, "DELETE_FISCAL_YEAR", year)
        db.delete(year)
    return {"id": year_id, "deleted": True}


# ================================================================ closing (GL2)


def _month(period: AccountingPeriod) -> dict:
    return {"id": period.id, "start_date": period.start_date, "end_date": period.end_date}


def _period(db: Session, period_id: int) -> AccountingPeriod:
    period = db.get(AccountingPeriod, period_id, populate_existing=True)
    if period is None:
        _error("Accounting period not found", status.HTTP_404_NOT_FOUND)
    return period


def _to_close(db: Session, period: AccountingPeriod, *, lock: bool) -> list[AccountingPeriod]:
    """``period`` and every open one before it. The lock waits for postings in progress (FOR SHARE)."""
    if period.status == "CLOSED":
        _error("This period is already closed")
    query = select(AccountingPeriod).where(
        AccountingPeriod.status == "OPEN", AccountingPeriod.start_date <= period.start_date
        ).order_by(AccountingPeriod.start_date)
    return list(db.execute(query.with_for_update() if lock else query).scalars())


def _findings(db: Session, periods: list[AccountingPeriod]) -> tuple[list[dict], list[dict]]:
    """(what stops the periods from closing, what is worth a look first), as codes with counts."""
    first, until = periods[0].start_date, periods[-1].end_date
    due = case((GlPosting.status == "REVERSE_WAITING", GlPosting.void_date), else_=GlPosting.entry_date)
    waiting, cost_missing = db.execute(select(
        func.count().filter(GlPosting.problem.is_not(None), due <= until),
        func.count().filter(GlPosting.cost_note == "MISSING", or_(
            GlPosting.status == "POSTED", GlPosting.status == "EMPTY"), GlPosting.entry_date.between(first, until)),
    )).one()
    settings = db.get(GlPostingSettings, 1, populate_existing=True)
    problems = {
        "NOT_ENDED": int(until >= batch_eligibility.business_today()),
        "WAITING": waiting,
        "NOT_RECORDED": not_recorded(db, until),
    }
    warnings = {
        "COST_MISSING": cost_missing,
        "POSTING_OFF": int(settings is None or not settings.enabled),
        "NO_OPENING_BALANCES": int(settings is not None and settings.start_date is not None
                                   and settings.start_date <= until and current_opening(db) is None),
    }
    return ([{"code": code, "count": count} for code, count in problems.items() if count],
            [{"code": code, "count": count} for code, count in warnings.items() if count])


def close_check_service(db: Session, period_id: int) -> dict:
    """What closing up to this period would do, and whether it can be done now."""
    periods = _to_close(db, _period(db, period_id), lock=False)
    problems, warnings = _findings(db, periods)
    return {"periods": [_month(p) for p in periods], "problems": problems, "warnings": warnings}


def _set_status(db: Session, periods: list[AccountingPeriod], value: str, action: str, note: str,
                user: User) -> list[dict]:
    for period in periods:
        period.status = value
    db.add(AuditLog(username=user.username, action=action, table_name="accounting_periods", record_id=periods[-1].id,
                    description=f"{periods[0].start_date} to {periods[-1].end_date}, {len(periods)} periods{note}"[:500]))
    return [_month(p) for p in periods]


def close_period_service(db: Session, period_id: int, user: User) -> dict:
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(YEAR_LOCK_KEY)))
        periods = _to_close(db, _period(db, period_id), lock=True)
        problems, _ = _findings(db, periods)
        if problems:
            _error("The period can't be closed yet: " + ", ".join(f"{p['code']} ({p['count']})" for p in problems))
        changed = _set_status(db, periods, "CLOSED", "CLOSE_PERIOD", "", user)
    return {"periods": changed}


def reopen_period_service(db: Session, period_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(YEAR_LOCK_KEY)))
        period = _period(db, period_id)
        if period.status == "OPEN":
            _error("This period is already open")
        periods = list(db.execute(select(AccountingPeriod).where(
            AccountingPeriod.status == "CLOSED", AccountingPeriod.start_date >= period.start_date
            ).order_by(AccountingPeriod.start_date).with_for_update()).scalars())
        changed = _set_status(db, periods, "OPEN", "REOPEN_PERIOD", f". Reason: {reason}", user)
    return {"periods": changed}
