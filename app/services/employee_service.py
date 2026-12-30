"""The register of the people the shop pays: the owner and employees.

- A raise is a new rate from a month on, so slips already made keep theirs. A rate can be corrected until a
  confirmed or paid run used it, and removed until any run did.
- Someone who was in a pay run can't be deleted; their last day of work is filled in instead.
- Owner or employee can't change while a confirmed or paid run has them: the ledger treats the two differently.
- A draft pay run follows the register: every change here works its lines out again (``pay_run_service``).
- The audit log says what was done and to whom, never an amount or an ID number: every admin can read it.
"""
from datetime import date

from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session, selectinload

from app.core import batch_eligibility
from app.core.document_numbers import allocate_number
from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.core.thai_address import AddressParts, compose_address
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, Employee, EmployeePayRate, PayRun, PayRunItem, User
from app.schemas.payroll_schema import EmployeeCreate, EmployeeInput, PayRateInput
from app.services import pay_run_service

EMPLOYEE_DOC = "EMP"


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, user: User, action: str, employee: Employee, detail: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="employees", record_id=employee.id,
                    description=f"{employee.employee_code}: {detail}"[:500]))


def _locked(db: Session, employee_id: int) -> Employee:
    pay_run_service.lock_payroll(db)
    employee = db.execute(select(Employee).where(Employee.id == employee_id).with_for_update()
                          .execution_options(populate_existing=True)).scalar_one_or_none()
    if employee is None:
        _error("Employee not found", status.HTTP_404_NOT_FOUND)
    return employee


# ================================================================ reading


def _rate_view(rate: EmployeePayRate | None) -> dict | None:
    return rate and {"id": rate.id, "effective_from": rate.effective_from, "pay_basis": rate.pay_basis,
                     "amount": rate.amount}


def _summary(employee: Employee, today: date) -> dict:
    return {
        "id": employee.id,
        "employee_code": employee.employee_code,
        "kind": employee.kind,
        "full_name": employee.full_name,
        "nickname": employee.nickname,
        "position": employee.position,
        "start_date": employee.start_date,
        "end_date": employee.end_date,
        "is_active": employee.end_date is None or employee.end_date >= today,
        # a first rate still ahead of us is shown too, rather than nothing
        "current_rate": _rate_view(pay_run_service.rate_of(employee, today.replace(day=1))
                                   or (employee.rates[-1] if employee.rates else None)),
    }


def list_employees_service(db: Session) -> dict:
    today = batch_eligibility.business_today()
    rows = db.execute(select(Employee).options(selectinload(Employee.rates)).order_by(Employee.id)).scalars().all()
    people = [_summary(employee, today) for employee in rows]
    return phase8_json({"items": sorted(people, key=lambda p: (not p["is_active"], p["kind"] != "OWNER"))})


def _in_runs(db: Session, employee_id: int, *statuses: str) -> bool:
    query = select(PayRunItem.id).join(PayRun, PayRun.id == PayRunItem.pay_run_id).where(
        PayRunItem.employee_id == employee_id)
    if statuses:
        query = query.where(PayRun.status.in_(statuses))
    return bool(db.execute(select(query.exists())).scalar())


def _rates_in_runs(db: Session, employee_id: int) -> tuple[set[int], set[int]]:
    """The rates any run used, and those a confirmed or paid one did."""
    rows = db.execute(select(PayRunItem.pay_rate_id, PayRun.status).join(PayRun, PayRun.id == PayRunItem.pay_run_id)
                      .where(PayRunItem.employee_id == employee_id).distinct()).all()
    return {rate_id for rate_id, _ in rows}, {rate_id for rate_id, state in rows if state in ("CONFIRMED", "PAID")}


def employee_detail(db: Session, employee: Employee) -> dict:
    used, locked = _rates_in_runs(db, employee.id)
    pays = db.execute(select(PayRun, PayRunItem).join(PayRunItem, PayRunItem.pay_run_id == PayRun.id)
                      .where(PayRunItem.employee_id == employee.id, PayRun.status == "PAID")
                      .order_by(PayRun.period_month.desc(), PayRun.id.desc()).limit(24)).all()
    fields = ("title", "first_name", "last_name", "national_id", "phone", "address", "address_parts", "bank_name", "bank_account_no",
              "user_id", "sso_insured", "tax_allowances", "notes", "created_at", "updated_at")
    return phase8_json({
        **_summary(employee, batch_eligibility.business_today()),
        **{name: getattr(employee, name) for name in fields},
        "username": db.execute(select(User.username).where(User.id == employee.user_id)).scalar_one_or_none(),
        "rates": [{**_rate_view(rate), "can_remove": rate.id not in used, "can_correct": rate.id not in locked} for rate in employee.rates],
        "can_delete": not _in_runs(db, employee.id),
        "kind_locked": _in_runs(db, employee.id, "CONFIRMED", "PAID"),
        "payments": [{"pay_run_id": run.id, "item_id": item.id, "run_number": run.run_number,
                      "period_month": run.period_month, "pay_date": run.pay_date, "gross": item.gross,
                      "net": item.net} for run, item in pays],
    })


def get_employee_service(db: Session, employee_id: int) -> dict:
    employee = db.get(Employee, employee_id, populate_existing=True)
    if employee is None:
        _error("Employee not found", status.HTTP_404_NOT_FOUND)
    db.refresh(employee, ["rates"])
    return employee_detail(db, employee)


# ================================================================ writing


def _check(db: Session, data: EmployeeInput, employee_id: int | None) -> None:
    def taken(*conditions) -> bool:
        query = select(exists().where(*conditions, *([Employee.id != employee_id] if employee_id else [])))
        return bool(db.execute(query).scalar())

    if data.kind == "OWNER" and taken(Employee.kind == "OWNER"):
        _error("The owner is already in the register; a sole proprietor's shop has one owner")
    if data.national_id and taken(Employee.national_id == data.national_id):
        _error("Someone with this ID number is already in the register")
    if data.user_id is not None:
        if db.get(User, data.user_id) is None:
            _error("User not found", status.HTTP_422_UNPROCESSABLE_CONTENT)
        if taken(Employee.user_id == data.user_id):
            _error("This user is already linked to someone else in the register")


def _values(data: EmployeeInput) -> dict:
    """The columns; what is the same as nothing claimed is stored as nothing."""
    claimed = {name: value for name, value in data.tax_allowances.model_dump(mode="json").items()
               if value and value != "0.00"}
    parts = {name: value for name, value in (data.address_parts or AddressParts()).model_dump().items() if value}
    return {**data.model_dump(exclude={"pay_basis", "amount", "tax_allowances", "address_parts"}),
            "tax_allowances": claimed, "address_parts": parts or None, "address": compose_address(data.address_parts, "th")}


def create_employee_service(db: Session, data: EmployeeCreate, user: User) -> dict:
    with UnitOfWork(db):
        pay_run_service.lock_payroll(db)
        _check(db, data, None)
        employee = Employee(**_values(data), created_by_user_id=user.id,
                            employee_code=allocate_number(db, EMPLOYEE_DOC, batch_eligibility.business_today()))
        employee.rates = [EmployeePayRate(effective_from=data.start_date.replace(day=1), pay_basis=data.pay_basis,
                                          amount=data.amount, created_by_user_id=user.id)]
        db.add(employee)
        db.flush()
        _audit(db, user, "CREATE_EMPLOYEE", employee, f"added as {employee.kind}")
    return get_employee_service(db, employee.id)


def update_employee_service(db: Session, employee_id: int, data: EmployeeInput, user: User) -> dict:
    with UnitOfWork(db):
        employee = _locked(db, employee_id)
        _check(db, data, employee.id)
        if data.kind != employee.kind and _in_runs(db, employee.id, "CONFIRMED", "PAID"):
            _error("Owner or employee can't change: a confirmed or paid pay run has this person. Void it first")
        if employee.rates and data.start_date.replace(day=1) < employee.rates[-1].effective_from:
            _error("There is no rate for the month work starts; add one from that month first")
        dates_changed = (employee.start_date, employee.end_date) != (data.start_date, data.end_date)
        new = _values(data)
        changed = [name for name, value in new.items() if getattr(employee, name) != value]
        for name in changed:
            setattr(employee, name, new[name])
        if changed:
            employee.updated_at = func.now()
            _audit(db, user, "UPDATE_EMPLOYEE", employee, f"changed {', '.join(name for name in changed if name != 'address_parts')}")
            pay_run_service.refresh_drafts(db, employee, reset_days=dates_changed)
    return get_employee_service(db, employee_id)


def delete_employee_service(db: Session, employee_id: int, user: User) -> dict:
    with UnitOfWork(db):
        employee = _locked(db, employee_id)
        if _in_runs(db, employee.id):
            _error("A pay run has this person; fill in their last day of work instead")
        _audit(db, user, "DELETE_EMPLOYEE", employee, "removed")
        db.delete(employee)
    return {"id": employee_id, "deleted": True}


def save_rate_service(db: Session, employee_id: int, data: PayRateInput, user: User) -> dict:
    """Add the rate of a month, or correct it."""
    with UnitOfWork(db):
        employee = _locked(db, employee_id)
        rate = next((r for r in employee.rates if r.effective_from == data.effective_from), None)
        if rate is None:
            db.add(EmployeePayRate(employee_id=employee.id, **data.model_dump(), created_by_user_id=user.id))
        elif rate.id in _rates_in_runs(db, employee.id)[1]:
            _error("A confirmed or paid pay run used the rate of this month; void it first, "
                   "or start the new rate from a later month")
        else:
            rate.pay_basis, rate.amount = data.pay_basis, data.amount
        db.flush()
        db.refresh(employee, ["rates"])
        _audit(db, user, "SAVE_PAY_RATE", employee,
               f"{'corrected the' if rate else 'new'} rate from {data.effective_from:%Y-%m}")
        pay_run_service.refresh_drafts(db, employee)
    return get_employee_service(db, employee_id)


def delete_rate_service(db: Session, employee_id: int, rate_id: int, user: User) -> dict:
    with UnitOfWork(db):
        employee = _locked(db, employee_id)
        rate = next((r for r in employee.rates if r.id == rate_id), None)
        if rate is None:
            _error("Rate not found", status.HTTP_404_NOT_FOUND)
        if db.execute(select(exists().where(PayRunItem.pay_rate_id == rate.id))).scalar():
            _error("A pay run used this rate; add a new one from a later month instead")
        left = [r.effective_from for r in employee.rates if r.id != rate.id]
        if not left or min(left) > employee.start_date.replace(day=1):
            _error("This is the rate of the month work starts; add another one from that month first")
        _audit(db, user, "DELETE_PAY_RATE", employee, f"removed the rate from {rate.effective_from:%Y-%m}")
        db.delete(rate)
    return get_employee_service(db, employee_id)
