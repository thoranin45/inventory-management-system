"""GL1: posting rules (which account each part of an entry goes to) and the on/off setting.

A document's entry is built from *roles* (``gl_document_lines``): "trade
receivables" is debited by an invoice and credited by a receipt. The roles are
fixed here; an admin chooses the account of each. One role has one account
for every document, so an invoice and its receipt can't drift apart.

- A role accepts the account types that make sense for it.
- An account a rule uses can't be deleted, turned off or made a group
  (``gl_account_service`` checks it through ``rule_roles_of``).
- Posting can be turned on once every role has an account and a fiscal year
  covers the start date. Documents dated before the start date are not posted;
  they belong in the opening balances (GL2). The start date is fixed once a
  document has been posted or opening balances are saved.
"""
from dataclasses import dataclass
from datetime import date

from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AccountingPeriod,
    AuditLog,
    GlAccount,
    GlPosting,
    GlPostingRule,
    GlPostingSettings,
    User,
)
from app.services.gl_posting_service import current_opening

SETTINGS_ID = 1
PROFIT_AND_LOSS = ("EXPENSE", "REVENUE")


@dataclass(frozen=True)
class Role:
    key: str
    group: str                      # section on the page
    types: tuple[str, ...]          # account types it accepts
    template_code: str              # its account in the THAI_SME template


# In page order. The template codes are a general suggestion, not accounting advice.
ROLES: tuple[Role, ...] = (
    Role("TRADE_RECEIVABLE", "SALES", ("ASSET",), "1110"),
    Role("SALES", "SALES", ("REVENUE",), "4101"),
    Role("SERVICE_INCOME", "SALES", ("REVENUE",), "4102"),
    Role("DELIVERY_INCOME", "SALES", ("REVENUE",), "4104"),
    Role("SALES_REDUCTION", "SALES", ("REVENUE", "EXPENSE"), "4103"),
    Role("OUTPUT_VAT", "SALES", ("LIABILITY",), "2110"),
    Role("TRADE_PAYABLE", "PURCHASES", ("LIABILITY",), "2101"),
    Role("GOODS_NOT_INVOICED", "PURCHASES", ("LIABILITY",), "2102"),
    Role("PRICE_DIFFERENCE", "PURCHASES", PROFIT_AND_LOSS, "5104"),
    Role("BILL_EXPENSE", "PURCHASES", ("EXPENSE", "ASSET"), "5215"),
    Role("INPUT_VAT", "PURCHASES", ("ASSET",), "1130"),
    Role("INPUT_VAT_NOT_CLAIMABLE", "PURCHASES", ("EXPENSE",), "5105"),
    Role("INVENTORY", "STOCK", ("ASSET",), "1120"),
    Role("COST_OF_SALES", "STOCK", ("EXPENSE",), "5101"),
    Role("STOCK_ADJUSTMENT", "STOCK", PROFIT_AND_LOSS, "5103"),
    Role("STOCK_ISSUED", "STOCK", PROFIT_AND_LOSS, "5103"),
    Role("STOCK_WITHOUT_PO", "STOCK", (*PROFIT_AND_LOSS, "LIABILITY"), "5103"),
    Role("OPENING_STOCK", "STOCK", ("EQUITY",), "3009"),
    Role("OWNER_DRAWINGS", "PAYROLL", ("EQUITY",), "3004"),
    Role("WAGES", "PAYROLL", ("EXPENSE",), "5201"),
    Role("WAGES_SSO_COST", "PAYROLL", ("EXPENSE",), "5202"),
    Role("SSO_PAYABLE", "PAYROLL", ("LIABILITY",), "2114"),
    Role("WAGES_TAX_PAYABLE", "PAYROLL", ("LIABILITY",), "2116"),
    Role("STAFF_ADVANCE", "PAYROLL", ("ASSET",), "1112"),
    Role("WAGES_DEDUCTED", "PAYROLL", ("LIABILITY",), "2103"),
    Role("CASH", "MONEY", ("ASSET",), "1101"),
    Role("BANK_TRANSFER", "MONEY", ("ASSET",), "1103"),
    Role("CHEQUE_RECEIVED", "MONEY", ("ASSET",), "1105"),
    Role("CHEQUE_PAID", "MONEY", ("ASSET", "LIABILITY"), "1103"),
    Role("OTHER_MONEY", "MONEY", ("ASSET", "LIABILITY"), "1103"),
    Role("WHT_RECEIVABLE", "MONEY", ("ASSET",), "1132"),
    Role("WHT_PAYABLE", "MONEY", ("LIABILITY",), "2113"),
)
ROLE_BY_KEY = {role.key: role for role in ROLES}


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def _audit(db: Session, user: User, action: str, table: str, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name=table, record_id=None,
                    description=description[:500]))


# ================================================================ reading


def active_start_date(db: Session) -> date | None:
    """The first date documents are posted from, or None while posting is off."""
    return db.execute(select(GlPostingSettings.start_date).where(
        GlPostingSettings.id == SETTINGS_ID, GlPostingSettings.enabled)).scalar_one_or_none()


def accounts_by_role(db: Session) -> dict[str, int]:
    return dict(db.execute(select(GlPostingRule.role, GlPostingRule.account_id)).all())


def rule_roles_of(db: Session, account_id: int) -> list[str]:
    return list(db.execute(select(GlPostingRule.role).where(GlPostingRule.account_id == account_id)
                           .order_by(GlPostingRule.role)).scalars())


def _has_postings(db: Session) -> bool:
    return bool(db.execute(select(exists().where(GlPosting.id.is_not(None)))).scalar())


def posting_setup_service(db: Session) -> dict:
    """The setting and every role with its account, for the page."""
    settings = db.get(GlPostingSettings, SETTINGS_ID, populate_existing=True)
    accounts = accounts_by_role(db)
    return {
        "enabled": bool(settings and settings.enabled),
        "start_date": settings.start_date if settings else None,
        "start_date_lock": ("DOCUMENTS" if _has_postings(db) else "OPENING_BALANCES" if current_opening(db)
                            else None),
        "rules": [{"role": role.key, "group": role.group, "account_types": list(role.types),
                   "account_id": accounts.get(role.key)} for role in ROLES],
    }


# ================================================================ writing


def _usable_account(db: Session, role: Role, account_id: int) -> GlAccount:
    # FOR SHARE: the account can't be turned off or deleted until this rule is saved.
    account = db.execute(select(GlAccount).where(GlAccount.id == account_id).with_for_update(read=True)
                         .execution_options(populate_existing=True)).scalar_one_or_none()
    if account is None:
        _invalid("Account not found")
    if account.is_group:
        _invalid(f"Account {account.code} is a group; choose an account inside it")
    if not account.is_active:
        _error(f"Account {account.code} is turned off")
    if account.account_type not in role.types:
        _invalid(f"Account {account.code} has a type that can't be used here")
    return account


def _save_rule(db: Session, role: Role, account: GlAccount, user: User) -> None:
    rule = db.get(GlPostingRule, role.key)
    if rule is None:
        db.add(GlPostingRule(role=role.key, account_id=account.id, updated_by_user_id=user.id))
    else:
        rule.account_id = account.id
        rule.updated_at = func.now()
        rule.updated_by_user_id = user.id


def set_rule_service(db: Session, role_key: str, account_id: int, user: User) -> dict:
    """Choose the account of one role. Entries already posted keep their accounts."""
    role = ROLE_BY_KEY.get(role_key)
    if role is None:
        _error("Posting rule not found", status.HTTP_404_NOT_FOUND)
    with UnitOfWork(db):
        account = _usable_account(db, role, account_id)
        old_id = accounts_by_role(db).get(role.key)
        if old_id != account.id:
            old = db.get(GlAccount, old_id) if old_id else None
            _save_rule(db, role, account, user)
            _audit(db, user, "UPDATE_POSTING_RULE", "gl_posting_rules",
                   f"{role.key}: {f'{old.code} {old.name_th}' if old else '-'} -> {account.code} {account.name_th}")
    return posting_setup_service(db)


def fill_default_rules_service(db: Session, user: User) -> dict:
    """Give each role that has no account yet the template's account, where the chart has it."""
    with UnitOfWork(db):
        filled = accounts_by_role(db)
        by_code = {a.code: a for a in db.execute(select(GlAccount).where(
            GlAccount.code.in_({role.template_code for role in ROLES}), GlAccount.is_active,
            GlAccount.is_group.is_(False)).order_by(GlAccount.id).with_for_update(read=True)).scalars()}
        added = []
        for role in ROLES:
            account = by_code.get(role.template_code)
            if role.key in filled or account is None or account.account_type not in role.types:
                continue
            _save_rule(db, role, account, user)
            added.append(f"{role.key} {account.code}")
        if added:
            _audit(db, user, "UPDATE_POSTING_RULE", "gl_posting_rules", f"Defaults: {', '.join(added)}")
    return posting_setup_service(db)


def update_settings_service(db: Session, enabled: bool, start_date: date | None, user: User) -> dict:
    with UnitOfWork(db):
        settings = db.execute(select(GlPostingSettings).where(GlPostingSettings.id == SETTINGS_ID)
                              .with_for_update()).scalar_one_or_none()
        if settings is None:
            settings = GlPostingSettings(id=SETTINGS_ID, enabled=False, updated_by_user_id=user.id)
            db.add(settings)
        if start_date != settings.start_date:
            if _has_postings(db):
                _error("The start date can't change once documents have been posted")
            if current_opening(db) is not None:
                _error("Remove the opening balances before changing the start date")
        if enabled:
            if start_date is None:
                _invalid("Choose the date posting starts from")
            missing = [role.key for role in ROLES if role.key not in accounts_by_role(db)]
            if missing:
                _error(f"Choose an account for every posting rule first ({len(missing)} left)")
            if not db.execute(select(exists().where(AccountingPeriod.start_date <= start_date,
                                                    AccountingPeriod.end_date >= start_date))).scalar():
                _error(f"No fiscal year covers {start_date}; add it first")
        if (settings.enabled, settings.start_date) != (enabled, start_date):
            settings.enabled = enabled
            settings.start_date = start_date
            settings.updated_at = func.now()
            settings.updated_by_user_id = user.id
            _audit(db, user, "UPDATE_POSTING_SETTINGS", "gl_posting_settings",
                   f"Posting {'on' if enabled else 'off'}, from {start_date or '-'}")
    return posting_setup_service(db)
