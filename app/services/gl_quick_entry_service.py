"""Everyday money entries in plain words (Admin only).

"Pay rent" names one account of the chart. The page asks what the money was
for, how much, and which cash or bank account it went through, and posts an
ordinary manual entry (``gl_manual_service``): paying debits the named account
and credits the money account, receiving is the other way round.

The list is data, so an accountant can point "Pay rent" at another account or
add a line without a code change.

- An account named here stays on, stays a posting account and can't be
  deleted: change the line first (``gl_account_service`` checks it).
- Receivables, payables, goods received and inventory are kept by documents,
  and moving money between two money accounts has its own form, so none of
  those accounts can be named here.
"""
from fastapi import status
from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, GlAccount, GlPostingRule, GlQuickEntry, User
from app.schemas.gl_schema import QuickEntryInput
from app.services.gl_chart_template import MONEY_ACCOUNTS, QUICK_ENTRIES

KEPT_BY_DOCUMENTS = ("TRADE_RECEIVABLE", "TRADE_PAYABLE", "GOODS_NOT_INVOICED", "INVENTORY")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, user: User, action: str, entry_id: int | None, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="gl_quick_entries", record_id=entry_id,
                    description=description[:500]))


def _label(entry: GlQuickEntry, account: GlAccount) -> str:
    return f"{entry.direction} {entry.name_th} -> {account.code} {account.name_th}"


def list_quick_entries_service(db: Session) -> list[dict]:
    rows = db.execute(select(GlQuickEntry, GlAccount).join(GlAccount, GlAccount.id == GlQuickEntry.account_id)
                      .order_by(GlQuickEntry.direction, GlAccount.code, GlQuickEntry.id)).all()
    return [{"id": entry.id, "direction": entry.direction, "name_th": entry.name_th, "name_en": entry.name_en,
             "account_id": account.id, "account_code": account.code, "account_name_th": account.name_th,
             "account_name_en": account.name_en, "account_type": account.account_type} for entry, account in rows]


def used_in_quick_entry(db: Session, account_id: int) -> bool:
    return bool(db.execute(select(exists().where(GlQuickEntry.account_id == account_id))).scalar())


# ================================================================ writing


def _kept_by_documents(db: Session) -> set[int]:
    return set(db.execute(select(GlPostingRule.account_id).where(GlPostingRule.role.in_(KEPT_BY_DOCUMENTS))).scalars())


def _usable_account(db: Session, account_id: int) -> GlAccount:
    # FOR SHARE: the account can't be turned off or deleted until this line is saved.
    account = db.execute(select(GlAccount).where(GlAccount.id == account_id).with_for_update(read=True)
                         .execution_options(populate_existing=True)).scalar_one_or_none()
    if account is None:
        _error("Account not found", status.HTTP_422_UNPROCESSABLE_CONTENT)
    if account.is_group:
        _error(f"Account {account.code} is a group; choose an account inside it", status.HTTP_422_UNPROCESSABLE_CONTENT)
    if not account.is_active:
        _error(f"Account {account.code} is turned off")
    if account.is_money:
        _error(f"Account {account.code} holds money; use a transfer between accounts instead")
    if account.id in _kept_by_documents(db):
        _error(f"Account {account.code} is kept by documents; record the document instead")
    return account


def _check_name_free(db: Session, data: QuickEntryInput, entry_id: int | None) -> None:
    same = db.execute(select(GlQuickEntry.id).where(GlQuickEntry.direction == data.direction,
                                                    GlQuickEntry.name_th == data.name_th)).scalar_one_or_none()
    if same not in (None, entry_id):
        _error("An everyday entry with this name already exists")


def _locked(db: Session, entry_id: int) -> GlQuickEntry:
    entry = db.execute(select(GlQuickEntry).where(GlQuickEntry.id == entry_id).with_for_update()
                       .execution_options(populate_existing=True)).scalar_one_or_none()
    if entry is None:
        _error("Everyday entry not found", status.HTTP_404_NOT_FOUND)
    return entry


def create_quick_entry_service(db: Session, data: QuickEntryInput, user: User) -> list[dict]:
    with UnitOfWork(db):
        _check_name_free(db, data, None)
        account = _usable_account(db, data.account_id)
        entry = GlQuickEntry(**data.model_dump())
        db.add(entry)
        db.flush()
        _audit(db, user, "CREATE_QUICK_ENTRY", entry.id, _label(entry, account))
    return list_quick_entries_service(db)


def update_quick_entry_service(db: Session, entry_id: int, data: QuickEntryInput, user: User) -> list[dict]:
    with UnitOfWork(db):
        entry = _locked(db, entry_id)
        _check_name_free(db, data, entry.id)
        account = _usable_account(db, data.account_id)
        before = _label(entry, db.get(GlAccount, entry.account_id))
        for name, value in data.model_dump().items():
            setattr(entry, name, value)
        _audit(db, user, "UPDATE_QUICK_ENTRY", entry.id, f"{before}; now {_label(entry, account)}")
    return list_quick_entries_service(db)


def delete_quick_entry_service(db: Session, entry_id: int, user: User) -> list[dict]:
    with UnitOfWork(db):
        entry = _locked(db, entry_id)
        _audit(db, user, "DELETE_QUICK_ENTRY", entry.id, _label(entry, db.get(GlAccount, entry.account_id)))
        db.delete(entry)
    return list_quick_entries_service(db)


def add_suggested(db: Session, user: User) -> int:
    """Add the template's lines whose account is in the chart, skipping names already there; returns how many."""
    codes = {code for _, code, _, _ in QUICK_ENTRIES} | set(MONEY_ACCOUNTS)
    by_code = {account.code: account for account in db.execute(select(GlAccount).where(
        GlAccount.code.in_(codes), GlAccount.is_active, GlAccount.is_group.is_(False))
        .order_by(GlAccount.id).with_for_update().execution_options(populate_existing=True)).scalars()}
    if not db.execute(select(exists().where(GlAccount.is_money))).scalar():
        for code in MONEY_ACCOUNTS:
            account = by_code.get(code)
            if account and account.account_type == "ASSET" and not used_in_quick_entry(db, account.id):
                account.is_money = True
    kept = _kept_by_documents(db)
    names = set(db.execute(select(GlQuickEntry.direction, GlQuickEntry.name_th)).tuples())
    added = [GlQuickEntry(direction=direction, name_th=name_th, name_en=name_en, account_id=by_code[code].id)
             for direction, code, name_th, name_en in QUICK_ENTRIES
             if code in by_code and (direction, name_th) not in names
             and not by_code[code].is_money and by_code[code].id not in kept]
    db.add_all(added)
    if added:
        _audit(db, user, "CREATE_QUICK_ENTRY", None, f"Suggested everyday entries: {len(added)}")
    return len(added)


def add_suggested_service(db: Session, user: User) -> list[dict]:
    with UnitOfWork(db):
        add_suggested(db, user)
    return list_quick_entries_service(db)
