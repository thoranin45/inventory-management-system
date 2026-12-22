"""GL0: the chart of accounts (Admin only).

Rules, checked under one advisory lock so two admins can't undo each other's
checks (the chart changes rarely):

- A parent is a group of the same type; an account can't sit under itself.
- Money is posted to accounts that are not groups. An account with journal
  lines keeps its type, can't become a group and can't be deleted; turn it off
  instead. Its code and names can still change (the journal points at the
  account, not at its code), and the change is written to the audit log.
- A group can be turned off only when nothing inside it is on.
- Only an asset account that is not a group can hold money (cash or a bank).
- An account an everyday entry names stays on and stays a posting account that
  holds no money, and can't be deleted: change that entry first.
- An account a posting rule uses stays on, stays a posting account of a type
  the rule accepts, and can't be deleted: choose another one there first.
- An account a supplier bill names can't become a group or be deleted. It can
  be turned off: a draft must then choose another one before it is issued.
"""
from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, GlAccount, JournalLine, SupplierBillItem, User
from app.schemas.gl_schema import GlAccountInput, GlAccountUpdate
from app.services.gl_chart_template import MONEY_ACCOUNTS, THAI_SME, parent_code
from app.services.gl_quick_entry_service import add_suggested, used_in_quick_entry
from app.services.gl_rules import ROLE_BY_KEY, rule_roles_of

CHART_LOCK_KEY = 0x474C_0001  # "GL" 1
IN_A_RULE = "A posting rule uses this account; choose another account there first"
IN_A_QUICK_ENTRY = "An everyday entry uses this account; change or delete that entry first"
ON_A_BILL = "A supplier bill uses this account; turn it off instead"


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def _audit(db: Session, user: User, action: str, record_id: int, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="gl_accounts", record_id=record_id,
                    description=description))


def _lock_chart(db: Session) -> None:
    db.execute(select(func.pg_advisory_xact_lock(CHART_LOCK_KEY)))


def _label(account: GlAccount) -> str:
    return f"{account.code} {account.name_th}"


# ================================================================ reading


def _view(account: GlAccount, level: int, has_entries: bool) -> dict:
    return {
        "id": account.id,
        "code": account.code,
        "name_th": account.name_th,
        "name_en": account.name_en,
        "account_type": account.account_type,
        "parent_id": account.parent_id,
        "level": level,
        "is_group": account.is_group,
        "is_active": account.is_active,
        "is_money": account.is_money,
        "description": account.description,
        "has_entries": has_entries,
    }


def list_accounts_service(db: Session) -> list[dict]:
    """The whole chart in tree order: each group followed by what is inside it, by code."""
    has_entries = exists().where(JournalLine.account_id == GlAccount.id)
    rows = db.execute(select(GlAccount, has_entries).order_by(GlAccount.code)).all()
    children: dict[int | None, list] = {}
    for account, used in rows:
        children.setdefault(account.parent_id, []).append((account, used))
    result: list[dict] = []
    stack = [(account, used, 0) for account, used in reversed(children.get(None, []))]
    while stack:
        account, used, level = stack.pop()
        result.append(_view(account, level, used))
        stack.extend((child, child_used, level + 1) for child, child_used in reversed(children.get(account.id, [])))
    return result


def _has_entries(db: Session, account_id: int) -> bool:
    return bool(db.execute(select(exists().where(JournalLine.account_id == account_id))).scalar())


def _on_a_bill(db: Session, account_id: int) -> bool:
    return bool(db.execute(select(exists().where(SupplierBillItem.expense_account_id == account_id))).scalar())


def _account_view(db: Session, account: GlAccount) -> dict:
    level, parent_id = 0, account.parent_id
    while parent_id is not None:
        level += 1
        parent_id = db.get(GlAccount, parent_id).parent_id
    return _view(account, level, _has_entries(db, account.id))


# ================================================================ writing


def _check_code_free(db: Session, code: str, account_id: int | None) -> None:
    taken = select(GlAccount.id).where(GlAccount.code == code)
    if account_id is not None:
        taken = taken.where(GlAccount.id != account_id)
    if db.execute(taken).first() is not None:
        _error("Account code already exists")


def _check_parent(db: Session, data: GlAccountInput, account_id: int | None, active: bool) -> None:
    if data.parent_id is None:
        return
    parent = db.get(GlAccount, data.parent_id)
    if parent is None:
        _invalid("Parent account not found")
    if not parent.is_group:
        _invalid("The parent account must be a group")
    if parent.account_type != data.account_type:
        _invalid("An account must have the same type as its group")
    if active and not parent.is_active:
        _error("The group is turned off; turn it on first")
    above = parent
    while above is not None:
        if above.id == account_id:
            _invalid("An account can't be placed inside itself")
        above = db.get(GlAccount, above.parent_id) if above.parent_id is not None else None


def create_account_service(db: Session, data: GlAccountInput, user: User) -> dict:
    with UnitOfWork(db):
        _lock_chart(db)
        _check_code_free(db, data.code, None)
        _check_parent(db, data, None, active=True)
        account = GlAccount(**data.model_dump(), is_active=True)
        db.add(account)
        db.flush()
        _audit(db, user, "CREATE_LEDGER_ACCOUNT", account.id, f"{_label(account)} ({account.account_type})")
    return _account_view(db, account)


def _lock_account(db: Session, account_id: int) -> GlAccount:
    # FOR UPDATE waits for a posting that is using the account (it holds FOR SHARE),
    # so the "has journal lines" checks below see that posting's lines.
    account = db.execute(
        select(GlAccount).where(GlAccount.id == account_id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if account is None:
        _error("Account not found", status.HTTP_404_NOT_FOUND)
    return account


def update_account_service(db: Session, account_id: int, data: GlAccountUpdate, user: User) -> dict:
    with UnitOfWork(db):
        _lock_chart(db)
        account = _lock_account(db, account_id)
        _check_code_free(db, data.code, account.id)
        _check_parent(db, data, account.id, data.is_active)
        children = db.execute(select(GlAccount.is_active).where(GlAccount.parent_id == account.id)).scalars().all()
        used = _has_entries(db, account.id)
        if data.account_type != account.account_type and (used or children):
            _error("The type can't change once the account has journal entries or accounts inside it")
        if data.is_group and not account.is_group and used:
            _error("An account with journal entries can't become a group")
        if data.is_group and not account.is_group and _on_a_bill(db, account.id):
            _error(ON_A_BILL)
        if not data.is_group and children:
            _error("Move or delete the accounts inside this group first")
        if not data.is_active and any(children):
            _error("Turn off the accounts inside this group first")
        roles = rule_roles_of(db, account.id)
        if roles and (data.is_group or not data.is_active
                      or any(data.account_type not in ROLE_BY_KEY[role].types for role in roles)):
            _error(IN_A_RULE)
        if (data.is_group or not data.is_active or data.is_money) and used_in_quick_entry(db, account.id):
            _error(IN_A_QUICK_ENTRY)
        before = _label(account)
        changed = [name for name, value in data.model_dump().items() if getattr(account, name) != value]
        if changed:
            for name in changed:
                setattr(account, name, getattr(data, name))
            account.updated_at = func.now()
            _audit(db, user, "UPDATE_LEDGER_ACCOUNT", account.id,
                   f"{before} -> {_label(account)}. Changed {', '.join(changed)}")
    return _account_view(db, account)


def delete_account_service(db: Session, account_id: int, user: User) -> dict:
    with UnitOfWork(db):
        _lock_chart(db)
        account = _lock_account(db, account_id)
        if _has_entries(db, account.id):
            _error("An account with journal entries can't be deleted; turn it off instead")
        if db.execute(select(exists().where(GlAccount.parent_id == account.id))).scalar():
            _error("Move or delete the accounts inside this group first")
        if rule_roles_of(db, account.id):
            _error(IN_A_RULE)
        if used_in_quick_entry(db, account.id):
            _error(IN_A_QUICK_ENTRY)
        if _on_a_bill(db, account.id):
            _error(ON_A_BILL)
        _audit(db, user, "DELETE_LEDGER_ACCOUNT", account.id, _label(account))
        db.delete(account)
    return {"id": account_id, "deleted": True}


def install_template_service(db: Session, user: User) -> list[dict]:
    """Fill an empty chart from the template, with its everyday entries; a chart that has accounts is never touched."""
    with UnitOfWork(db):
        _lock_chart(db)
        if db.execute(select(exists().where(GlAccount.id.is_not(None)))).scalar():
            _error("The chart of accounts already has accounts")
        codes = {code for _, accounts in THAI_SME for code, _, _ in accounts}
        by_code: dict[str, GlAccount] = {}
        for account_type, accounts in THAI_SME:
            for code, name_th, name_en in accounts:  # a group comes before what is inside it
                parent = parent_code(code, codes)
                account = GlAccount(code=code, name_th=name_th, name_en=name_en, account_type=account_type,
                                    parent_id=by_code[parent].id if parent else None,
                                    is_group=code.endswith("00"), is_active=True, is_money=code in MONEY_ACCOUNTS)
                db.add(account)
                if account.is_group:
                    db.flush()  # its id is needed by the accounts inside it
                by_code[code] = account
        db.flush()
        _audit(db, user, "CREATE_CHART_OF_ACCOUNTS", by_code["1000"].id, f"Template thai_sme: {len(by_code)} accounts")
        add_suggested(db, user)
    return list_accounts_service(db)
