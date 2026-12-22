"""I6: bank accounts, statement files and what each bank transaction is for (Admin only).

A statement is read twice: once to show what would be imported, once to save
it. Nothing is stored in between and the file is not kept. Rows an earlier
file already brought are recognised, so overlapping files are fine and the
same file twice adds nothing.

Saving a file, matching and ignoring never change a document, a balance or
the ledger. Those change only when a person records a receipt, a voucher or
an entry, through the usual services.
"""
import hashlib
from collections import Counter
from datetime import date
from decimal import Decimal

from fastapi import status
from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AuditLog,
    BankAccount,
    BankStatement,
    BankTransaction,
    GlAccount,
    JournalEntry,
    PaymentReceipt,
    PaymentVoucher,
    User,
)
from app.schemas.bank_schema import BankAccountInput, LayoutInput
from app.services import bank_links, bank_matching
from app.services import bank_statement_file as files
from app.services.attachment_service import bare_file_name

HEAD_ROWS = 25       # rows shown to choose the header row from
SAMPLE_ROWS = 8
LISTED = 20          # skipped rows and problems shown
STATUSES = ("OPEN", "MATCHED", "IGNORED")
DOCUMENTS = {"RECEIPT": PaymentReceipt, "VOUCHER": PaymentVoucher, "ENTRY": JournalEntry}

_FILE_MESSAGES = {
    "no_rows": "The file has no rows",
    "too_large": "The file is too large",
    "too_many_rows": "The file has too many rows; export a shorter period",
    "not_readable": "The file can't be read; use .xlsx or .csv without a password",
    "is_pdf": "This is a PDF; export the statement as Excel or CSV",
    "old_excel": "This is an old Excel file or has a password; save it as .xlsx or .csv",
    "no_layout": "Choose which column is which first",
    "bad_layout": "The chosen columns don't fit this file",
    "has_problems": "Some rows can't be read; nothing was saved",
    "no_transactions": "No transactions were found with these columns",
}


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def _audit(db: Session, user: User, action: str, table: str, record_id: int, description: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name=table, record_id=record_id,
                    description=description[:500]))


# ================================================================ accounts


def _account_row(account: BankAccount, ledger: GlAccount | None, counts: Counter, last_day: date | None) -> dict:
    return {
        "id": account.id, "name": account.name, "number_tail": account.number_tail,
        "gl_account_id": account.gl_account_id,
        "gl_account_code": ledger.code if ledger else None,
        "gl_account_name_th": ledger.name_th if ledger else None,
        "gl_account_name_en": ledger.name_en if ledger else None,
        "is_active": account.is_active, "has_layout": account.file_layout is not None,
        "open_count": counts["OPEN"], "transaction_count": sum(counts.values()), "last_day": last_day,
    }


def list_accounts_service(db: Session) -> list[dict]:
    counts: dict[int, Counter] = {}
    last: dict[int, date] = {}
    for account_id, state, number, day in db.execute(
            select(BankTransaction.bank_account_id, BankTransaction.status, func.count(), func.max(BankTransaction.day))
            .group_by(BankTransaction.bank_account_id, BankTransaction.status)):
        counts.setdefault(account_id, Counter())[state] = number
        last[account_id] = max(day, last.get(account_id, day))
    rows = db.execute(select(BankAccount, GlAccount).outerjoin(GlAccount, GlAccount.id == BankAccount.gl_account_id)
                      .order_by(BankAccount.is_active.desc(), BankAccount.id)).all()
    return phase8_json([_account_row(a, g, counts.get(a.id, Counter()), last.get(a.id)) for a, g in rows])


def _fill_account(db: Session, account: BankAccount, data: BankAccountInput) -> None:
    if data.gl_account_id is not None and data.gl_account_id != account.gl_account_id:
        ledger = db.get(GlAccount, data.gl_account_id)
        if ledger is None or not ledger.is_money or not ledger.is_active:
            _invalid("Choose a cash or bank account of the chart of accounts that is turned on")
    account.name, account.number_tail = data.name, data.number_tail
    account.gl_account_id, account.is_active = data.gl_account_id, data.is_active


def save_account_service(db: Session, account_id: int | None, data: BankAccountInput, user: User) -> dict:
    try:
        with UnitOfWork(db):
            if account_id is None:
                account = BankAccount(created_by_user_id=user.id)
            else:
                account = _lock_account(db, account_id, active=False)
            _fill_account(db, account, data)
            db.add(account)
            db.flush()
            _audit(db, user, "CREATE_BANK_ACCOUNT" if account_id is None else "UPDATE_BANK_ACCOUNT",
                   "bank_accounts", account.id, f"{account.name} (…{account.number_tail or '?'}), "
                   f"{'on' if account.is_active else 'off'}")
            saved_id = account.id
    except IntegrityError:
        _error("Another bank account already has this name")
    return next(row for row in list_accounts_service(db) if row["id"] == saved_id)


def _lock_account(db: Session, account_id: int, *, active: bool = True) -> BankAccount:
    account = db.execute(select(BankAccount).where(BankAccount.id == account_id).with_for_update()
                         .execution_options(populate_existing=True)).scalar_one_or_none()
    if account is None:
        _error("Bank account not found", status.HTTP_404_NOT_FOUND)
    if active and not account.is_active:
        _error("This bank account is turned off")
    return account


# ================================================================ statement files


def _row_keys(rows: list[files.StatementRow]) -> list[str]:
    """What makes a row the same in two files.

    With a balance, the balance tells rows apart, so choosing other text
    columns later doesn't bring every row in twice. Rows that are alike in all
    of this are counted: the second one stays the second one.
    """
    seen: Counter = Counter()
    keys = []
    for row in rows:
        detail = str(row.balance) if row.balance is not None else "~" + bank_matching.fold(row.description)
        same = f"{row.day}|{row.direction}|{row.amount}|{detail}"
        seen[same] += 1
        keys.append(hashlib.sha256(f"{same}|{seen[same]}".encode()).hexdigest())
    return keys


def _known_keys(db: Session, account_id: int, keys: list[str]) -> set[str]:
    return set(db.execute(select(BankTransaction.row_key).where(
        BankTransaction.bank_account_id == account_id, BankTransaction.row_key.in_(keys))).scalars()) if keys else set()


def _parse_layout(text: str | None) -> files.Layout | None:
    if not text:
        return None
    try:
        data = LayoutInput.model_validate_json(text)
    except ValidationError:
        raise files.StatementError("bad_layout") from None
    values = data.model_dump()
    return files.Layout(**{**values, "description": tuple(values["description"])})


def _layout_json(layout: files.Layout) -> dict:
    return {**{key: getattr(layout, key) for key in ("header_row", *files.SINGLE_COLUMNS)},
            "description": list(layout.description)}


def _choose_layout(account: BankAccount, grid, layout_text: str | None) -> tuple[files.Layout | None, str]:
    layout, source = _parse_layout(layout_text), "CHOSEN"
    if layout is None:
        layout, source = files.recall(account.file_layout, grid), "REMEMBERED"
    if layout is None:
        layout, source = files.guess_layout(grid), "GUESSED"
    if layout is not None and (layout.header_row > len(grid) or layout.problem(len(grid[0]))):
        raise files.StatementError("bad_layout")
    return layout, source


def preview_service(db: Session, account_id: int, content: bytes, max_bytes: int, layout_text: str | None) -> dict:
    """What an import would do. Saves nothing. A file that can't be used comes back as ``error``."""
    account = db.get(BankAccount, account_id)
    if account is None:
        _error("Bank account not found", status.HTTP_404_NOT_FOUND)
    try:
        grid = files.read_grid(content, max_bytes)
        base = {"error": None, "row_count": len(grid),
                "head": [[files.header_label(v)[:60] for v in row] for row in grid[:HEAD_ROWS]]}
        layout, source = _choose_layout(account, grid, layout_text)
        if layout is None:
            return {**base, "layout": None, "layout_source": None, "columns": [], "result": None}
        parsed = files.parse(grid, layout, batch_eligibility.business_today())
    except files.StatementError as error:
        return {"error": {"code": error.code, "message": _FILE_MESSAGES[error.code], "params": error.params},
                "row_count": 0, "head": [], "layout": None, "layout_source": None, "columns": [], "result": None}
    keys = _row_keys(parsed.rows)
    known = _known_keys(db, account_id, keys)
    fresh = [row for row, key in zip(parsed.rows, keys) if key not in known]

    def total(direction: str) -> Decimal:
        return sum((r.amount for r in fresh if r.direction == direction), Decimal("0.00"))

    return phase8_json({
        **base, "layout": _layout_json(layout), "layout_source": source,
        "columns": [{"index": i, "label": files.header_label(v)} for i, v in enumerate(grid[layout.header_row - 1])],
        "result": {
            "rows_new": len(fresh), "rows_known": len(parsed.rows) - len(fresh),
            "count_in": sum(r.direction == "IN" for r in fresh), "total_in": total("IN"),
            "count_out": sum(r.direction == "OUT" for r in fresh), "total_out": total("OUT"),
            "first_date": min((r.day for r in parsed.rows), default=None),
            "last_date": max((r.day for r in parsed.rows), default=None),
            "sample": [{"row": r.number, "day": r.day, "clock": r.at, "direction": r.direction, "amount": r.amount,
                        "balance": r.balance, "description": r.description} for r in parsed.rows[:SAMPLE_ROWS]],
            "problem_count": len(parsed.problems), "problems": parsed.problems[:LISTED],
            "skipped_count": len(parsed.skipped), "skipped": parsed.skipped[:LISTED],
            "balance_check": files.balance_check(parsed.rows),
        },
    })


def import_service(db: Session, account_id: int, content: bytes, max_bytes: int, file_name: str | None,
                   layout_text: str | None, user: User) -> dict:
    """Save the new rows of the file, all or nothing, then match what leaves nothing to choose."""
    try:
        with UnitOfWork(db):
            account = _lock_account(db, account_id)  # one file at a time per account
            grid = files.read_grid(content, max_bytes)
            layout, _source = _choose_layout(account, grid, layout_text)
            if layout is None:
                raise files.StatementError("no_layout")
            parsed = files.parse(grid, layout, batch_eligibility.business_today())
            if parsed.problems:
                raise files.StatementError("has_problems")
            if not parsed.rows:
                raise files.StatementError("no_transactions")
            account.file_layout = files.remember(layout, grid)
            keys = _row_keys(parsed.rows)
            known = _known_keys(db, account_id, keys)
            fresh = [(row, key) for row, key in zip(parsed.rows, keys) if key not in known]
            result = {"statement_id": None, "rows_new": len(fresh), "rows_known": len(parsed.rows) - len(fresh),
                      "matched": 0}
            if fresh:
                name = bare_file_name(file_name)[-200:] or "file"
                statement = BankStatement(
                    bank_account_id=account_id, file_name=name, rows_new=len(fresh),
                    rows_known=result["rows_known"], first_date=min(r.day for r, _ in fresh),
                    last_date=max(r.day for r, _ in fresh), created_by_user_id=user.id)
                db.add(statement)
                db.flush()
                db.add_all(BankTransaction(
                    bank_account_id=account_id, statement_id=statement.id, row_number=row.number, row_key=key,
                    day=row.day, clock=row.at, direction=row.direction, amount=row.amount, balance=row.balance,
                    description=row.description, status="OPEN") for row, key in fresh)
                db.flush()
                _audit(db, user, "IMPORT_BANK_STATEMENT", "bank_statements", statement.id,
                       f"{account.name}: {len(fresh)} new, {result['rows_known']} known, "
                       f"{statement.first_date} to {statement.last_date}, {name}")
                result["statement_id"] = statement.id
                result["matched"] = bank_matching.match_automatically(db, user, account_id)
    except files.StatementError as error:
        _invalid(_FILE_MESSAGES[error.code])
    return result


def list_statements_service(db: Session, account_id: int) -> list[dict]:
    if db.get(BankAccount, account_id) is None:
        _error("Bank account not found", status.HTTP_404_NOT_FOUND)
    used = dict(db.execute(select(BankTransaction.statement_id, func.count()).where(
        BankTransaction.bank_account_id == account_id, BankTransaction.status != "OPEN")
        .group_by(BankTransaction.statement_id)).all())
    rows = db.execute(select(BankStatement, User.username).join(User, User.id == BankStatement.created_by_user_id)
                      .where(BankStatement.bank_account_id == account_id).order_by(BankStatement.id.desc()).limit(50))
    return phase8_json([{
        "id": s.id, "file_name": s.file_name, "rows_new": s.rows_new, "rows_known": s.rows_known,
        "first_date": s.first_date, "last_date": s.last_date, "created_at": s.created_at, "created_by": username,
        "resolved_count": used.get(s.id, 0)} for s, username in rows])


def remove_statement_service(db: Session, statement_id: int, user: User) -> dict:
    """Take back an import whose columns were chosen wrong. Not once a row of it is matched or ignored."""
    with UnitOfWork(db):
        statement = db.get(BankStatement, statement_id)
        if statement is None:
            _error("Statement not found", status.HTTP_404_NOT_FOUND)
        account = _lock_account(db, statement.bank_account_id, active=False)
        rows = db.execute(select(BankTransaction).where(BankTransaction.statement_id == statement_id)
                          .order_by(BankTransaction.id).with_for_update()).scalars().all()
        used = sum(row.status != "OPEN" for row in rows)
        if used:
            _error(f"{used} of its transactions are matched or ignored; undo those first")
        for row in rows:
            db.delete(row)
        db.flush()
        _audit(db, user, "REMOVE_BANK_STATEMENT", "bank_statements", statement.id,
               f"{account.name}: {len(rows)} transactions removed, {statement.file_name}")
        db.delete(statement)
    return {"id": statement_id, "removed": len(rows)}


# ================================================================ transactions


def _numbers(db: Session, rows: list[BankTransaction]) -> dict[tuple[str, int], str]:
    out = {}
    for kind, model, column, number in (
            ("RECEIPT", PaymentReceipt, "payment_receipt_id", PaymentReceipt.receipt_number),
            ("VOUCHER", PaymentVoucher, "payment_voucher_id", PaymentVoucher.voucher_number),
            ("ENTRY", JournalEntry, "journal_entry_id", JournalEntry.entry_number)):
        ids = {getattr(row, column) for row in rows} - {None}
        if ids:
            out.update({(kind, i): n for i, n in db.execute(select(model.id, number).where(model.id.in_(ids)))})
    return out


def _transaction_rows(db: Session, rows: list[BankTransaction]) -> list[dict]:
    numbers = _numbers(db, rows)
    suggestions = bank_matching.suggest(db, rows)
    users = dict(db.execute(select(User.id, User.username).where(
        User.id.in_({r.resolved_by_user_id for r in rows} - {None}))).all()) if rows else {}
    accounts = dict(db.execute(select(BankAccount.id, BankAccount.name).where(
        BankAccount.id.in_({r.bank_account_id for r in rows}))).all()) if rows else {}
    out = []
    for row in rows:
        matched = next(({"kind": kind, "id": value, "number": numbers[(kind, value)]} for kind, value in (
            ("RECEIPT", row.payment_receipt_id), ("VOUCHER", row.payment_voucher_id),
            ("ENTRY", row.journal_entry_id)) if value is not None), None)
        items, total = suggestions.get(row.id, ([], 0))
        out.append({
            "id": row.id, "bank_account_id": row.bank_account_id, "bank_account_name": accounts[row.bank_account_id],
            "day": row.day, "clock": row.clock, "direction": row.direction, "amount": row.amount,
            "balance": row.balance, "description": row.description, "status": row.status, "matched": matched,
            "matched_automatically": row.matched_automatically, "ignore_reason": row.ignore_reason,
            "resolved_at": row.resolved_at, "resolved_by": users.get(row.resolved_by_user_id),
            "suggestions": items, "suggestion_count": total,
        })
    return phase8_json(out)


def list_transactions_service(db: Session, params: ListParams, bank_account_id: int | None = None,
                              direction: str | None = None, date_from: date | None = None,
                              date_to: date | None = None) -> dict:
    query = db.query(BankTransaction)
    if bank_account_id:
        query = query.filter(BankTransaction.bank_account_id == bank_account_id)
    if direction:
        query = query.filter(BankTransaction.direction == direction)
    if date_from:
        query = query.filter(BankTransaction.day >= date_from)
    if date_to:
        query = query.filter(BankTransaction.day <= date_to)
    if params.search:
        text = params.search.replace("\\", r"\\").replace("%", r"\%").replace("_", r"\_")
        found = [BankTransaction.description.ilike(f"%{text}%")]
        try:
            found.append(BankTransaction.amount == files.read_amount(params.search))
        except ValueError:
            pass
        query = query.filter(or_(*found))
    counts = Counter({state: 0 for state in STATUSES})
    counts.update(dict(query.with_entities(BankTransaction.status, func.count())
                       .group_by(BankTransaction.status).order_by(None).all()))
    if params.status:
        wanted = params.status.upper()
        if wanted not in STATUSES:
            _invalid(f"Unknown status: {params.status}")
        query = query.filter(BankTransaction.status == wanted)
    ordering = resolve_ordering(params, {"day": BankTransaction.day, "amount": BankTransaction.amount,
                                         "id": BankTransaction.id}, "day", BankTransaction.id)
    rows, total = paginate(query, params, ordering)
    body = paginated_body(_transaction_rows(db, rows), total, params, "Bank transactions retrieved")
    body["data"]["counts"] = dict(counts)
    return body


def get_transaction_service(db: Session, transaction_id: int) -> dict:
    row = db.get(BankTransaction, transaction_id, populate_existing=True)
    if row is None:
        _error("Bank transaction not found", status.HTTP_404_NOT_FOUND)
    return _transaction_rows(db, [row])[0]


def match_service(db: Session, transaction_id: int, kind: str, document_id: int, user: User) -> dict:
    with UnitOfWork(db):
        document = db.execute(select(DOCUMENTS[kind]).where(DOCUMENTS[kind].id == document_id)
                              .with_for_update().execution_options(populate_existing=True)).scalar_one_or_none()
        transaction = bank_links.lock_transaction(db, transaction_id)
        if document is None:
            _error("Document not found", status.HTTP_404_NOT_FOUND)
        bank_links.link(db, transaction, document, user)
    return get_transaction_service(db, transaction_id)


def ignore_service(db: Session, transaction_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        transaction = bank_links.lock_transaction(db, transaction_id)
        if transaction.status != "OPEN":
            _error(f"The bank transaction is already {transaction.status}")
        transaction.status, transaction.ignore_reason = "IGNORED", reason
        transaction.resolved_at, transaction.resolved_by_user_id = func.now(), user.id
        bank_links.audit(db, user, "IGNORE_BANK_TRANSACTION", transaction, f"no document needed: {reason}")
    return get_transaction_service(db, transaction_id)


def reopen_service(db: Session, transaction_id: int, user: User) -> dict:
    """Undo a match or an ignore. The document itself stays as it is."""
    with UnitOfWork(db):
        transaction = bank_links.lock_transaction(db, transaction_id)
        if transaction.status == "OPEN":
            _error("The bank transaction is already OPEN")
        bank_links.reopen(db, transaction, user, f"undone, was {transaction.status}")
    return get_transaction_service(db, transaction_id)


def auto_match_service(db: Session, account_id: int, user: User) -> dict:
    with UnitOfWork(db):
        _lock_account(db, account_id)
        matched = bank_matching.match_automatically(db, user, account_id)
    return {"matched": matched}
