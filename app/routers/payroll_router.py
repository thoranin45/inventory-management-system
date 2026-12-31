"""/api/v1/payroll: the employee register and pay runs.

Every route needs an admin who may see pay (``users.can_see_pay``), except the two about that right itself.
"""
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from fastapi.responses import Response

from app.core.dependencies import DatabaseSession, require_admin, require_pay_access
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.invoice_schema import VoidInput
from app.schemas.payroll_schema import (
    EmployeeCreate,
    EmployeeInput,
    FilingInput,
    PayRateInput,
    PayRunConfirm,
    PayRunCreate,
    PayRunPay,
    PayRunUpdate,
    RuleSetCheck,
    RuleSetInput,
)
from app.services import employee_service, pay_run_service, payroll_filing_service, payroll_rule_service, user_admin_service
from app.services.company_profile_service import get_company_logo_png

access_router = APIRouter(prefix="/payroll/access", tags=["Payroll"])
router = APIRouter(dependencies=[Depends(require_pay_access)], prefix="/payroll", tags=["Payroll"])

PayUser = Annotated[User, Depends(require_pay_access)]


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@access_router.get("")
def get_access(db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Pay access retrieved", user_admin_service.pay_access(db, user))


@access_router.post("/claim")
def claim_access(db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Pay access taken", user_admin_service.claim_pay_access(db, user))


# ---------------------------------------------------------------- register


@router.get("/employees")
def list_employees(db: DatabaseSession):
    return _ok("Employees retrieved", employee_service.list_employees_service(db))


@router.post("/employees", status_code=201)
def create_employee(data: EmployeeCreate, db: DatabaseSession, user: PayUser):
    return _ok("Employee added", employee_service.create_employee_service(db, data, user))


@router.get("/employees/{employee_id}")
def get_employee(employee_id: int, db: DatabaseSession):
    return _ok("Employee retrieved", employee_service.get_employee_service(db, employee_id))


@router.put("/employees/{employee_id}")
def update_employee(employee_id: int, data: EmployeeInput, db: DatabaseSession, user: PayUser):
    return _ok("Employee updated", employee_service.update_employee_service(db, employee_id, data, user))


@router.delete("/employees/{employee_id}")
def delete_employee(employee_id: int, db: DatabaseSession, user: PayUser):
    return _ok("Employee removed", employee_service.delete_employee_service(db, employee_id, user))


@router.post("/employees/{employee_id}/rates")
def save_rate(employee_id: int, data: PayRateInput, db: DatabaseSession, user: PayUser):
    return _ok("Pay rate saved", employee_service.save_rate_service(db, employee_id, data, user))


@router.delete("/employees/{employee_id}/rates/{rate_id}")
def delete_rate(employee_id: int, rate_id: int, db: DatabaseSession, user: PayUser):
    return _ok("Pay rate removed", employee_service.delete_rate_service(db, employee_id, rate_id, user))


# ---------------------------------------------------------------- social security and tax rates


@router.get("/rules")
def list_rules(db: DatabaseSession):
    return _ok("Rates retrieved", payroll_rule_service.list_rules_service(db))


@router.post("/rules")
def save_rules(data: RuleSetInput, db: DatabaseSession, user: PayUser):
    return _ok("Rates saved", payroll_rule_service.save_rules_service(db, data, user))


@router.post("/rules/{rule_id}/check")
def check_rules(rule_id: int, data: RuleSetCheck, db: DatabaseSession, user: PayUser):
    return _ok("Rates marked as checked", payroll_rule_service.check_rules_service(db, rule_id, data, user))


@router.delete("/rules/{rule_id}")
def delete_rules(rule_id: int, db: DatabaseSession, user: PayUser):
    return _ok("Rates removed", payroll_rule_service.delete_rules_service(db, rule_id, user))


# ---------------------------------------------------------------- pay runs


@router.get("/runs")
def list_runs(db: DatabaseSession, params: ListParams = Depends(list_params)):
    return pay_run_service.list_runs_service(db, params)


@router.get("/candidates")
def candidates(db: DatabaseSession, period_month: date):
    return _ok("People of the month retrieved", pay_run_service.candidates_service(db, period_month))


@router.post("/runs", status_code=201)
def create_run(data: PayRunCreate, db: DatabaseSession, user: PayUser):
    return _ok("Pay run draft created", pay_run_service.create_run_service(db, data, user))


@router.get("/runs/{run_id}")
def get_run(run_id: int, db: DatabaseSession):
    return _ok("Pay run retrieved", pay_run_service.get_run_service(db, run_id))


@router.put("/runs/{run_id}")
def update_run(run_id: int, data: PayRunUpdate, db: DatabaseSession, user: PayUser):
    return _ok("Pay run updated", pay_run_service.update_run_service(db, run_id, data, user))


@router.delete("/runs/{run_id}")
def delete_run(run_id: int, db: DatabaseSession, user: PayUser):
    return _ok("Pay run draft deleted", pay_run_service.delete_run_service(db, run_id, user))


@router.post("/runs/{run_id}/confirm")
def confirm_run(run_id: int, data: PayRunConfirm, db: DatabaseSession, user: PayUser):
    return _ok("Pay run confirmed", pay_run_service.confirm_run_service(db, run_id, data, user))


@router.post("/runs/{run_id}/reopen")
def reopen_run(run_id: int, db: DatabaseSession, user: PayUser):
    return _ok("Pay run is a draft again", pay_run_service.reopen_run_service(db, run_id, user))


@router.post("/runs/{run_id}/pay")
def pay_run(run_id: int, data: PayRunPay, db: DatabaseSession, user: PayUser):
    return _ok("Pay run paid", pay_run_service.pay_run_service(db, run_id, data, user))


@router.post("/runs/{run_id}/void")
def void_run(run_id: int, data: VoidInput, db: DatabaseSession, user: PayUser):
    return _ok("Pay run voided", pay_run_service.void_run_service(db, run_id, data.reason, user))


@router.get("/runs/{run_id}/items/{item_id}/slip")
def pay_slip(run_id: int, item_id: int, db: DatabaseSession):
    content, name = pay_run_service.slip_service(db, run_id, item_id, get_company_logo_png(db))
    return Response(content=content, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{name}"', "Cache-Control": "no-store"})


# ---------------------------------------------------------------- forms for the tax and social security offices


def _download(content: bytes, name: str, media_type: str, disposition: str = "attachment") -> Response:
    return Response(content=content, media_type=media_type, headers={
        "Content-Disposition": f'{disposition}; filename="{name}"', "Cache-Control": "no-store"})


@router.get("/filings")
def list_filings(db: DatabaseSession, year: int = Query(..., ge=2020, le=2100)):
    return _ok("Forms of the year retrieved", payroll_filing_service.year_service(db, year))


@router.post("/filings")
def submit_filing(data: FilingInput, db: DatabaseSession, user: PayUser):
    return _ok("Marked as sent in", payroll_filing_service.submit_service(db, data, user))


@router.delete("/filings/{filing_id}")
def withdraw_filing(filing_id: int, db: DatabaseSession, user: PayUser):
    return _ok("No longer marked as sent in", payroll_filing_service.withdraw_service(db, filing_id, user))


@router.get("/filings/{form}/{period}/file")
def filing_file(form: Literal["PND1", "SSO", "PND1A"], period: date, db: DatabaseSession):
    return _download(*payroll_filing_service.file_service(db, form, period))


@router.get("/certificates/{year}/{employee_id}")
def certificate(year: Annotated[int, Path(ge=2020, le=2100)], employee_id: int, db: DatabaseSession):
    return _download(*payroll_filing_service.certificate_service(db, year, employee_id), "application/pdf", "inline")
