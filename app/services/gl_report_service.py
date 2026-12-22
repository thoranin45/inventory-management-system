"""GL3: trial balance, account ledger, profit and loss, and balance sheet, all read from posted entries.

Three rules hold in every report:

- Opening balances are brought forward, never a movement, also in the month the
  ledger starts. When it starts in the middle of a year they hold that year's
  income and expenses so far, so those count in "year to date" only.
- A year needs no closing entry. Income and expense accounts start each fiscal
  year at zero; the profit of earlier years is worked out and shown as its own
  line of equity.
- A reversal counts on its own date, so a closed month keeps its figures.

The reports know nothing about documents the ledger has not caught up with;
``basis`` says how many there are.
"""
from datetime import date, timedelta
from decimal import Decimal

from fastapi import status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.models import (
    Customer,
    FiscalYear,
    GlAccount,
    GlPosting,
    GlPostingSettings,
    JournalEntry,
    JournalLine,
    Supplier,
)
from app.services import gl_rules
from app.services.accounting_pack_service import checked_range
from app.services.gl_account_service import list_accounts_service
from app.services.gl_document_posting import not_recorded, waiting_until
from app.services.gl_posting_service import OPENING, current_opening

ZERO = Decimal("0.00")
INCOME_AND_EXPENSE = ("REVENUE", "EXPENSE")
_net = JournalLine.debit - JournalLine.credit
_posted = JournalEntry.status == "POSTED"
_opening = JournalEntry.source_type == OPENING


def _invalid(message: str):
    raise AppException(message=message, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


# ================================================================ dates


def report_range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    """Both dates or neither (then: this month so far)."""
    today = batch_eligibility.business_today()
    return checked_range(date_from, date_to, (today.replace(day=1), today))


def year_start(db: Session, day: date) -> date:
    """The day income and expenses started from zero: the first day of the fiscal year ``day`` is in."""
    row = db.execute(select(FiscalYear.start_date, FiscalYear.end_date).where(FiscalYear.start_date <= day)
                     .order_by(FiscalYear.start_date.desc()).limit(1)).first()
    if row is None:
        return date.min  # before the first year; nothing can be posted there
    return row.start_date if day <= row.end_date else row.end_date + timedelta(days=1)


def _period(db: Session, date_from: date | None, date_to: date | None) -> tuple[date, date, date]:
    """(from, to, first day of their fiscal year)."""
    date_from, date_to = report_range(date_from, date_to)
    start = year_start(db, date_to)
    if date_from < start and year_start(db, date_from) != date.min:
        _invalid("Choose a period inside one fiscal year")
    return date_from, date_to, start


def _basis(db: Session, until: date) -> dict:
    """What the figures rest on, for the notes under a report."""
    settings = db.get(GlPostingSettings, gl_rules.SETTINGS_ID)
    return {
        "posting_enabled": bool(settings and settings.enabled),
        "opening_balances": current_opening(db) is not None,
        "missing_documents": waiting_until(db, until) + not_recorded(db, until),
    }


# ================================================================ adding up


def _sum(amount, *conditions):
    return func.coalesce(func.sum(amount).filter(*conditions), 0)


def _balances(db: Session, date_from: date, date_to: date, start: date) -> tuple[dict[int, dict], Decimal]:
    """Per account id: what was brought forward (debit - credit) and what moved; and the profit of earlier years."""
    before = or_(JournalEntry.entry_date < date_from, _opening)
    moved = and_(JournalEntry.entry_date >= date_from, ~_opening)
    rows = db.execute(select(
        JournalLine.account_id, GlAccount.account_type,
        _sum(_net, before, JournalEntry.entry_date >= start),
        _sum(_net, before, JournalEntry.entry_date < start),
        _sum(JournalLine.debit, moved), _sum(JournalLine.credit, moved),
    ).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(GlAccount, GlAccount.id == JournalLine.account_id)
        .where(_posted, JournalEntry.entry_date <= date_to)
        .group_by(JournalLine.account_id, GlAccount.account_type)).all()
    balances, earlier_profit = {}, ZERO
    for account_id, account_type, this_year, earlier, debit, credit in rows:
        if account_type in INCOME_AND_EXPENSE:
            earlier_profit -= earlier
        else:
            this_year += earlier
        # + ZERO: an empty sum comes back without decimals
        balances[account_id] = {"brought": this_year + ZERO, "debit": debit + ZERO, "credit": credit + ZERO,
                                "closing": this_year + debit - credit + ZERO}
    return balances, earlier_profit


def _account(account: dict) -> dict:
    return {key: account[key] for key in ("id", "code", "name_th", "name_en", "account_type", "level", "is_group")}


def _section(chart: list[dict], account_type: str, amounts: dict[int, dict[str, Decimal]],
             keys: tuple[str, ...]) -> tuple[list[dict], dict[str, Decimal]]:
    """One side of a statement and its total.

    Accounts in chart order, groups with the sum of what is inside. All-zero
    rows are left out, and so is one group that holds everything: it would only
    repeat the total.
    """
    rows = [{**_account(a), "parent_id": a["parent_id"], **{key: amounts.get(a["id"], {}).get(key, ZERO) for key in keys}}
            for a in chart if a["account_type"] == account_type]
    by_id = {row["id"]: row for row in rows}
    for row in reversed(rows):  # children come after their group, so they are added up first
        parent = by_id.get(row["parent_id"])
        if parent:
            for key in keys:
                parent[key] += row[key]
    used = {row["id"] for row in rows if any(row[key] for key in keys)}
    # A group whose accounts cancel out still heads them.
    for row in reversed(rows):
        if row["id"] in used and row["parent_id"] in by_id:
            used.add(row["parent_id"])
    top = [row for row in rows if row["level"] == 0]
    total = {key: sum((row[key] for row in top), ZERO) for key in keys}
    single = len(top) == 1 and top[0]["is_group"]
    return [{**{key: value for key, value in row.items() if key != "parent_id"}, "level": row["level"] - single}
            for row in rows if row["id"] in used and not (single and row is top[0])], total


def _sides(prefix: str, amount: Decimal) -> dict:
    return {f"{prefix}_debit": max(amount, ZERO), f"{prefix}_credit": max(-amount, ZERO)}


# ================================================================ trial balance


def trial_balance(db: Session, date_from: date | None = None, date_to: date | None = None) -> dict:
    date_from, date_to, start = _period(db, date_from, date_to)
    balances, earlier_profit = _balances(db, date_from, date_to, start)
    rows = []
    for account in list_accounts_service(db):
        balance = balances.get(account["id"])
        if balance and any(balance.values()):
            rows.append({**_account(account), **_sides("brought", balance["brought"]), "debit": balance["debit"],
                         "credit": balance["credit"], **_sides("closing", balance["closing"])})
    earlier = {**_sides("brought", -earlier_profit), "debit": ZERO, "credit": ZERO,
               **_sides("closing", -earlier_profit)} if earlier_profit else None
    columns = ("brought_debit", "brought_credit", "debit", "credit", "closing_debit", "closing_credit")
    return {
        "date_from": date_from,
        "date_to": date_to,
        "rows": rows,
        "earlier_profit": earlier,
        "totals": {key: sum((row[key] for row in [*rows, *([earlier] if earlier else [])]), ZERO) for key in columns},
        "basis": _basis(db, date_to),
    }


# ================================================================ profit and loss


def _heading_of(chart: dict[int, dict], account_id: int | None) -> dict | None:
    """The group an account sits in, unless that is a whole side of the chart (all revenue, all expenses)."""
    account = chart.get(account_id)
    group = chart.get(account["parent_id"]) if account else None
    return group if group and group["parent_id"] is not None else None


def profit_and_loss(db: Session, date_from: date | None = None, date_to: date | None = None) -> dict:
    """The chosen period beside the year so far."""
    date_from, date_to, start = _period(db, date_from, date_to)
    balances, _ = _balances(db, date_from, date_to, start)
    chart = list_accounts_service(db)
    by_id = {account["id"]: account for account in chart}
    amounts = {}
    for account_id, balance in balances.items():
        sign = -1 if by_id[account_id]["account_type"] == "REVENUE" else 1
        amounts[account_id] = {"period": sign * (balance["debit"] - balance["credit"]), "year": sign * balance["closing"]}
    keys = ("period", "year")
    revenue, revenue_total = _section(chart, "REVENUE", amounts, keys)
    expense, expense_total = _section(chart, "EXPENSE", amounts, keys)

    # Gross profit: the group with the sales account less the group with the cost of sales account.
    accounts = gl_rules.accounts_by_role(db)
    sales, cost = _heading_of(by_id, accounts.get("SALES")), _heading_of(by_id, accounts.get("COST_OF_SALES"))
    gross = None
    if sales and cost:
        shown = {row["id"]: row for row in [*revenue, *expense]}
        gross = {"sales_code": sales["code"], "cost_code": cost["code"], **{
            key: shown.get(sales["id"], {}).get(key, ZERO) - shown.get(cost["id"], {}).get(key, ZERO) for key in keys}}
    return {
        "date_from": date_from,
        "date_to": date_to,
        "year_start": date_from if start == date.min else start,
        "revenue": {"rows": revenue, "total": revenue_total},
        "expense": {"rows": expense, "total": expense_total},
        "gross_profit": gross,
        "net_profit": {key: revenue_total[key] - expense_total[key] for key in keys},
        "basis": _basis(db, date_to),
    }


# ================================================================ balance sheet


def balance_sheet(db: Session, as_of: date | None = None) -> dict:
    as_of = as_of or batch_eligibility.business_today()
    start = year_start(db, as_of)
    balances, earlier_profit = _balances(db, as_of, as_of, start)
    chart = list_accounts_service(db)
    types = {account["id"]: account["account_type"] for account in chart}
    amounts = {account_id: {"amount": balance["closing"] if types[account_id] == "ASSET" else -balance["closing"]}
               for account_id, balance in balances.items()}
    sections = {}
    for account_type in ("ASSET", "LIABILITY", "EQUITY"):
        rows, total = _section(chart, account_type, amounts, ("amount",))
        sections[account_type.lower()] = {"rows": rows, "total": total["amount"]}
    current_profit = -sum((balance["closing"] for account_id, balance in balances.items()
                           if types[account_id] in INCOME_AND_EXPENSE), ZERO)
    sections["equity"]["total"] += earlier_profit + current_profit
    return {
        "as_of": as_of,
        "year_start": as_of if start == date.min else start,
        **sections,
        "earlier_profit": earlier_profit,
        "current_profit": current_profit,
        "liabilities_and_equity": sections["liability"]["total"] + sections["equity"]["total"],
        "basis": _basis(db, as_of),
    }


# ================================================================ account ledger


def _line_query():
    """Lines of posted entries with the names a reader needs."""
    reverses = aliased(JournalEntry)
    return (select(
        JournalLine.account_id, JournalEntry.id.label("entry_id"), JournalEntry.entry_number, JournalEntry.entry_date,
        JournalEntry.source_type, JournalEntry.source_id, JournalEntry.description,
        reverses.entry_number.label("reverses_entry_number"), GlPosting.document_number,
        JournalLine.line_no, JournalLine.description.label("note"),
        func.coalesce(Customer.customer_name, Supplier.supplier_name).label("party"),
        JournalLine.debit, JournalLine.credit)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .outerjoin(reverses, reverses.id == JournalEntry.reverses_entry_id)
        .outerjoin(GlPosting, and_(GlPosting.source_type == JournalEntry.source_type,
                                   GlPosting.source_id == JournalEntry.source_id))
        .outerjoin(Customer, Customer.id == JournalLine.customer_id)
        .outerjoin(Supplier, Supplier.id == JournalLine.supplier_id)
        .where(_posted))


_ORDER = (JournalEntry.entry_date, JournalEntry.id, JournalLine.line_no)


def account_ledger(db: Session, account_id: int, date_from: date | None = None, date_to: date | None = None,
                   page: int = 1, page_size: int = 50) -> dict:
    """One account's lines in date order with the balance after each (debit - credit)."""
    date_from, date_to, start = _period(db, date_from, date_to)
    account = db.get(GlAccount, account_id)
    if account is None:
        raise AppException(message="Account not found", status_code=status.HTTP_404_NOT_FOUND)
    if account.is_group:
        _invalid("Choose an account, not a group")
    balances, _ = _balances(db, date_from, date_to, start)
    balance = balances.get(account_id, {"brought": ZERO, "debit": ZERO, "credit": ZERO, "closing": ZERO})
    lines = _line_query().where(JournalLine.account_id == account_id, ~_opening,
                                JournalEntry.entry_date.between(date_from, date_to))
    total = db.execute(select(func.count()).select_from(lines.subquery())).scalar_one()
    # The window runs over every line of the period, then the page is cut out of it.
    running = func.sum(_net).over(order_by=_ORDER, rows=(None, 0)).label("running")
    rows = db.execute(lines.add_columns(running).order_by(*_ORDER)
                      .limit(page_size).offset((page - 1) * page_size)).mappings().all()
    return {
        "account": {"id": account.id, "code": account.code, "name_th": account.name_th, "name_en": account.name_en,
                    "account_type": account.account_type},
        "date_from": date_from,
        "date_to": date_to,
        **balance,
        "items": [{**{key: value for key, value in row.items() if key not in ("account_id", "running")},
                   "balance": balance["brought"] + row["running"]} for row in rows],
        "pagination": {"page": page, "page_size": page_size, "total_items": total,
                       "total_pages": -(-total // page_size)},
    }


def ledger_lines(db: Session, date_from: date, date_to: date, limit: int) -> list:
    """Every account's lines of the period, by account code then date, for the workbook."""
    return db.execute(_line_query().join(GlAccount, GlAccount.id == JournalLine.account_id)
                      .where(~_opening, JournalEntry.entry_date.between(date_from, date_to))
                      .order_by(GlAccount.code, *_ORDER).limit(limit)).mappings().all()
