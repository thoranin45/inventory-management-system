"""GL1: posts documents to the ledger, reverses voided ones, and catches up on those still waiting.

Document services call ``document_recorded`` and ``document_voided`` as the
LAST step of their own transaction (the JV number counter stays locked until
it commits). While posting is off both return at once, so nothing changes for
a business that doesn't use the ledger.

- A document never fails because the ledger isn't ready. Its ``gl_postings``
  row is saved with it; when the entry can't be posted (an account turned off,
  no fiscal year, a closed period) the row waits with the reason.
- Amounts are fixed when the document is recorded. Trying again only looks up
  the accounts again.
- A void posts a reversing entry dated the day of the void. A document from
  before the start date has no entry to reverse (it is in the opening
  balances), so its void posts the opposite of what it would have been.
- ``run_backlog`` handles what is left: documents made while posting was off
  or before it was turned on, voids missed meanwhile, and waiting rows. It
  uses one short transaction per document: holding the JV counter while
  waiting for the next document's lock could deadlock with a user saving it.
- ``move_posting_service`` (GL2): a document dated in a period closed since
  can be posted on a later date instead of reopening the period.

Locks: the document's own row, its ``gl_postings`` row, accounts, period,
JV counter.
"""
from datetime import date, datetime
from decimal import Decimal

from fastapi import status
from sqlalchemy import Date, String, and_, case, cast, func, literal, or_, select, union_all
from sqlalchemy.orm import Session, aliased

from app.core import batch_eligibility
from app.core.config import settings as app_settings
from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, GlPosting, JournalEntry, User
from app.services import gl_document_lines, gl_rules
from app.services.gl_document_lines import SOURCES
from app.services.gl_posting_service import Posting, PostingRefused, post_entry, reverse_entry

VOID_SUFFIX = "_VOID"
BATCH = 100
WAITING = ("WAITING", "REVERSE_WAITING")


# ================================================================ one document


def _entry_lines(db: Session, posting: GlPosting) -> list[Posting]:
    rules = gl_rules.accounts_by_role(db)
    accounts = [line.get("account_id") or rules.get(line["role"]) for line in posting.lines]
    if None in accounts:
        missing = posting.lines[accounts.index(None)]["role"]
        raise PostingRefused("RULE_MISSING", f"No account is chosen for {missing}", missing)
    return [Posting(account_id=account_id, debit=Decimal(line["debit"]), credit=Decimal(line["credit"]),
                    description=line["note"], customer_id=line["customer_id"], supplier_id=line["supplier_id"])
            for line, account_id in zip(posting.lines, accounts)]


def _post(db: Session, posting: GlPosting, user: User) -> None:
    """Post (or reverse) what ``posting`` is waiting for, or raise."""
    if posting.status == "REVERSE_WAITING":
        reverse_entry(db, posting.journal_entry_id, entry_date=posting.void_date, reason=posting.void_reason or "",
                      user=user)
        posting.status = "REVERSED"
    else:
        entry = post_entry(db, entry_date=posting.entry_date, lines=_entry_lines(db, posting),
                           description=posting.description, source_type=posting.source_type,
                           source_id=posting.source_id, user=user)
        posting.status, posting.journal_entry_id = "POSTED", entry.id
    posting.problem = posting.problem_detail = None
    db.flush()


def _attempt(db: Session, posting: GlPosting, user: User) -> None:
    """``_post``, but on refusal the row keeps waiting with the reason."""
    posting.tried_at = func.now()
    try:
        with db.begin_nested():  # a refusal undoes the entry only, never the document
            _post(db, posting, user)
    except AppException as refusal:
        posting.problem = refusal.reason if isinstance(refusal, PostingRefused) else "REFUSED"
        posting.problem_detail = (refusal.detail if isinstance(refusal, PostingRefused) else refusal.message)[:300]
        db.flush()


def _record(db: Session, source_type: str, source_id: int, built: gl_document_lines.Built, user: User, *,
            entry_date: date, void_reason: str | None = None, estimated: bool = False) -> GlPosting:
    lines = built.lines.result(swapped=void_reason is not None)
    posting = GlPosting(
        source_type=source_type, source_id=source_id, document_number=built.document_number,
        description=built.description, entry_date=entry_date, lines=lines, void_reason=void_reason,
        cost_note="MISSING" if built.cost_missing else "ESTIMATED" if estimated and lines else None,
        # Until _attempt succeeds the row says why it waits; this value is never committed.
        status="WAITING" if lines else "EMPTY", problem="REFUSED" if lines else None)
    db.add(posting)
    db.flush()
    if lines:
        _attempt(db, posting, user)
    return posting


def document_recorded(db: Session, source_type: str, source_id: int, user: User | None) -> None:
    """A document now counts (issued, shipped, received ...). Call it last in the document's transaction."""
    start = gl_rules.active_start_date(db)
    if start is None or user is None:
        return
    db.flush()
    built = gl_document_lines.build(db, source_type, source_id)
    if built.entry_date >= start:
        _record(db, source_type, source_id, built, user, entry_date=built.entry_date)


def _void(db: Session, source_type: str, source_id: int, void_date: date, reason: str, start: date,
          user: User) -> None:
    posting = db.execute(select(GlPosting).where(
        GlPosting.source_type == source_type, GlPosting.source_id == source_id)
        .with_for_update().execution_options(populate_existing=True)).scalar_one_or_none()
    if posting is None:
        built = gl_document_lines.build(db, source_type, source_id)
        if built.entry_date < start <= void_date:
            _record(db, source_type + VOID_SUFFIX, source_id, built, user, entry_date=void_date, void_reason=reason)
        return  # never recorded and voided: nothing is left to post
    if posting.status in ("WAITING", "EMPTY"):
        posting.status, posting.problem, posting.problem_detail = "CANCELLED", None, None
        posting.void_date, posting.void_reason = void_date, reason
        db.flush()
    elif posting.status == "POSTED":
        posting.status, posting.problem = "REVERSE_WAITING", "REFUSED"
        posting.void_date, posting.void_reason = void_date, reason
        db.flush()
        _attempt(db, posting, user)


def document_voided(db: Session, source_type: str, source_id: int, reason: str, user: User) -> None:
    """A document that counted was voided. Call it last in the void's transaction."""
    start = gl_rules.active_start_date(db)
    if start is None:
        return
    db.flush()
    _void(db, source_type, source_id, batch_eligibility.business_today(), reason, start, user)


# ================================================================ catching up


def _posting_of(source_type: str, source_id):
    return and_(GlPosting.source_type == source_type, GlPosting.source_id == source_id)


def void_day(model):
    return cast(func.timezone(app_settings.timezone, model.voided_at), Date)


def _work_queries(start: date) -> list:
    """(day, rank, action, source type, id) of every document the ledger has not caught up with."""
    queries = []
    for rank, (source_type, source) in enumerate(SOURCES.items()):
        model = source.model

        def row(day, action, *conditions, rank=rank, source_type=source_type, model=model):
            return select(day.label("day"), literal(rank).label("rank"), literal(action, String).label("action"),
                          literal(source_type, String).label("source_type"), model.id.label("source_id")
                          ).where(*conditions)

        recorded = select(GlPosting.id).where(_posting_of(source_type, model.id)).correlate(model).exists()
        queries.append(row(source.day, "RECORD", source.in_force, source.day >= start, ~recorded))
        if source.voidable:
            open_posting = select(GlPosting.id).where(
                _posting_of(source_type, model.id),
                or_(GlPosting.status == "POSTED", GlPosting.status == "WAITING")).correlate(model).exists()
            void_recorded = select(GlPosting.id).where(
                _posting_of(source_type + VOID_SUFFIX, model.id)).correlate(model).exists()
            queries.append(row(void_day(model), "VOID", model.status == "VOID", or_(
                open_posting,
                and_(source.day < start, void_day(model) >= start, ~void_recorded))))
    return queries


def _handle_document(db: Session, action: str, source_type: str, source_id: int, start: date, user: User) -> None:
    source = SOURCES[source_type]
    with UnitOfWork(db):
        # The document's own lock: a user can't void it between this check and the entry.
        document = db.execute(select(source.model).where(source.model.id == source_id).with_for_update()
                              .execution_options(populate_existing=True)).scalar_one_or_none()
        if document is None:
            return
        if action == "VOID":
            day = document.voided_at.astimezone(batch_eligibility.business_timezone()).date()
            _void(db, source_type, source_id, day, document.void_reason or "", start, user)
            return
        # Checked again under the lock: it may have been voided or recorded since it was listed.
        due = db.execute(select(source.model.id).where(
            source.model.id == source_id, source.in_force,
            ~select(GlPosting.id).where(_posting_of(source_type, source_id)).exists())).first()
        if due is not None:
            built = gl_document_lines.build(db, source_type, source_id)
            _record(db, source_type, source_id, built, user, entry_date=built.entry_date, estimated=source.live_cost)


def _retry(db: Session, posting_id: int, user: User) -> None:
    with UnitOfWork(db):
        posting = db.execute(select(GlPosting).where(GlPosting.id == posting_id).with_for_update()
                             .execution_options(populate_existing=True)).scalar_one()
        if posting.status in WAITING:
            _attempt(db, posting, user)


def not_recorded(db: Session, until: date | None = None) -> int:
    """How many documents (dated ``until`` or before) the ledger has not caught up with; 0 while posting is off."""
    start = gl_rules.active_start_date(db)
    if start is None:
        return 0
    work = union_all(*_work_queries(start)).subquery()
    query = select(func.count()).select_from(work)
    return db.execute(query if until is None else query.where(work.c.day <= until)).scalar_one()


def waiting_until(db: Session, until: date) -> int:
    """How many entries due on or before ``until`` could not be posted (or reversed)."""
    due = case((GlPosting.status == "REVERSE_WAITING", GlPosting.void_date), else_=GlPosting.entry_date)
    return db.execute(select(func.count()).where(GlPosting.problem.is_not(None), due <= until)).scalar_one()


def move_posting_service(db: Session, posting_id: int, entry_date: date, user: User) -> dict:
    """Post a document whose own period is closed on a later date. The document keeps its date."""
    with UnitOfWork(db):
        posting = db.execute(select(GlPosting).where(GlPosting.id == posting_id).with_for_update()
                             ).scalar_one_or_none()
        if posting is None:
            raise AppException(message="Posting not found", status_code=status.HTTP_404_NOT_FOUND)
        if posting.problem != "PERIOD_CLOSED":
            raise AppException(message="Only a document whose period is closed can be posted on another date",
                               status_code=status.HTTP_409_CONFLICT)
        reversing = posting.status == "REVERSE_WAITING"
        due = posting.void_date if reversing else posting.entry_date
        if not due < entry_date <= batch_eligibility.business_today():
            raise AppException(message="Choose a date after the document's own date and not after today",
                               status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)
        if reversing:
            posting.void_date = entry_date
        else:
            posting.entry_date = entry_date
        _post(db, posting, user)  # a refusal undoes the new date too
        db.add(AuditLog(username=user.username, action="MOVE_DOCUMENT_POSTING", table_name="gl_postings",
                        record_id=posting.id,
                        description=f"{posting.source_type} {posting.description}: {due} -> {entry_date}"[:500]))
    return phase8_json(_view(*_postings(db).filter(GlPosting.id == posting_id).one()))


def run_backlog(db: Session, user: User, started_at: datetime | None = None, limit: int = BATCH) -> dict:
    """Post up to ``limit`` documents, oldest first. Call again with the returned ``started_at`` until
    ``remaining`` is 0; a row that is refused is tried once per run."""
    start = gl_rules.active_start_date(db)
    if start is None:
        raise AppException(message="Posting is turned off", status_code=status.HTTP_409_CONFLICT)
    first_call = started_at is None
    if first_call:
        started_at = db.execute(select(func.clock_timestamp())).scalar_one()
        db.add(AuditLog(username=user.username, action="POST_WAITING_DOCUMENTS", table_name="gl_postings",
                        record_id=None, description="Post documents the ledger has not caught up with"))
        db.commit()
    work = union_all(*_work_queries(start)).subquery()
    documents = db.execute(select(work).order_by(work.c.day, work.c.rank, work.c.source_id).limit(limit)).all()
    for row in documents:
        _handle_document(db, row.action, row.source_type, row.source_id, start, user)
    waiting = and_(or_(*(GlPosting.status == value for value in WAITING)), GlPosting.tried_at < started_at)
    retries = db.execute(select(GlPosting.id).where(waiting).order_by(GlPosting.entry_date, GlPosting.id)
                         .limit(limit - len(documents))).scalars().all()
    for posting_id in retries:
        _retry(db, posting_id, user)
    remaining = (db.execute(select(func.count()).select_from(work)).scalar_one()
                 + db.execute(select(func.count()).select_from(GlPosting).where(waiting)).scalar_one())
    return phase8_json({"started_at": started_at, "processed": len(documents) + len(retries), "remaining": remaining})


# ================================================================ reading


def posting_status_service(db: Session) -> dict:
    """How far the ledger has caught up, for the journal page."""
    start = gl_rules.active_start_date(db)
    waiting, cost_missing = db.execute(select(
        func.count().filter(GlPosting.problem.is_not(None)),
        func.count().filter(GlPosting.cost_note == "MISSING", GlPosting.status != "CANCELLED",
                            GlPosting.status != "REVERSED"))).one()
    return phase8_json({"enabled": start is not None, "start_date": start, "waiting": waiting,
                        "not_recorded": not_recorded(db), "cost_missing": cost_missing})


def _view(posting: GlPosting, entry_number: str | None, reversal_id: int | None, reversal_number: str | None) -> dict:
    return {
        "id": posting.id,
        "source_type": posting.source_type,
        "source_id": posting.source_id,
        "document_number": posting.document_number,
        "description": posting.description,
        "entry_date": posting.entry_date,
        "total": sum((Decimal(line["debit"]) for line in posting.lines), Decimal("0.00")),
        "status": posting.status,
        "problem": posting.problem,
        "problem_detail": posting.problem_detail,
        "cost_note": posting.cost_note,
        "journal_entry_id": posting.journal_entry_id,
        "entry_number": entry_number,
        "reversal_entry_id": reversal_id,
        "reversal_entry_number": reversal_number,
    }


def _postings(db: Session):
    entry, reversal = aliased(JournalEntry), aliased(JournalEntry)
    return (db.query(GlPosting, entry.entry_number, reversal.id, reversal.entry_number)
            .outerjoin(entry, entry.id == GlPosting.journal_entry_id)
            .outerjoin(reversal, reversal.reverses_entry_id == GlPosting.journal_entry_id))


def list_postings_service(db: Session, params: ListParams, show: str) -> dict:
    """``show``: "waiting" (could not be posted) or "cost_missing" (posted without the unknown costs)."""
    query = _postings(db)
    if show == "waiting":
        query = query.filter(GlPosting.problem.is_not(None))
    else:
        query = query.filter(GlPosting.cost_note == "MISSING", GlPosting.status != "CANCELLED",
                             GlPosting.status != "REVERSED")
    if params.search:
        query = query.filter(GlPosting.description.icontains(params.search, autoescape=True))
    ordering = resolve_ordering(params, {"entry_date": GlPosting.entry_date}, "entry_date", GlPosting.id)
    rows, total = paginate(query, params, ordering)
    return paginated_body([_view(*row) for row in rows], total, params, "Postings retrieved")


def document_postings_service(db: Session, source_type: str, source_id: int) -> dict:
    """The ledger side of one document, for its page. ``state`` explains why there may be nothing."""
    rows = _postings(db).filter(GlPosting.source_id == source_id, or_(
        GlPosting.source_type == source_type, GlPosting.source_type == source_type + VOID_SUFFIX)
        ).order_by(GlPosting.id).all()
    if rows:
        state = "RECORDED"
    elif (start := gl_rules.active_start_date(db)) is None:
        state = "OFF"
    else:
        source = SOURCES[source_type]
        day = db.execute(select(source.day).where(source.model.id == source_id, source.in_force)).scalar_one_or_none()
        state = "NOT_DUE" if day is None else "BEFORE_START" if day < start else "NOT_RECORDED"
    return phase8_json({"state": state, "postings": [_view(*row) for row in rows]})
