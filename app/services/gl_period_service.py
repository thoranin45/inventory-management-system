"""GL0: fiscal years and their monthly periods (Admin only).

Fiscal years follow each other without a gap or an overlap, so every date
from the first year on belongs to exactly one period. A year is 12 months; a
company's first (or changed) year may be shorter. A year set up by mistake can
be deleted while nothing has been posted in it. Closing periods comes with
GL2; the posting service already refuses a CLOSED one.
"""
from datetime import date, timedelta

from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session, selectinload

from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import AccountingPeriod, AuditLog, FiscalYear, JournalEntry, User
from app.schemas.gl_schema import FiscalYearInput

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
