"""GL0-GL2: /api/v1/gl, the general ledger (Admin only, including reads).

Chart of accounts, fiscal years and closing them, posting rules, the journal,
entries made by hand and the opening balances. Entries from documents are
posted by the documents themselves (``app.services.gl_document_posting``).
"""
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Header, Query

from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.gl_schema import (
    ChartTemplateInput,
    FiscalYearInput,
    GlAccountInput,
    GlAccountUpdate,
    GlSourceType,
    JournalSourceType,
    ManualEntryInput,
    MovePostingInput,
    OpeningBalancesInput,
    PostingRuleInput,
    PostingRunInput,
    PostingSettingsInput,
    ReopenPeriodInput,
    ReversalInput,
)
from app.services import (
    gl_account_service,
    gl_document_posting,
    gl_manual_service,
    gl_opening_suggestion,
    gl_period_service,
    gl_posting_service,
    gl_rules,
)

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


@router.get("/periods/{period_id}/close-check")
def check_period_close(period_id: int, db: DatabaseSession):
    return _ok("Period checked", gl_period_service.close_check_service(db, period_id))


@router.post("/periods/{period_id}/close")
def close_period(period_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Periods closed", gl_period_service.close_period_service(db, period_id, user))


@router.post("/periods/{period_id}/reopen")
def reopen_period(period_id: int, data: ReopenPeriodInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Periods reopened", gl_period_service.reopen_period_service(db, period_id, data.reason, user))


@router.get("/journal-entries")
def list_entries(db: DatabaseSession, params: ListParams = Depends(list_params), date_from: date | None = None,
                 date_to: date | None = None, account_id: int | None = Query(default=None, gt=0),
                 source_type: JournalSourceType | None = None):
    return gl_posting_service.list_entries_service(db, params, date_from, date_to, account_id, source_type)


@router.get("/journal-entries/{entry_id}")
def get_entry(entry_id: int, db: DatabaseSession):
    return _ok("Journal entry retrieved", gl_posting_service.get_entry_service(db, entry_id))


# ---------------------------------------------------------------- GL2: entries made by hand


@router.post("/journal-entries", status_code=201)
def post_manual_entry(
    data: ManualEntryInput, db: DatabaseSession, user: User = Depends(require_admin),
    operation_key: str = Header(..., alias="Idempotency-Key", min_length=1, max_length=128,
                                pattern=r"^[A-Za-z0-9._:-]+$"),
):
    return _ok("Journal entry posted", gl_manual_service.post_manual_entry_service(db, data, operation_key, user))


@router.post("/journal-entries/{entry_id}/reverse", status_code=201)
def reverse_manual_entry(entry_id: int, data: ReversalInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Journal entry reversed", gl_manual_service.reverse_manual_entry_service(db, entry_id, data, user))


@router.get("/opening-balances")
def get_opening_balances(db: DatabaseSession):
    return _ok("Opening balances retrieved", gl_manual_service.opening_balances_service(db))


@router.put("/opening-balances")
def save_opening_balances(data: OpeningBalancesInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Opening balances saved", gl_manual_service.save_opening_balances_service(db, data, user))


@router.delete("/opening-balances/{entry_id}")
def remove_opening_balances(entry_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Opening balances removed", gl_manual_service.remove_opening_balances_service(db, entry_id, user))


@router.get("/opening-balances/suggestion")
def suggest_opening_balances(db: DatabaseSession):
    return _ok("Opening balances worked out", gl_opening_suggestion.opening_suggestion_service(db))


# ---------------------------------------------------------------- GL1: posting documents


@router.get("/posting-setup")
def get_posting_setup(db: DatabaseSession):
    return _ok("Posting rules retrieved", gl_rules.posting_setup_service(db))


@router.put("/posting-setup/settings")
def update_posting_settings(data: PostingSettingsInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Posting settings updated",
               gl_rules.update_settings_service(db, data.enabled, data.start_date, user))


@router.post("/posting-setup/default-rules")
def fill_default_rules(db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Posting rules updated", gl_rules.fill_default_rules_service(db, user))


@router.put("/posting-setup/rules/{role}")
def set_posting_rule(role: str, data: PostingRuleInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Posting rule updated", gl_rules.set_rule_service(db, role, data.account_id, user))


@router.get("/postings")
def list_postings(db: DatabaseSession, params: ListParams = Depends(list_params),
                  show: Literal["waiting", "cost_missing"] = "waiting"):
    return gl_document_posting.list_postings_service(db, params, show)


@router.get("/postings/status")
def get_posting_status(db: DatabaseSession):
    return _ok("Posting status retrieved", gl_document_posting.posting_status_service(db))


@router.post("/postings/run")
def run_postings(data: PostingRunInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Documents posted", gl_document_posting.run_backlog(db, user, data.started_at))


@router.post("/postings/{posting_id}/move")
def move_posting(posting_id: int, data: MovePostingInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Document posted", gl_document_posting.move_posting_service(db, posting_id, data.entry_date, user))


@router.get("/documents/{source_type}/{source_id}")
def get_document_postings(source_type: GlSourceType, source_id: int, db: DatabaseSession):
    return _ok("Document entries retrieved",
               gl_document_posting.document_postings_service(db, source_type, source_id))
