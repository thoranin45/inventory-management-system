"""I6: /api/v1/bank, bank statements and matching them with documents (Admin only, including reads)."""
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile

from app.core.config import settings
from app.core.dependencies import DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.bank_schema import BankAccountInput, IgnoreInput, MatchInput
from app.services import bank_service as service

router = APIRouter(dependencies=[Depends(require_admin)], prefix="/bank", tags=["Bank statements"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": data}


def _read_upload(file: UploadFile) -> bytes:
    # One byte past the limit is enough to know the file is too large.
    return file.file.read(settings.max_upload_bytes + 1)


@router.get("/accounts")
def list_accounts(db: DatabaseSession):
    return _ok("Bank accounts retrieved", service.list_accounts_service(db))


@router.post("/accounts", status_code=201)
def create_account(data: BankAccountInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Bank account added", service.save_account_service(db, None, data, user))


@router.put("/accounts/{account_id}")
def update_account(account_id: int, data: BankAccountInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Bank account saved", service.save_account_service(db, account_id, data, user))


@router.get("/accounts/{account_id}/statements")
def list_statements(account_id: int, db: DatabaseSession):
    return _ok("Statements retrieved", service.list_statements_service(db, account_id))


@router.post("/accounts/{account_id}/statements/preview")
def preview_statement(account_id: int, db: DatabaseSession, file: UploadFile = File(...),
                      layout: str | None = Form(default=None, max_length=1000)):
    """Read the file and say what an import would add. Saves nothing."""
    return _ok("Statement checked", service.preview_service(db, account_id, _read_upload(file),
                                                            settings.max_upload_bytes, layout))


@router.post("/accounts/{account_id}/statements", status_code=201)
def import_statement(account_id: int, db: DatabaseSession, file: UploadFile = File(...),
                     layout: str | None = Form(default=None, max_length=1000), user: User = Depends(require_admin)):
    return _ok("Statement imported", service.import_service(
        db, account_id, _read_upload(file), settings.max_upload_bytes, file.filename, layout, user))


@router.post("/accounts/{account_id}/auto-match")
def auto_match(account_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Matching finished", service.auto_match_service(db, account_id, user))


@router.delete("/statements/{statement_id}")
def remove_statement(statement_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Statement removed", service.remove_statement_service(db, statement_id, user))


@router.get("/transactions")
def list_transactions(db: DatabaseSession, params: ListParams = Depends(list_params),
                      bank_account_id: int | None = Query(default=None, gt=0),
                      direction: Literal["IN", "OUT"] | None = None,
                      date_from: date | None = None, date_to: date | None = None):
    return service.list_transactions_service(db, params, bank_account_id, direction, date_from, date_to)


@router.get("/transactions/{transaction_id}")
def get_transaction(transaction_id: int, db: DatabaseSession):
    return _ok("Bank transaction retrieved", service.get_transaction_service(db, transaction_id))


@router.post("/transactions/{transaction_id}/match")
def match_transaction(transaction_id: int, data: MatchInput, db: DatabaseSession,
                      user: User = Depends(require_admin)):
    return _ok("Bank transaction matched", service.match_service(db, transaction_id, data.kind, data.id, user))


@router.post("/transactions/{transaction_id}/ignore")
def ignore_transaction(transaction_id: int, data: IgnoreInput, db: DatabaseSession,
                       user: User = Depends(require_admin)):
    return _ok("Bank transaction ignored", service.ignore_service(db, transaction_id, data.reason, user))


@router.post("/transactions/{transaction_id}/reopen")
def reopen_transaction(transaction_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return _ok("Bank transaction opened again", service.reopen_service(db, transaction_id, user))
