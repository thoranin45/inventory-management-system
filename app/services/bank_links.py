"""I6: tie a bank transaction to the document it paid, and let go of it again.

Used by the bank page and by the services that record a receipt, a voucher or
a journal entry, always inside the caller's transaction. Rules:

- One transaction has one document and one document has one transaction. A
  journal entry can also have one on another account: money moved between two
  of our own accounts shows on both statements.
- Money in belongs to a receipt, money out to a payment voucher; a journal
  entry made by hand takes either. The amounts are equal to the satang.
- Voiding the document (reversing the entry) opens the transaction again.

Locks: the document first, then the transaction, as voiding does.
"""
from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.models import (
    AuditLog,
    BankAccount,
    BankTransaction,
    GlAccount,
    JournalEntry,
    JournalLine,
    PaymentReceipt,
    PaymentVoucher,
    User,
)
from app.services.gl_posting_service import in_effect

MANUAL = "MANUAL"
Document = PaymentReceipt | PaymentVoucher | JournalEntry
COLUMNS = {PaymentReceipt: "payment_receipt_id", PaymentVoucher: "payment_voucher_id",
           JournalEntry: "journal_entry_id"}


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def audit(db: Session, user: User, action: str, transaction: BankTransaction, detail: str) -> None:
    sign = "+" if transaction.direction == "IN" else "-"
    db.add(AuditLog(username=user.username, action=action, table_name="bank_transactions", record_id=transaction.id,
                    description=f"{transaction.day} {sign}{transaction.amount}: {detail}"[:500]))


def lock_transaction(db: Session, transaction_id: int) -> BankTransaction:
    row = db.execute(select(BankTransaction).where(BankTransaction.id == transaction_id).with_for_update()
                     .execution_options(populate_existing=True)).scalar_one_or_none()
    if row is None:
        _error("Bank transaction not found", status.HTTP_404_NOT_FOUND)
    return row


def number_of(document: Document) -> str:
    for name in ("receipt_number", "voucher_number", "entry_number"):
        if hasattr(document, name):
            return getattr(document, name)
    raise TypeError(type(document).__name__)


def money_line(direction: str, amount, account_id: int | None):
    """SQL: this entry moves the amount on the bank account's ledger account (any money account if unset)."""
    side = JournalLine.debit if direction == "IN" else JournalLine.credit
    account = (JournalLine.account_id == account_id if account_id is not None
               else JournalLine.account_id.in_(select(GlAccount.id).where(GlAccount.is_money)))
    return select(JournalLine.id).where(JournalLine.journal_entry_id == JournalEntry.id, side == amount,
                                        account).correlate(JournalEntry).exists()


def _check(db: Session, transaction: BankTransaction, document: Document) -> None:
    number = number_of(document)
    if isinstance(document, JournalEntry):
        account_id = db.execute(select(BankAccount.gl_account_id).where(
            BankAccount.id == transaction.bank_account_id)).scalar_one()
        fits = db.execute(select(JournalEntry.id).where(
            JournalEntry.id == document.id, JournalEntry.source_type == MANUAL, in_effect(),
            money_line(transaction.direction, transaction.amount, account_id))).first()
        if fits is None:
            _invalid(f"Entry {number} doesn't move this amount on this bank account, or it was reversed")
        return
    wanted = "IN" if isinstance(document, PaymentReceipt) else "OUT"
    if transaction.direction != wanted:
        _invalid("A receipt is for money in and a payment voucher for money out")
    if document.status != "ISSUED":
        _error(f"{number} is {document.status}")
    if document.method == "CASH":
        _invalid(f"{number} was in cash, so it can't be on a bank statement")
    if document.amount_total != transaction.amount:
        _invalid(f"The amount of {number} is {document.amount_total}, the bank transaction is {transaction.amount}")


def link(db: Session, transaction: BankTransaction, document: Document, user: User, *,
         automatic: bool = False) -> None:
    """Match a locked transaction with a document that is locked or was made in this transaction."""
    if transaction.status != "OPEN":
        _error(f"The bank transaction is already {transaction.status}")
    _check(db, transaction, document)
    column = COLUMNS[type(document)]
    taken = select(BankTransaction.id).where(getattr(BankTransaction, column) == document.id)
    if isinstance(document, JournalEntry):
        taken = taken.where(BankTransaction.bank_account_id == transaction.bank_account_id)
    if db.execute(taken).first():
        _error(f"{number_of(document)} is already matched with another bank transaction")
    setattr(transaction, column, document.id)
    transaction.status = "MATCHED"
    transaction.matched_automatically = automatic
    transaction.resolved_at = func.now()
    transaction.resolved_by_user_id = user.id
    audit(db, user, "MATCH_BANK_TRANSACTION", transaction,
          f"{'matched automatically' if automatic else 'matched'} with {number_of(document)}")
    db.flush()


def link_new_document(db: Session, transaction_id: int | None, document: Document, user: User) -> None:
    """Called by the services that record a document from the bank page, before they commit."""
    if transaction_id is not None:
        link(db, lock_transaction(db, transaction_id), document, user)


def reopen(db: Session, transaction: BankTransaction, user: User, why: str) -> None:
    transaction.payment_receipt_id = transaction.payment_voucher_id = transaction.journal_entry_id = None
    transaction.ignore_reason = None
    transaction.status = "OPEN"
    transaction.matched_automatically = False
    transaction.resolved_at = transaction.resolved_by_user_id = None
    audit(db, user, "REOPEN_BANK_TRANSACTION", transaction, why)


def release(db: Session, document: Document, user: User) -> None:
    """The document is void or reversed: its bank transactions wait for another one."""
    column = getattr(BankTransaction, COLUMNS[type(document)])
    for transaction in db.execute(select(BankTransaction).where(column == document.id).order_by(BankTransaction.id)
                                  .with_for_update().execution_options(populate_existing=True)).scalars():
        reopen(db, transaction, user, f"{number_of(document)} no longer counts")


def not_matched(column, bank_account_id: int | None = None):
    """SQL: no bank transaction has this document yet."""
    taken = select(BankTransaction.id).where(getattr(BankTransaction, COLUMNS[column.class_]) == column)
    if bank_account_id is not None:
        taken = taken.where(BankTransaction.bank_account_id == bank_account_id)
    return ~taken.correlate(column.class_).exists()
