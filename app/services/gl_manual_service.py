"""GL2: entries made by hand: the general journal and the opening balances (Admin only).

Both are posted at once through ``post_entry``; there is no saved draft. A
posted entry never changes: a mistake is reversed and entered again.

- Manual entry: ``Idempotency-Key`` makes a retry return the same entry.
  Entries posted from documents are not reversed here: voiding the document
  does it, so the document and the ledger can't disagree.
- Opening balances: one entry dated the start date of the ledger. Saving them
  again reverses the old entry and posts a new one in one transaction.
  ``replaces_entry_id`` says which one the user was looking at, so two people
  (or a retry) can't replace each other's work unseen.
- Opening balances are the first entry of the ledger: nothing in effect is
  dated before them, because those amounts are already in them.

Locks: the settings row (opening balances FOR UPDATE, manual entries FOR
SHARE) before anything ``post_entry`` locks.
"""
import hashlib
from datetime import date

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException, IdempotencyKeyConflictException
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, Customer, GlPostingSettings, JournalEntry, StockOperationReceipt, Supplier, User
from app.repositories.stock_repository import StockRepository
from app.schemas.gl_schema import JournalLineInput, ManualEntryInput, OpeningBalancesInput, ReversalInput
from app.services import bank_links
from app.services.gl_posting_service import (
    OPENING,
    Posting,
    current_opening,
    get_entry_service,
    in_effect,
    post_entry,
    reverse_entry,
)
from app.services.gl_rules import SETTINGS_ID

MANUAL = "MANUAL"
OPERATION_TYPE = "GL_MANUAL_ENTRY"
MANUAL_LOCK_KEY = 0x474C_0003  # "GL" 3


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, user: User, action: str, entry_id: int, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="journal_entries", record_id=entry_id,
                    description=description[:500]))


def _start_date(db: Session, *, share: bool) -> date | None:
    return db.execute(select(GlPostingSettings.start_date).where(GlPostingSettings.id == SETTINGS_ID)
                      .with_for_update(read=share)).scalar_one_or_none()


def _postings(db: Session, lines: list[JournalLineInput]) -> list[Posting]:
    """The lines as the posting service takes them; it checks amounts and accounts, this checks the parties."""
    for model, field, label in ((Customer, "customer_id", "Customer"), (Supplier, "supplier_id", "Supplier")):
        wanted = {getattr(line, field) for line in lines} - {None}
        found = set(db.execute(select(model.id).where(model.id.in_(wanted))).scalars()) if wanted else set()
        for number, line in enumerate(lines, start=1):
            if getattr(line, field) is not None and getattr(line, field) not in found:
                _error(f"Line {number}: {label} not found", status.HTTP_422_UNPROCESSABLE_CONTENT)
    return [Posting(**line.model_dump()) for line in lines]


# ================================================================ manual entries


def post_manual_entry_service(db: Session, data: ManualEntryInput, operation_key: str, user: User) -> dict:
    fingerprint = hashlib.sha256(data.model_dump_json().encode()).hexdigest()
    receipts = StockRepository(db)
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(MANUAL_LOCK_KEY)))
        earlier = receipts.get_operation_receipt(operation_key)
        if earlier is not None:
            if earlier.operation_type != OPERATION_TYPE or earlier.request_fingerprint != fingerprint:
                raise IdempotencyKeyConflictException()
            entry_id = earlier.response_snapshot["journal_entry_id"]
        else:
            _start_date(db, share=True)
            opening = current_opening(db)
            if opening is not None and data.entry_date < opening.entry_date:
                _error(f"The entry is dated before the opening balances ({opening.entry_date}), "
                       "which already include it")
            entry = post_entry(db, entry_date=data.entry_date, lines=_postings(db, data.lines),
                               description=data.description, source_type=MANUAL, source_id=None, user=user)
            entry_id = entry.id
            receipts.create_operation_receipt(StockOperationReceipt(
                operation_type=OPERATION_TYPE, operation_key=operation_key, request_fingerprint=fingerprint,
                response_snapshot={"journal_entry_id": entry_id}, created_by_user_id=user.id))
            _audit(db, user, "POST_JOURNAL_ENTRY", entry_id,
                   f"{entry.entry_number} dated {entry.entry_date}, total {entry.total}: {entry.description}")
            bank_links.link_new_document(db, data.bank_transaction_id, entry, user)
    return get_entry_service(db, entry_id)


def reverse_manual_entry_service(db: Session, entry_id: int, data: ReversalInput, user: User) -> dict:
    """Take a manual entry back with a second entry; returns the second one."""
    with UnitOfWork(db):
        source_type = db.execute(select(JournalEntry.source_type).where(JournalEntry.id == entry_id)
                                 ).scalar_one_or_none()
        if source_type is None:
            _error("Journal entry not found", status.HTTP_404_NOT_FOUND)
        if source_type != MANUAL:
            _error("Only an entry made by hand can be reversed here; void the document instead")
        reversal = reverse_entry(db, entry_id, entry_date=data.entry_date, reason=data.reason, user=user)
        _audit(db, user, "REVERSE_JOURNAL_ENTRY", reversal.id,
               f"{reversal.entry_number} dated {reversal.entry_date}. {reversal.description}")
        bank_links.release(db, db.get(JournalEntry, entry_id), user)
        reversal_id = reversal.id
    return get_entry_service(db, reversal_id)


# ================================================================ opening balances


def opening_balances_service(db: Session) -> dict:
    opening = current_opening(db)
    return {
        "start_date": db.execute(select(GlPostingSettings.start_date).where(GlPostingSettings.id == SETTINGS_ID)
                                 ).scalar_one_or_none(),
        "entry": get_entry_service(db, opening.id) if opening else None,
    }


def _locked_opening(db: Session, expected_id: int | None) -> tuple[date | None, JournalEntry | None]:
    start = _start_date(db, share=False)
    opening = current_opening(db)
    if (opening.id if opening else None) != expected_id:
        _error("The opening balances have changed since this page was opened")
    return start, opening


def save_opening_balances_service(db: Session, data: OpeningBalancesInput, user: User) -> dict:
    with UnitOfWork(db):
        start, old = _locked_opening(db, data.replaces_entry_id)
        if start is None:
            _error("Choose the start date of the ledger first", status.HTTP_422_UNPROCESSABLE_CONTENT)
        earlier = db.execute(select(JournalEntry.entry_number).where(
            JournalEntry.entry_date < start, in_effect()).order_by(JournalEntry.entry_date, JournalEntry.id)
            .limit(1)).scalar_one_or_none()
        if earlier is not None:
            _error(f"{earlier} is dated before the opening balances ({start}); reverse it first")
        if old is not None:
            reverse_entry(db, old.id, entry_date=old.entry_date, reason="Opening balances changed", user=user)
        entry = post_entry(db, entry_date=start, lines=_postings(db, data.lines), description="Opening balances",
                           source_type=OPENING, source_id=None, user=user)
        _audit(db, user, "SAVE_OPENING_BALANCES", entry.id,
               f"{entry.entry_number} dated {start}, {len(data.lines)} lines, total {entry.total}"
               + (f"; replaces {old.entry_number}" if old else ""))
    return opening_balances_service(db)


def remove_opening_balances_service(db: Session, entry_id: int, user: User) -> dict:
    with UnitOfWork(db):
        entry = db.get(JournalEntry, entry_id)
        if entry is None or entry.source_type != OPENING or current_opening(db) is None:
            _error("There are no opening balances", status.HTTP_404_NOT_FOUND)
        _, opening = _locked_opening(db, entry_id)
        reversal = reverse_entry(db, opening.id, entry_date=opening.entry_date, reason="Opening balances removed",
                                 user=user)
        _audit(db, user, "REMOVE_OPENING_BALANCES", opening.id, f"{opening.entry_number}, by {reversal.entry_number}")
    return opening_balances_service(db)
