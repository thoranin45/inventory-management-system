"""GL0: the only way a journal entry is written.

``post_entry`` and ``reverse_entry`` run inside the CALLER's transaction and
never commit: a document and its journal entry are saved together or not at
all. GL1 (posting from documents) and GL2 (manual entries, opening balances)
both call them.

- Every line is a debit or a credit of at least 0.01, exact to 2 decimals;
  debits equal credits. Database triggers check the balance again at commit.
- Lines go to accounts that are on and are not groups (a reversal may use an
  account that has been turned off since).
- The entry date must fall in an OPEN accounting period.
- ``source_type`` + ``source_id`` name the business event. The same event
  can't be posted twice (unique index); a document that posts more than one
  entry uses one source type for each (INVOICE, INVOICE_COST).
- A posted entry never changes. ``reverse_entry`` posts a second entry with
  the sides swapped, once per entry; a reversal itself can't be reversed.

Locks: accounts (FOR SHARE, id order), then the period (FOR SHARE), then the
JV number counter. The counter stays locked until the caller commits, so post
last, after the document's own locks.
"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from fastapi import status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, aliased, selectinload

from app.core.document_numbers import allocate_number
from app.core.exceptions import AppException
from app.core.money import money
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.models import (
    AccountingPeriod,
    Customer,
    DocumentAttachment,
    GlAccount,
    GlPosting,
    JournalEntry,
    JournalLine,
    Supplier,
    User,
)
from app.repositories.attachment_repository import attachment_counts

JOURNAL_DOC = "JV"
OPENING = "OPENING_BALANCE"
ZERO = Decimal("0.00")
MAX_LINES = 1000  # opening balances can hold a line per customer and supplier
MAX_TOTAL = Decimal("999999999999.99")


@dataclass(frozen=True)
class Posting:
    """One line to post: give ``debit`` or ``credit``, not both."""

    account_id: int
    debit: Decimal = ZERO
    credit: Decimal = ZERO
    description: str | None = None
    customer_id: int | None = None
    supplier_id: int | None = None


class PostingRefused(AppException):
    """The entry is fine but the ledger isn't ready for it; ``reason`` says what to fix."""

    def __init__(self, reason: str, message: str, detail: str):
        super().__init__(message=message, status_code=status.HTTP_409_CONFLICT)
        self.reason = reason
        self.detail = detail


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def _checked_total(lines: list[Posting]) -> Decimal:
    if not 2 <= len(lines) <= MAX_LINES:
        _invalid(f"A journal entry has between 2 and {MAX_LINES} lines")
    debits = credits = ZERO
    for number, line in enumerate(lines, start=1):
        try:
            debit, credit = money(line.debit), money(line.credit)
        except (TypeError, ValueError) as error:
            _invalid(f"Line {number}: {error}")
        if (debit > 0) == (credit > 0):
            _invalid(f"Line {number}: enter a debit or a credit, not both")
        debits += debit
        credits += credit
    if debits != credits:
        _invalid(f"The entry does not balance: debit {debits}, credit {credits}")
    if debits > MAX_TOTAL:
        _invalid("The entry total is too large")
    return debits


def _lock_accounts(db: Session, account_ids: set[int], allow_inactive: bool) -> None:
    accounts = {a.id: a for a in db.execute(
        select(GlAccount).where(GlAccount.id.in_(account_ids)).order_by(GlAccount.id)
        .with_for_update(read=True).execution_options(populate_existing=True)).scalars()}
    for account_id in sorted(account_ids):
        account = accounts.get(account_id)
        if account is None:
            _invalid(f"Account {account_id} not found")
        if account.is_group:
            _invalid(f"Account {account.code} is a group; choose an account inside it")
        if not account.is_active and not allow_inactive:
            raise PostingRefused("ACCOUNT_OFF", f"Account {account.code} is turned off", account.code)


def _open_period(db: Session, entry_date: date) -> AccountingPeriod:
    period = db.execute(
        select(AccountingPeriod).where(AccountingPeriod.start_date <= entry_date,
                                       AccountingPeriod.end_date >= entry_date)
        .with_for_update(read=True).execution_options(populate_existing=True)).scalar_one_or_none()
    if period is None:
        raise PostingRefused("NO_FISCAL_YEAR", f"No fiscal year covers {entry_date}; add it first",
                             entry_date.isoformat())
    if period.status != "OPEN":
        raise PostingRefused("PERIOD_CLOSED",
                             f"The accounting period {period.start_date} to {period.end_date} is closed",
                             entry_date.isoformat())
    return period


def _write(db: Session, *, entry_date: date, lines: list[Posting], description: str, source_type: str,
           source_id: int | None, user: User, reverses_entry_id: int | None = None) -> JournalEntry:
    description = (description or "").strip()
    if not description:
        _invalid("A journal entry needs a description")
    total = _checked_total(lines)
    # A document must stay voidable after one of its accounts is turned off.
    _lock_accounts(db, {line.account_id for line in lines}, allow_inactive=reverses_entry_id is not None)
    period = _open_period(db, entry_date)
    # Lines can only be added while the entry is a DRAFT (database trigger), so
    # it is saved with its lines first and becomes POSTED in the second step.
    entry = JournalEntry(status="DRAFT", entry_date=entry_date, period_id=period.id, source_type=source_type,
                         source_id=source_id, description=description[:500], total=total,
                         reverses_entry_id=reverses_entry_id, created_by_user_id=user.id)
    entry.lines = [JournalLine(line_no=number, account_id=line.account_id, debit=money(line.debit),
                               credit=money(line.credit), description=(line.description or "").strip()[:300] or None,
                               customer_id=line.customer_id, supplier_id=line.supplier_id)
                   for number, line in enumerate(lines, start=1)]
    db.add(entry)
    db.flush()
    entry.entry_number = allocate_number(db, JOURNAL_DOC, entry_date)
    entry.status = "POSTED"
    entry.posted_at = func.now()
    db.flush()
    return entry


def post_entry(db: Session, *, entry_date: date, lines: list[Posting], description: str, source_type: str,
               source_id: int | None, user: User) -> JournalEntry:
    """Post one balanced entry in the caller's transaction."""
    if source_id is not None and db.execute(
        select(JournalEntry.id).where(JournalEntry.source_type == source_type, JournalEntry.source_id == source_id,
                                      JournalEntry.reverses_entry_id.is_(None))).first() is not None:
        _error(f"{source_type} {source_id} is already posted")
    return _write(db, entry_date=entry_date, lines=lines, description=description, source_type=source_type,
                  source_id=source_id, user=user)


def reverse_entry(db: Session, entry_id: int, *, entry_date: date, reason: str, user: User) -> JournalEntry:
    """Cancel a posted entry with a second one, dated ``entry_date`` (its period must be open)."""
    original = db.execute(select(JournalEntry).where(JournalEntry.id == entry_id).with_for_update()
                          ).scalar_one_or_none()
    if original is None or original.status != "POSTED":
        _error("Journal entry not found", status.HTTP_404_NOT_FOUND)
    if original.reverses_entry_id is not None:
        _error(f"{original.entry_number} is itself a reversal")
    if db.execute(select(JournalEntry.id).where(JournalEntry.reverses_entry_id == original.id)).first() is not None:
        _error(f"{original.entry_number} is already reversed")
    if entry_date < original.entry_date:
        _invalid("A reversal can't be dated before the entry it reverses")
    lines = [Posting(account_id=line.account_id, debit=line.credit, credit=line.debit, description=line.description,
                     customer_id=line.customer_id, supplier_id=line.supplier_id) for line in original.lines]
    return _write(db, entry_date=entry_date, lines=lines,
                  description=f"Reversal of {original.entry_number}: {(reason or '').strip() or 'no reason given'}",
                  source_type=original.source_type, source_id=original.source_id, user=user,
                  reverses_entry_id=original.id)


def _reversed():
    reversal = aliased(JournalEntry)
    return select(reversal.id).where(reversal.reverses_entry_id == JournalEntry.id).correlate(JournalEntry).exists()


def in_effect():
    """SQL: a posted entry that is neither a reversal nor reversed."""
    return and_(JournalEntry.status == "POSTED", JournalEntry.reverses_entry_id.is_(None), ~_reversed())


def current_opening(db: Session) -> JournalEntry | None:
    """The opening balances in use; there is at most one (``gl_manual_service`` keeps it so)."""
    return db.execute(select(JournalEntry).where(JournalEntry.source_type == OPENING, in_effect())
                      ).scalar_one_or_none()


# ================================================================ reading


def _entry_view(entry: JournalEntry, reversed_by: str | None, reverses: str | None,
                document_number: str | None) -> dict:
    return {
        "id": entry.id,
        "entry_number": entry.entry_number,
        "entry_date": entry.entry_date,
        "source_type": entry.source_type,
        "source_id": entry.source_id,
        "document_number": document_number,
        "description": entry.description,
        "total": entry.total,
        "reverses_entry_number": reverses,
        "reversed_by_entry_number": reversed_by,
        "posted_at": entry.posted_at,
    }


def _posted_entries(db: Session):
    reversal, original = aliased(JournalEntry), aliased(JournalEntry)
    return (db.query(JournalEntry, reversal.entry_number, original.entry_number, GlPosting.document_number)
            .outerjoin(reversal, reversal.reverses_entry_id == JournalEntry.id)
            .outerjoin(original, original.id == JournalEntry.reverses_entry_id)
            .outerjoin(GlPosting, and_(GlPosting.source_type == JournalEntry.source_type,
                                       GlPosting.source_id == JournalEntry.source_id))
            .filter(JournalEntry.status == "POSTED"))


def list_entries_service(db: Session, params: ListParams, date_from: date | None, date_to: date | None,
                         account_id: int | None, source_type: str | None = None) -> dict:
    query = _posted_entries(db)
    if params.search:
        query = query.filter(JournalEntry.entry_number.icontains(params.search, autoescape=True)
                             | JournalEntry.description.icontains(params.search, autoescape=True))
    if source_type:  # with the entries of its voids (INVOICE and INVOICE_VOID)
        query = query.filter(or_(JournalEntry.source_type == source_type,
                                 JournalEntry.source_type == source_type + "_VOID"))
    if date_from:
        query = query.filter(JournalEntry.entry_date >= date_from)
    if date_to:
        query = query.filter(JournalEntry.entry_date <= date_to)
    if account_id:
        query = query.filter(JournalEntry.id.in_(
            select(JournalLine.journal_entry_id).where(JournalLine.account_id == account_id)))
    ordering = resolve_ordering(params, {"entry_date": JournalEntry.entry_date, "total": JournalEntry.total,
                                         "entry_number": JournalEntry.entry_number}, "entry_date", JournalEntry.id)
    rows, total = paginate(query, params, ordering)
    files = attachment_counts(db, DocumentAttachment.journal_entry_id, [row[0].id for row in rows])
    return paginated_body([{**_entry_view(*row), "attachment_count": files.get(row[0].id, 0)} for row in rows],
                          total, params, "Journal entries retrieved")


def get_entry_service(db: Session, entry_id: int) -> dict:
    row = _posted_entries(db).filter(JournalEntry.id == entry_id).options(selectinload(JournalEntry.lines)).first()
    if row is None:
        _error("Journal entry not found", status.HTTP_404_NOT_FOUND)
    entry = row[0]
    accounts = {a.id: a for a in db.execute(
        select(GlAccount).where(GlAccount.id.in_({line.account_id for line in entry.lines}))).scalars()}
    customers = dict(db.execute(select(Customer.id, Customer.customer_name).where(
        Customer.id.in_({line.customer_id for line in entry.lines if line.customer_id}))).all())
    suppliers = dict(db.execute(select(Supplier.id, Supplier.supplier_name).where(
        Supplier.id.in_({line.supplier_id for line in entry.lines if line.supplier_id}))).all())
    return phase8_json({
        **_entry_view(*row),
        "lines": [{
            "line_no": line.line_no,
            "account_id": line.account_id,
            "account_code": accounts[line.account_id].code,
            "account_name_th": accounts[line.account_id].name_th,
            "account_name_en": accounts[line.account_id].name_en,
            "debit": line.debit,
            "credit": line.credit,
            "description": line.description,
            "customer_id": line.customer_id,
            "customer_name": customers.get(line.customer_id),
            "supplier_id": line.supplier_id,
            "supplier_name": suppliers.get(line.supplier_id),
        } for line in entry.lines],
    })
