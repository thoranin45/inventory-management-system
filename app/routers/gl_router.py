"""GL0: /api/v1/gl, the general ledger (Admin only, including reads).

Chart of accounts, fiscal years and a read-only journal. Entries are written
by ``app.services.gl_posting_service``, never by a request here.
"""
from datetime import date

from fastapi import APIRouter, Depends, Query

from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.gl_schema import ChartTemplateInput, FiscalYearInput, GlAccountInput, GlAccountUpdate
from app.services import gl_account_service, gl_period_service, gl_posting_service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/gl", tags=["General ledger"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


@router.get("/accounts")
def list_accounts(db: DatabaseSession):
    return _ok("Chart of accounts retrieved", gl_account_service.list_accounts_service(db))


@router.post("/accounts", status_code=201)
def create_account(data: GlAccountInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Account created", gl_account_service.create_account_service(db, data, user))


@router.post("/accounts/template", status_code=201)
def install_template(data: ChartTemplateInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Chart of accounts created", gl_account_service.install_template_service(db, user))


@router.put("/accounts/{account_id}")
def update_account(account_id: int, data: GlAccountUpdate, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Account updated", gl_account_service.update_account_service(db, account_id, data, user))


@router.delete("/accounts/{account_id}")
def delete_account(account_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Account deleted", gl_account_service.delete_account_service(db, account_id, user))


@router.get("/fiscal-years")
def list_fiscal_years(db: DatabaseSession):
    return _ok("Fiscal years retrieved", gl_period_service.list_fiscal_years_service(db))


@router.post("/fiscal-years", status_code=201)
def create_fiscal_year(data: FiscalYearInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Fiscal year created", gl_period_service.create_fiscal_year_service(db, data, user))


@router.delete("/fiscal-years/{year_id}")
def delete_fiscal_year(year_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Fiscal year deleted", gl_period_service.delete_fiscal_year_service(db, year_id, user))


@router.get("/journal-entries")
def list_entries(db: DatabaseSession, params: ListParams = Depends(list_params), date_from: date | None = None,
                 date_to: date | None = None, account_id: int | None = Query(default=None, gt=0)):
    return gl_posting_service.list_entries_service(db, params, date_from, date_to, account_id)


@router.get("/journal-entries/{entry_id}")
def get_entry(entry_id: int, db: DatabaseSession):
    return _ok("Journal entry retrieved", gl_posting_service.get_entry_service(db, entry_id))
