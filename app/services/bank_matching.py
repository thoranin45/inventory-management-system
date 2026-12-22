"""I6: what a bank transaction could belong to.

The amount decides, to the satang; names, document numbers and dates only
order the answers and say why. Two kinds of answer:

- a document already recorded (receipt, voucher, journal entry made by hand)
  that no bank transaction has yet;
- unpaid invoices or bills of one customer or supplier that add up to the
  amount: one of them, everything on a billing note, or all that party owes.
  The user records the receipt or voucher from there.

Only the first kind is ever matched without a person, and only when there is
nothing to choose: one such document, one such transaction, a day apart at
most. A numbered document is never created automatically.
"""
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    BankAccount,
    BankTransaction,
    BillingNote,
    BillingNoteItem,
    Customer,
    Invoice,
    JournalEntry,
    PaymentReceipt,
    PaymentVoucher,
    Supplier,
    SupplierBill,
    User,
)
from app.services import invoice_service, payables_service
from app.services.bank_links import MANUAL, link, lock_transaction, money_line, not_matched
from app.services.gl_posting_service import in_effect

NEAR_DAYS = 14   # how far apart a recorded document and the bank's day may be
AUTO_DAYS = 1
MAX_SUGGESTIONS = 5
_WEIGHT = {"NUMBER": 8, "NAME": 4, "SAME_DAY": 2, "RECORDED": 1}
_LEGAL_PREFIX = re.compile(
    r"^(ห้างหุ้นส่วนจำกัด|ห้างหุ้นส่วน|บริษัท|บจก\.?|บมจ\.?|หจก\.?|ร้าน|นางสาว|นาย|นาง|น\.ส\.|คุณ|"
    r"(mrs|mr|ms|miss)\b\.?)", re.IGNORECASE)
_LEGAL_WORDS = {"จำกัด", "จํากัด", "(มหาชน)", "จำกัด(มหาชน)", "co.", "co.,ltd.", "co.,", "ltd.", "ltd", "limited",
                "company", "the"}


def fold(text: str | None) -> str:
    """Letters and digits only, so spaces, dashes and case don't matter."""
    return re.sub(r"[\W_]+", "", (text or "").lower())


def name_key(name: str | None) -> str | None:
    """The first telling word of a name: กรีนลีฟ for "บริษัท กรีนลีฟ คาเฟ่ จำกัด"."""
    for word in (name or "").split():
        if word.lower() in _LEGAL_WORDS:
            continue
        key = fold(_LEGAL_PREFIX.sub("", word))
        if len(key) >= 3:
            return key
    return None


@dataclass
class _Party:
    """What one customer or supplier has not paid (or been paid) yet."""

    id: int
    name: str | None
    documents: list[dict] = field(default_factory=list)


@dataclass
class _Pool:
    recorded: dict[Decimal, list[dict]]
    unpaid: dict[Decimal, list[dict]]


def _reasons(text: str, day: date, *, numbers, name: str | None, dated: date | None) -> list[str]:
    out = []
    if any(len(number) >= 5 and number in text for number in map(fold, numbers) if number):
        out.append("NUMBER")
    key = name_key(name)
    if key and key in text:
        out.append("NAME")
    if dated == day:
        out.append("SAME_DAY")
    return out


def _parties(rows) -> list[_Party]:
    found: dict[int, _Party] = {}
    for party_id, name, document in rows:
        found.setdefault(party_id, _Party(party_id, name)).documents.append(document)
    return list(found.values())


def _unpaid_invoices(db: Session) -> list[_Party]:
    balance = invoice_service.balance_expression()
    rows = db.execute(
        select(Invoice.id, Invoice.invoice_number, Invoice.issue_date, Invoice.due_date, balance.label("balance"),
               Invoice.customer_id, Customer.customer_name)
        .join(Customer, Customer.id == Invoice.customer_id)
        .where(Invoice.status == "ISSUED", balance > 0).order_by(Invoice.issue_date, Invoice.id)).all()
    return _parties((r.customer_id, r.customer_name, {
        "id": r.id, "number": r.invoice_number, "date": r.issue_date, "due_date": r.due_date,
        "balance": Decimal(r.balance).quantize(Decimal("0.01"))}) for r in rows)


def _unpaid_bills(db: Session) -> list[_Party]:
    balance = payables_service.balance_expression()
    rows = db.execute(
        select(SupplierBill.id, SupplierBill.bill_number, SupplierBill.supplier_invoice_no, SupplierBill.bill_date,
               SupplierBill.due_date, balance.label("balance"), SupplierBill.supplier_id, Supplier.supplier_name)
        .join(Supplier, Supplier.id == SupplierBill.supplier_id)
        .where(SupplierBill.status == "ISSUED", balance > 0).order_by(SupplierBill.bill_date, SupplierBill.id)).all()
    return _parties((r.supplier_id, r.supplier_name, {
        "id": r.id, "number": r.bill_number, "other_number": r.supplier_invoice_no, "date": r.bill_date,
        "due_date": r.due_date, "balance": Decimal(r.balance).quantize(Decimal("0.01"))}) for r in rows)


def _billing_notes(db: Session, parties: list[_Party]) -> list[tuple[str, _Party, list[dict]]]:
    """Issued billing notes with what is still unpaid on them."""
    unpaid = {d["id"]: (party, d) for party in parties for d in party.documents}
    if not unpaid:
        return []
    notes: dict[str, list[int]] = defaultdict(list)
    for number, invoice_id in db.execute(
            select(BillingNote.billing_number, BillingNoteItem.invoice_id)
            .join(BillingNoteItem, BillingNoteItem.billing_note_id == BillingNote.id)
            .where(BillingNote.status == "ISSUED", BillingNoteItem.invoice_id.in_(list(unpaid)))
            .order_by(BillingNote.id, BillingNoteItem.line_no)):
        notes[number].append(invoice_id)
    return [(number, unpaid[ids[0]][0], [unpaid[i][1] for i in ids]) for number, ids in notes.items()]


def _unpaid_by_amount(db: Session, direction: str) -> dict[Decimal, list[dict]]:
    kind = "INVOICES" if direction == "IN" else "BILLS"
    parties = _unpaid_invoices(db) if direction == "IN" else _unpaid_bills(db)
    groups = [(number, party, documents) for number, party, documents in
              (_billing_notes(db, parties) if direction == "IN" else [])]
    groups += [(None, party, [document]) for party in parties for document in party.documents]
    groups += [(None, party, party.documents) for party in parties if len(party.documents) > 1]
    out: dict[Decimal, list[dict]] = defaultdict(list)
    seen = set()
    for number, party, documents in groups:
        same = (party.id, tuple(sorted(d["id"] for d in documents)))
        if same in seen:  # a billing note that lists everything the customer owes
            continue
        seen.add(same)
        amount = sum((d["balance"] for d in documents), Decimal("0.00"))
        out[amount].append({"kind": kind, "number": number, "party_id": party.id, "party_name": party.name,
                            "amount": amount, "date": None, "documents": documents})
    return out


def _recorded_by_amount(db: Session, direction: str, amounts: set[Decimal], first: date,
                        last: date) -> dict[Decimal, list[dict]]:
    model, number, day, party, kind = (
        (PaymentReceipt, PaymentReceipt.receipt_number, PaymentReceipt.received_date, Customer, "RECEIPT")
        if direction == "IN" else
        (PaymentVoucher, PaymentVoucher.voucher_number, PaymentVoucher.paid_date, Supplier, "VOUCHER"))
    name = Customer.customer_name if party is Customer else Supplier.supplier_name
    party_id = model.customer_id if party is Customer else model.supplier_id
    out: dict[Decimal, list[dict]] = defaultdict(list)
    for row in db.execute(
            select(model.id, number.label("number"), day.label("day"), model.amount_total, model.reference,
                   party_id.label("party_id"), name.label("name"))
            .join(party, party.id == party_id)
            .where(model.status == "ISSUED", model.method != "CASH", model.amount_total.in_(amounts),
                   day.between(first - timedelta(days=NEAR_DAYS), last + timedelta(days=NEAR_DAYS)),
                   not_matched(model.id)).order_by(model.id)):
        out[row.amount_total].append({
            "kind": kind, "id": row.id, "number": row.number, "party_id": row.party_id, "party_name": row.name,
            "amount": row.amount_total, "date": row.day, "reference": row.reference, "documents": []})
    return out


def _entries(db: Session, transaction: BankTransaction, account_id: int | None) -> list[dict]:
    rows = db.execute(
        select(JournalEntry.id, JournalEntry.entry_number, JournalEntry.entry_date, JournalEntry.description)
        .where(JournalEntry.source_type == MANUAL, in_effect(),
               JournalEntry.entry_date.between(transaction.day - timedelta(days=NEAR_DAYS),
                                               transaction.day + timedelta(days=NEAR_DAYS)),
               money_line(transaction.direction, transaction.amount, account_id),
               not_matched(JournalEntry.id, transaction.bank_account_id))
        .order_by(JournalEntry.id).limit(20)).all()
    return [{"kind": "ENTRY", "id": r.id, "number": r.entry_number, "party_id": None, "party_name": r.description,
             "amount": transaction.amount, "date": r.entry_date, "documents": []} for r in rows]


def _near(transaction: BankTransaction, item: dict) -> bool:
    return abs((item["date"] - transaction.day).days) <= NEAR_DAYS


def _load(db: Session, transactions: list[BankTransaction], *, unpaid: bool) -> dict[str, _Pool]:
    pools = {}
    for direction in {t.direction for t in transactions}:
        rows = [t for t in transactions if t.direction == direction]
        pools[direction] = _Pool(
            recorded=_recorded_by_amount(db, direction, {t.amount for t in rows}, min(t.day for t in rows),
                                         max(t.day for t in rows)),
            unpaid=_unpaid_by_amount(db, direction) if unpaid else {})
    return pools


def suggest(db: Session, transactions: list[BankTransaction]) -> dict[int, tuple[list[dict], int]]:
    """Per open transaction: the most likely answers, best first, and how many there are."""
    transactions = [t for t in transactions if t.status == "OPEN"]
    pools = _load(db, transactions, unpaid=True)
    accounts = dict(db.execute(select(BankAccount.id, BankAccount.gl_account_id).where(
        BankAccount.id.in_({t.bank_account_id for t in transactions}))).all()) if transactions else {}
    out = {}
    for transaction in transactions:
        pool, text = pools[transaction.direction], fold(transaction.description)
        items = [i for i in pool.recorded.get(transaction.amount, []) if _near(transaction, i)]
        items += _entries(db, transaction, accounts[transaction.bank_account_id])
        items += pool.unpaid.get(transaction.amount, [])
        ranked = []
        for item in items:
            numbers = [item["number"], *(d["number"] for d in item["documents"]),
                       *(d.get("other_number") for d in item["documents"])]
            reasons = _reasons(text, transaction.day, numbers=numbers, dated=item["date"],
                               name=None if item["kind"] == "ENTRY" else item["party_name"])
            weight = sum(_WEIGHT[r] for r in reasons) + (_WEIGHT["RECORDED"] if "id" in item else 0)
            distance = abs((item["date"] - transaction.day).days) if item["date"] else NEAR_DAYS
            ranked.append((-weight, distance, len(ranked), {**item, "reasons": reasons}))
        ranked.sort(key=lambda r: r[:3])
        out[transaction.id] = ([item for *_, item in ranked[:MAX_SUGGESTIONS]], len(ranked))
    return out


def match_automatically(db: Session, user: User, bank_account_id: int) -> int:
    """Match what leaves nothing to choose; returns how many. Runs in the caller's transaction."""
    waiting = list(db.execute(select(BankTransaction).where(BankTransaction.status == "OPEN")
                              .order_by(BankTransaction.id)).scalars())
    pools = _load(db, waiting, unpaid=False)
    rivals: dict[tuple[str, Decimal], list[BankTransaction]] = defaultdict(list)
    for transaction in waiting:
        rivals[(transaction.direction, transaction.amount)].append(transaction)
    pairs = []
    for transaction in waiting:
        if transaction.bank_account_id != bank_account_id:
            continue
        same = [i for i in pools[transaction.direction].recorded.get(transaction.amount, [])
                if _near(transaction, i)]
        if len(same) != 1 or abs((same[0]["date"] - transaction.day).days) > AUTO_DAYS:
            continue
        if sum(_near(other, same[0]) for other in rivals[(transaction.direction, transaction.amount)]) != 1:
            continue
        pairs.append((transaction.direction, same[0]["id"], transaction.id))
    matched = 0
    # In document order, so two accounts matched at the same time wait for each other instead of locking up.
    for direction, document_id, transaction_id in sorted(pairs):
        model = PaymentReceipt if direction == "IN" else PaymentVoucher
        document = db.execute(select(model).where(model.id == document_id).with_for_update()
                              .execution_options(populate_existing=True)).scalar_one()
        transaction = lock_transaction(db, transaction_id)
        # Both may have changed since they were read above.
        free = db.execute(select(model.id).where(model.id == document_id, not_matched(model.id))).first()
        if document.status == "ISSUED" and transaction.status == "OPEN" and free:
            link(db, transaction, document, user, automatic=True)
            matched += 1
    return matched
