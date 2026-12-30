"""Pay runs: one month's pay of the owner and employees, from the register to the ledger.

    DRAFT --confirm--> CONFIRMED --pay--> PAID --void--> VOID
      ^------reopen-------'  `------void------^

- A DRAFT follows the register. Confirming checks everything again, gives the run its number and copies
  what the slips need; from then on a change in the register does not reach it. A reopened run keeps its
  number, so it is voided, not deleted.
- One person is paid once for a month: a second run of the month can hold only those the first one left out.
  Voiding a run frees them again.
- Paying is recorded once: the run is locked, and a second request finds it PAID. The page also sends the
  total it showed, so nobody confirms or pays an amount they didn't see.
- A monthly rate pays the whole month; for part of one, rate x days / 30. A daily rate pays rate x days.
- The owner of a sole proprietor's shop is not its employee: their line is posted as drawings
  (``gl_document_lines``), with nothing withheld. Employees can be in the register but can't be paid yet: what
  the law has the shop withhold from them comes with the next step.
- The audit log and the ledger name the run, never a person's pay.

Locks: ``lock_payroll`` (one change to the register or a run at a time), then the run, then the ledger's.
"""
import calendar
from datetime import date
from decimal import Decimal

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core import batch_eligibility
from app.core.document_numbers import allocate_number
from app.core.exceptions import AppException
from app.core.money import round_money
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, Employee, EmployeePayRate, GlPosting, JournalEntry, PayRun, PayRunItem, User
from app.schemas.payroll_schema import PayRunConfirm, PayRunCreate, PayRunPay, PayRunUpdate
from app.services import gl_document_posting, quotation_service
from app.services.payroll_pdf import render_pay_slip

RUN_DOC = "PAY"
PAYROLL_LOCK_KEY = 0x5041_5901  # "PAY" 1
ZERO = Decimal("0.00")
MONTH_DAYS = 30  # a day of a monthly salary is 1/30 of it, whatever the month
SNAPSHOT_FIELDS = ("employee_code", "full_name", "position", "bank_name", "bank_account_no")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def lock_payroll(db: Session) -> None:
    db.execute(select(func.pg_advisory_xact_lock(PAYROLL_LOCK_KEY)))


def _audit(db: Session, user: User, action: str, run: PayRun, detail: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="pay_runs", record_id=run.id,
                    description=f"{run.run_number or f'draft #{run.id}'} ({run.period_month:%Y-%m}): {detail}"[:500]))


# ================================================================ working out the pay


def month_end(month: date) -> date:
    return month.replace(day=calendar.monthrange(month.year, month.month)[1])


def rate_of(employee: Employee, month: date) -> EmployeePayRate | None:
    """The rate in effect in a month (``rates`` is newest first)."""
    return next((rate for rate in employee.rates if rate.effective_from <= month), None)


def _works_in(employee: Employee, month: date) -> bool:
    return employee.start_date <= month_end(month) and (employee.end_date is None or employee.end_date >= month)


def _usual_days(employee: Employee, basis: str, month: date) -> Decimal | None:
    """What the register says: the whole month, or the calendar days between the first and last day of work."""
    if basis == "DAILY":
        return Decimal("0.00")  # someone has to say how many
    first, last = max(employee.start_date, month), min(employee.end_date or date.max, month_end(month))
    if (first, last) == (month, month_end(month)):
        return None
    return Decimal(min((last - first).days + 1, MONTH_DAYS))


def _fill(item: PayRunItem, employee: Employee, rate: EmployeePayRate, days: Decimal | None) -> None:
    days = None if days is None else days.quantize(Decimal("0.01"))
    item.kind = employee.kind
    item.pay_rate_id, item.pay_basis, item.rate, item.days = rate.id, rate.pay_basis, rate.amount, days
    if rate.pay_basis == "DAILY":
        item.gross = round_money(rate.amount * days)
    else:
        item.gross = rate.amount if days is None else round_money(rate.amount * days / MONTH_DAYS)
    item.net = item.gross


def _total(run: PayRun) -> None:
    run.gross_total = sum((item.gross for item in run.items), ZERO)
    run.net_total = sum((item.net for item in run.items), ZERO)


def refresh_drafts(db: Session, employee: Employee, *, reset_days: bool = False) -> None:
    """The register changed: work out this person's line in every draft again."""
    db.flush()
    for run in db.execute(select(PayRun).join(PayRunItem, PayRunItem.pay_run_id == PayRun.id).where(
            PayRun.status == "DRAFT", PayRunItem.employee_id == employee.id)).scalars().all():
        item = next(i for i in run.items if i.employee_id == employee.id)
        rate = rate_of(employee, run.period_month)
        if rate is None:
            continue  # confirming the run says so
        keep = not reset_days and item.pay_basis == rate.pay_basis
        _fill(item, employee, rate, item.days if keep else _usual_days(employee, rate.pay_basis, run.period_month))
        _total(run)


def _problem(employee: Employee, month: date) -> str | None:
    """Why someone can't be in a run of this month."""
    if employee.kind != "OWNER":
        return "STAFF_NOT_READY"
    if not _works_in(employee, month):
        return "NOT_WORKING"
    if rate_of(employee, month) is None:
        return "NO_RATE"
    return None


PROBLEM_TEXT = {
    "STAFF_NOT_READY": "employees can't be paid yet: social security and withholding tax are not worked out",
    "NOT_WORKING": "doesn't work in this month",
    "NO_RATE": "has no pay rate for this month",
    "IN_ANOTHER_RUN": "is already in another pay run of this month",
}


def _taken(db: Session, month: date, except_run: int | None = None) -> dict[int, str]:
    """Who is in a run of this month that still counts, and in which."""
    query = select(PayRunItem.employee_id, PayRun.id, PayRun.run_number).join(
        PayRun, PayRun.id == PayRunItem.pay_run_id).where(PayRun.period_month == month, PayRun.status != "VOID")
    if except_run is not None:
        query = query.where(PayRun.id != except_run)
    return {employee_id: number or f"#{run_id}" for employee_id, run_id, number in db.execute(query)}


def _people(db: Session, ids) -> dict[int, Employee]:
    return {e.id: e for e in db.execute(select(Employee).where(Employee.id.in_(list(ids)))
                                        .options(selectinload(Employee.rates))
                                        .execution_options(populate_existing=True)).scalars()}


def _payable(db: Session, month: date, ids: list[int], except_run: int | None = None) -> dict[int, Employee]:
    people, taken = _people(db, ids), _taken(db, month, except_run)
    for employee_id in ids:
        employee = people.get(employee_id)
        if employee is None:
            _invalid(f"Employee {employee_id} not found")
        problem = "IN_ANOTHER_RUN" if employee_id in taken else _problem(employee, month)
        if problem:
            _error(f"{employee.employee_code} {PROBLEM_TEXT[problem]}")
    return people


# ================================================================ reading


def _summary(run: PayRun, headcount: int) -> dict:
    return {
        "id": run.id,
        "run_number": run.run_number,
        "status": run.status,
        "period_month": run.period_month,
        "headcount": headcount,
        "gross_total": run.gross_total,
        "net_total": run.net_total,
        "pay_date": run.pay_date,
        "method": run.method,
        "created_at": run.created_at,
    }


def list_runs_service(db: Session, params: ListParams) -> dict:
    query = db.query(PayRun)
    if params.status:
        query = query.filter(PayRun.status == params.status.upper())
    ordering = resolve_ordering(params, {"period_month": PayRun.period_month, "net_total": PayRun.net_total,
                                         "pay_date": PayRun.pay_date}, "period_month", PayRun.id)
    runs, total = paginate(query, params, ordering)
    counts = dict(db.execute(select(PayRunItem.pay_run_id, func.count()).where(
        PayRunItem.pay_run_id.in_([run.id for run in runs])).group_by(PayRunItem.pay_run_id)).all())
    return paginated_body([_summary(run, counts.get(run.id, 0)) for run in runs], total, params, "Pay runs retrieved")


def candidates_service(db: Session, month: date) -> dict:
    """Everyone who works in the month, and why some of them can't be in a new run."""
    if month.day != 1:
        _invalid("Send the first day of the month")
    taken = _taken(db, month)
    people = db.execute(select(Employee).options(selectinload(Employee.rates)).order_by(Employee.id)).scalars().all()
    rows = []
    for employee in people:
        if not _works_in(employee, month):
            continue
        rate = rate_of(employee, month)
        rows.append({
            "employee_id": employee.id, "employee_code": employee.employee_code, "full_name": employee.full_name,
            "kind": employee.kind, "position": employee.position,
            "pay_basis": rate.pay_basis if rate else None, "amount": rate.amount if rate else None,
            "problem": "IN_ANOTHER_RUN" if employee.id in taken else _problem(employee, month),
            "run_number": taken.get(employee.id),
        })
    return phase8_json({"period_month": month, "items": sorted(rows, key=lambda row: row["kind"] != "OWNER")})


def _snapshot(employee: Employee) -> dict:
    return {name: getattr(employee, name) for name in SNAPSHOT_FIELDS}


def _ledger(db: Session, run_id: int) -> dict | None:
    """Where the entry of a paid run stands; None while the ledger does not know the run."""
    row = db.execute(select(GlPosting.status, GlPosting.journal_entry_id, JournalEntry.entry_number)
                     .outerjoin(JournalEntry, JournalEntry.id == GlPosting.journal_entry_id)
                     .where(GlPosting.source_type == "PAY_RUN", GlPosting.source_id == run_id)).one_or_none()
    return row and {"status": row.status, "journal_entry_id": row.journal_entry_id, "entry_number": row.entry_number}


def run_detail(db: Session, run: PayRun) -> dict:
    live = _people(db, [item.employee_id for item in run.items if item.employee_snapshot is None])
    names = dict(db.execute(select(User.id, User.username).where(User.id.in_(
        [i for i in (run.created_by_user_id, run.confirmed_by_user_id, run.paid_by_user_id, run.voided_by_user_id)
         if i]))).all())
    return phase8_json({
        **_summary(run, len(run.items)),
        "reference": run.reference,
        "notes": run.notes,
        "void_reason": run.void_reason,
        "created_by": names.get(run.created_by_user_id),
        "confirmed_at": run.confirmed_at,
        "confirmed_by": names.get(run.confirmed_by_user_id),
        "paid_at": run.paid_at,
        "paid_by": names.get(run.paid_by_user_id),
        "voided_at": run.voided_at,
        "voided_by": names.get(run.voided_by_user_id),
        "ledger": _ledger(db, run.id),
        "drawings_total": sum((i.gross for i in run.items if i.kind == "OWNER"), ZERO),
        "wages_total": sum((i.gross for i in run.items if i.kind != "OWNER"), ZERO),
        "items": [{
            "id": item.id, "line_no": item.line_no, "employee_id": item.employee_id, "kind": item.kind,
            "pay_basis": item.pay_basis, "rate": item.rate, "days": item.days, "gross": item.gross, "net": item.net,
            **(item.employee_snapshot or _snapshot(live[item.employee_id])),
        } for item in run.items],
    })


def _run(db: Session, run_id: int) -> PayRun:
    run = db.get(PayRun, run_id)
    if run is None:
        _error("Pay run not found", status.HTTP_404_NOT_FOUND)
    return run


def get_run_service(db: Session, run_id: int) -> dict:
    return run_detail(db, _run(db, run_id))


def slip_service(db: Session, run_id: int, item_id: int, logo: bytes | None) -> tuple[bytes, str]:
    """One person's slip and its file name. Before the run is paid it is marked as a draft."""
    run = _run(db, run_id)
    item = next((i for i in run.items if i.id == item_id), None)
    if item is None:
        _error("Pay slip not found", status.HTTP_404_NOT_FOUND)
    person = item.employee_snapshot or _snapshot(_people(db, [item.employee_id])[item.employee_id])
    seller = run.seller_snapshot or quotation_service._seller_snapshot(db)
    return render_pay_slip(run, item, person, seller, logo), f"{run.run_number or 'draft'}-{person['employee_code']}.pdf"


# ================================================================ writing


def _locked(db: Session, run_id: int, *statuses: str) -> PayRun:
    lock_payroll(db)
    run = db.execute(select(PayRun).where(PayRun.id == run_id).with_for_update()
                     .execution_options(populate_existing=True)).scalar_one_or_none()
    if run is None:
        _error("Pay run not found", status.HTTP_404_NOT_FOUND)
    db.refresh(run, ["items"])
    if run.status not in statuses:
        _error(f"The pay run is {run.status}")
    return run


def _seen(run: PayRun, expected: Decimal) -> None:
    if run.net_total != expected:
        _error("The total has changed since this page was opened; check it again")


def create_run_service(db: Session, data: PayRunCreate, user: User) -> dict:
    with UnitOfWork(db):
        lock_payroll(db)
        people = _payable(db, data.period_month, data.employee_ids)
        run = PayRun(status="DRAFT", period_month=data.period_month, created_by_user_id=user.id)
        for number, employee_id in enumerate(data.employee_ids, start=1):
            employee = people[employee_id]
            rate = rate_of(employee, data.period_month)
            item = PayRunItem(line_no=number, employee_id=employee_id)
            _fill(item, employee, rate, _usual_days(employee, rate.pay_basis, data.period_month))
            run.items.append(item)
        _total(run)
        db.add(run)
        db.flush()
        _audit(db, user, "CREATE_PAY_RUN", run, f"{len(run.items)} people")
    return get_run_service(db, run.id)


def update_run_service(db: Session, run_id: int, data: PayRunUpdate, user: User) -> dict:
    """Days worked and who stays in. Someone new needs a run of their own, or this draft made again."""
    with UnitOfWork(db):
        run = _locked(db, run_id, "DRAFT")
        days = {line.employee_id: line.days for line in data.items}
        stray = set(days) - {item.employee_id for item in run.items}
        if stray:
            _invalid(f"Employee {min(stray)} is not in this pay run")
        people = _payable(db, run.period_month, list(days), run.id)
        run.items[:] = [item for item in run.items if item.employee_id in days]
        for item in run.items:
            employee, given = people[item.employee_id], days[item.employee_id]
            rate = rate_of(employee, run.period_month)
            if rate.pay_basis == "DAILY" and given is None:
                _invalid(f"{employee.employee_code}: enter the days worked")
            if rate.pay_basis == "MONTHLY" and given is not None and given > MONTH_DAYS:
                _invalid(f"{employee.employee_code}: a monthly rate has {MONTH_DAYS} days")
            _fill(item, employee, rate, given)
        run.notes = data.notes or None
        _total(run)
        _audit(db, user, "UPDATE_PAY_RUN", run, f"{len(run.items)} people")
    return get_run_service(db, run_id)


def delete_run_service(db: Session, run_id: int, user: User) -> dict:
    with UnitOfWork(db):
        run = _locked(db, run_id, "DRAFT")
        if run.run_number is not None:
            _error("This pay run has a number already; void it instead")
        _audit(db, user, "DELETE_PAY_RUN", run, "draft removed")
        db.delete(run)
    return {"id": run_id, "deleted": True}


def confirm_run_service(db: Session, run_id: int, data: PayRunConfirm, user: User) -> dict:
    with UnitOfWork(db):
        run = _locked(db, run_id, "DRAFT")
        people = _payable(db, run.period_month, [item.employee_id for item in run.items], run.id)
        _seen(run, data.expected_net_total)
        for item in run.items:
            employee = people[item.employee_id]
            if item.net <= 0:
                _error(f"{employee.employee_code} would be paid nothing; enter the days worked or take them out")
            item.employee_snapshot = _snapshot(employee)
        run.run_number = run.run_number or allocate_number(db, RUN_DOC, batch_eligibility.business_today())
        run.seller_snapshot = quotation_service._seller_snapshot(db)
        run.status = "CONFIRMED"
        run.confirmed_at, run.confirmed_by_user_id = func.now(), user.id
        _audit(db, user, "CONFIRM_PAY_RUN", run, f"{len(run.items)} people")
    return get_run_service(db, run_id)


def reopen_run_service(db: Session, run_id: int, user: User) -> dict:
    with UnitOfWork(db):
        run = _locked(db, run_id, "CONFIRMED")
        people = _people(db, [item.employee_id for item in run.items])
        run.status = "DRAFT"
        run.confirmed_at = run.confirmed_by_user_id = run.seller_snapshot = None
        for item in run.items:
            item.employee_snapshot = None
            employee = people[item.employee_id]
            rate = rate_of(employee, run.period_month)
            days = item.days if rate.pay_basis == item.pay_basis else _usual_days(employee, rate.pay_basis,
                                                                                run.period_month)
            _fill(item, employee, rate, days)  # the register may have changed meanwhile
        _total(run)
        _audit(db, user, "REOPEN_PAY_RUN", run, "back to draft")
    return get_run_service(db, run_id)


def pay_run_service(db: Session, run_id: int, data: PayRunPay, user: User) -> dict:
    with UnitOfWork(db):
        run = _locked(db, run_id, "CONFIRMED")
        _seen(run, data.expected_net_total)
        if data.pay_date > batch_eligibility.business_today():
            _invalid("The payment date can't be in the future")
        if data.pay_date < run.period_month:
            _invalid("The payment date can't be before the month that is paid")
        run.status = "PAID"
        run.pay_date, run.method, run.reference = data.pay_date, data.method, data.reference or None
        run.paid_at, run.paid_by_user_id = func.now(), user.id
        _audit(db, user, "PAY_PAY_RUN", run, f"paid on {run.pay_date}, {run.method}")
        gl_document_posting.document_recorded(db, "PAY_RUN", run.id, user)
    return get_run_service(db, run_id)


def void_run_service(db: Session, run_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        run = _locked(db, run_id, "DRAFT", "CONFIRMED", "PAID")
        if run.run_number is None:
            _error("This draft has no number yet; delete it instead")
        was_paid = run.status == "PAID"
        run.status = "VOID"
        run.void_reason = reason
        run.voided_at, run.voided_by_user_id = func.now(), user.id
        _audit(db, user, "VOID_PAY_RUN", run, f"Reason: {reason}")
        if was_paid:
            gl_document_posting.document_voided(db, "PAY_RUN", run.id, reason, user)
    return get_run_service(db, run_id)
