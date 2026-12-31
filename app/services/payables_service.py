"""F4b: supplier bills (BL-2026-0001), payment vouchers (PV-2026-0001) and AP aging.

Supplier bills record what we owe a supplier (their invoice):

    DRAFT --issue--> ISSUED --void--> VOID      (a DRAFT can be deleted)

- A bill belongs to one supplier. It may come from one purchase order: its
  lines then take received quantity of that PO's lines, and a PO line is
  never billed for more than was received (counting every non-void bill).
  Free lines (freight, services) need a product or a description. A line
  without a product can say which account it is a cost of (rent, electricity);
  without one the ledger's BILL_EXPENSE rule decides.
- grand_total = sum(lines) - discount_amount + vat_amount. The business is
  not VAT-registered, so supplier VAT is simply part of what we owe.
- The supplier's own invoice number is unique per supplier among non-void
  bills (partial unique index), so the same paper is not entered twice.
- Issuing allocates the number, sets bill_date (the supplier's invoice date,
  else today) and due_date = bill_date + credit_days, and freezes the
  supplier snapshot. Limits are re-checked under the PO row lock.
- Balance = grand_total - ISSUED payment voucher allocations (cash + WHT).
  A bill with an ISSUED voucher can't be voided (void the voucher first).

Payment vouchers mirror F3 receipts: issued when recorded, one supplier,
several of that supplier's ISSUED bills, each at most its balance, optional
withheld tax per bill, idempotent ``client_request_id``, void with a reason.
Locks: supplier row, then bills in id order (void: bills, then voucher).

AP aging groups the balance of every ISSUED bill with money left by days
past its due date: not yet due, 1-30, 31-60, 61-90, over 90.
"""
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO

from fastapi import status
from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.document_numbers import allocate_number
from app.core.exceptions import AppException
from app.core.money import round_money
from app.core.pagination import ListParams, paginate, paginated_body, phase8_json, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AuditLog,
    DocumentAttachment,
    GlAccount,
    GlPostingRule,
    PaymentVoucher,
    PaymentVoucherAllocation,
    Product,
    PurchaseOrder,
    PurchaseOrderItem,
    Supplier,
    SupplierBill,
    SupplierBillItem,
    User,
)
from app.repositories.attachment_repository import attachment_counts
from app.schemas.payables_schema import PaymentVoucherInput, SupplierBillInput
from app.services import bank_links, gl_document_posting, gl_rules, product_unit_service, quotation_service

BILL_DOC = "BL"
VOUCHER_DOC = "PV"
ZERO = Decimal("0.00")
QTY = Decimal("0.001")
DEFAULT_CREDIT_DAYS = 30
BILLABLE_PO_STATUSES = {"PARTIALLY_RECEIVED", "RECEIVED"}
AGING_BUCKETS = ("not_due", "days_1_30", "days_31_60", "days_61_90", "days_over_90")


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _invalid(message: str):
    _error(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


def _today() -> date:
    return batch_eligibility.business_today()


def _audit(db: Session, table: str, record_id: int, label: str, state: str, user: User,
           action: str, detail: str = "") -> None:
    db.add(AuditLog(username=user.username, action=action, table_name=table, record_id=record_id,
                    description=f"{label}: {state}. {detail}".strip()))


def _lock(db: Session, model, record_id: int, kind: str):
    row = db.execute(select(model).where(model.id == record_id).with_for_update()).scalar_one_or_none()
    if row is None:
        _error(f"{kind} not found", status.HTTP_404_NOT_FOUND)
    return row


def supplier_snapshot(supplier: Supplier) -> dict:
    return {
        "name": supplier.supplier_name,
        "tax_id": supplier.tax_id,
        "branch_code": supplier.branch_code,
        "address": supplier.address,
        "phone": supplier.phone,
        "email": supplier.email,
        "contact_name": supplier.contact_name,
    }


def _supplier_name(db: Session, supplier_id: int) -> str | None:
    return db.execute(select(Supplier.supplier_name).where(Supplier.id == supplier_id)).scalar_one_or_none()


def _account_names(db: Session, account_ids) -> dict[int, dict]:
    return {a.id: {"id": a.id, "code": a.code, "name_th": a.name_th, "name_en": a.name_en,
                   "account_type": a.account_type}
            for a in db.execute(select(GlAccount).where(GlAccount.id.in_(list(account_ids)))).scalars()}


def _bill_label(bill: SupplierBill) -> str:
    return bill.bill_number or f"draft #{bill.id}"


# ================================================================ balances


def _paid_query():
    """Sum of ISSUED voucher allocations (cash + withheld tax); add a WHERE on the bill."""
    return (
        select(func.coalesce(func.sum(PaymentVoucherAllocation.amount + PaymentVoucherAllocation.wht_amount), 0))
        .join(PaymentVoucher, PaymentVoucher.id == PaymentVoucherAllocation.payment_voucher_id)
        .where(PaymentVoucher.status == "ISSUED")
    )


def bill_paid(db: Session, bill_id: int) -> Decimal:
    return Decimal(db.execute(_paid_query().where(PaymentVoucherAllocation.supplier_bill_id == bill_id))
                   .scalar_one()).quantize(ZERO)


def balance_expression():
    paid = (_paid_query().where(PaymentVoucherAllocation.supplier_bill_id == SupplierBill.id)
            .correlate(SupplierBill).scalar_subquery())
    return SupplierBill.grand_total - paid


def _payment_status(bill: SupplierBill, paid: Decimal, balance: Decimal) -> str | None:
    if bill.status != "ISSUED":
        return None
    if balance <= 0:
        return "PAID"
    return "PARTIAL" if paid > 0 else "UNPAID"


def _is_overdue(bill: SupplierBill, today: date, balance: Decimal) -> bool:
    return bill.status == "ISSUED" and balance > 0 and bill.due_date is not None and bill.due_date < today


# ================================================================ bills


def _bill_summary(bill: SupplierBill, supplier_name: str | None, po_number: str | None, paid: Decimal,
                  today: date) -> dict:
    balance = bill.grand_total - paid
    return {
        "id": bill.id,
        "bill_number": bill.bill_number,
        "status": bill.status,
        "is_overdue": _is_overdue(bill, today, balance),
        "payment_status": _payment_status(bill, paid, balance),
        "supplier_id": bill.supplier_id,
        "supplier_name": (bill.supplier_snapshot or {}).get("name") or supplier_name,
        "purchase_order_id": bill.purchase_order_id,
        "po_number": po_number,
        "supplier_invoice_no": bill.supplier_invoice_no,
        "supplier_invoice_date": bill.supplier_invoice_date,
        "bill_date": bill.bill_date,
        "due_date": bill.due_date,
        "credit_days": bill.credit_days,
        "vat_amount": bill.vat_amount,
        "grand_total": bill.grand_total,
        "paid_total": paid,
        "balance": balance,
        "created_at": bill.created_at,
        "updated_at": bill.updated_at,
    }


def _po_number(db: Session, po_id: int | None) -> str | None:
    if po_id is None:
        return None
    return db.execute(select(PurchaseOrder.po_number).where(PurchaseOrder.id == po_id)).scalar_one_or_none()


def bill_detail(db: Session, bill: SupplierBill) -> dict:
    vouchers = db.execute(
        select(PaymentVoucher, PaymentVoucherAllocation)
        .join(PaymentVoucherAllocation, PaymentVoucherAllocation.payment_voucher_id == PaymentVoucher.id)
        .where(PaymentVoucherAllocation.supplier_bill_id == bill.id)
        .order_by(PaymentVoucher.id)
    ).all()
    paid = sum((a.amount + a.wht_amount for v, a in vouchers if v.status == "ISSUED"), ZERO)
    accounts = _account_names(db, {i.expense_account_id for i in bill.items if i.expense_account_id})
    return phase8_json({
        **_bill_summary(bill, _supplier_name(db, bill.supplier_id), _po_number(db, bill.purchase_order_id), paid,
                        _today()),
        "notes": bill.notes,
        "supplier_snapshot": bill.supplier_snapshot,
        "subtotal": bill.subtotal,
        "discount_amount": bill.discount_amount,
        "void_reason": bill.void_reason,
        "issued_at": bill.issued_at,
        "voided_at": bill.voided_at,
        "items": [
            {"id": i.id, "line_no": i.line_no, "purchase_order_item_id": i.purchase_order_item_id,
             "product_id": i.product_id, "expense_account": accounts.get(i.expense_account_id),
             "description": i.description, "quantity": i.quantity, "unit_price": i.unit_price,
             "line_total": i.line_total, **product_unit_service.unit_of(i)}
            for i in bill.items
        ],
        "payments": [
            {"id": v.id, "voucher_number": v.voucher_number, "status": v.status, "paid_date": v.paid_date,
             "method": v.method, "amount": a.amount, "wht_amount": a.wht_amount}
            for v, a in vouchers
        ],
    })


def get_bill_service(db: Session, bill_id: int) -> dict:
    bill = db.get(SupplierBill, bill_id)
    if bill is None:
        _error("Supplier bill not found", status.HTTP_404_NOT_FOUND)
    return bill_detail(db, bill)


def list_bills_service(db: Session, params: ListParams, supplier_id: int | None = None,
                       purchase_order_id: int | None = None, payment: str | None = None) -> dict:
    """``payment``: "open" (ISSUED with a balance left) or "paid". Status OVERDUE is accepted."""
    query = db.query(SupplierBill)
    today = _today()
    balance = balance_expression()
    if params.status:
        wanted = params.status.upper()
        if wanted == "OVERDUE":
            query = query.filter(SupplierBill.status == "ISSUED", SupplierBill.due_date < today, balance > 0)
        else:
            query = query.filter(SupplierBill.status == wanted)
    if payment == "open":
        query = query.filter(SupplierBill.status == "ISSUED", balance > 0)
    elif payment == "paid":
        query = query.filter(SupplierBill.status == "ISSUED", balance <= 0)
    if supplier_id:
        query = query.filter(SupplierBill.supplier_id == supplier_id)
    if purchase_order_id:
        query = query.filter(SupplierBill.purchase_order_id == purchase_order_id)
    if params.search:
        pattern = f"%{params.search}%"
        query = query.filter(or_(
            SupplierBill.bill_number.ilike(pattern),
            SupplierBill.supplier_invoice_no.ilike(pattern),
            SupplierBill.supplier_id.in_(select(Supplier.id).where(Supplier.supplier_name.ilike(pattern))),
            SupplierBill.purchase_order_id.in_(select(PurchaseOrder.id).where(PurchaseOrder.po_number.ilike(pattern))),
        ))
    ordering = resolve_ordering(params, {
        "id": SupplierBill.id,
        "created_at": SupplierBill.created_at,
        "bill_date": SupplierBill.bill_date,
        "due_date": SupplierBill.due_date,
        "bill_number": SupplierBill.bill_number,
        "grand_total": SupplierBill.grand_total,
        "status": SupplierBill.status,
    }, "created_at", SupplierBill.id)
    items, total = paginate(query, params, ordering)
    supplier_ids = {b.supplier_id for b in items}
    po_ids = {b.purchase_order_id for b in items if b.purchase_order_id}
    bill_ids = [b.id for b in items]
    names = dict(db.execute(select(Supplier.id, Supplier.supplier_name)
                            .where(Supplier.id.in_(supplier_ids))).all()) if supplier_ids else {}
    numbers = dict(db.execute(select(PurchaseOrder.id, PurchaseOrder.po_number)
                              .where(PurchaseOrder.id.in_(po_ids))).all()) if po_ids else {}
    paid = dict(db.execute(
        select(PaymentVoucherAllocation.supplier_bill_id,
               func.sum(PaymentVoucherAllocation.amount + PaymentVoucherAllocation.wht_amount))
        .join(PaymentVoucher, PaymentVoucher.id == PaymentVoucherAllocation.payment_voucher_id)
        .where(PaymentVoucherAllocation.supplier_bill_id.in_(bill_ids), PaymentVoucher.status == "ISSUED")
        .group_by(PaymentVoucherAllocation.supplier_bill_id)
    ).all()) if bill_ids else {}
    files = attachment_counts(db, DocumentAttachment.supplier_bill_id, bill_ids)
    rows = [{**_bill_summary(b, names.get(b.supplier_id), numbers.get(b.purchase_order_id),
                             Decimal(paid.get(b.id, ZERO)).quantize(ZERO), today),
             "attachment_count": files.get(b.id, 0)} for b in items]
    return paginated_body(rows, total, params, "Supplier bills retrieved")


def _billed_quantities(db: Session, po_item_ids, exclude_bill_id: int | None = None) -> dict[int, Decimal]:
    """Quantity per PO line already on non-void bills (drafts included, so two drafts can't both take it)."""
    ids = list(po_item_ids)
    if not ids:
        return {}
    query = (
        select(SupplierBillItem.purchase_order_item_id, func.sum(SupplierBillItem.quantity))
        .join(SupplierBill, SupplierBill.id == SupplierBillItem.supplier_bill_id)
        .where(SupplierBillItem.purchase_order_item_id.in_(ids), SupplierBill.status != "VOID")
        .group_by(SupplierBillItem.purchase_order_item_id)
    )
    if exclude_bill_id is not None:
        query = query.where(SupplierBill.id != exclude_bill_id)
    return {item_id: Decimal(qty) for item_id, qty in db.execute(query).all()}


def po_lines_service(db: Session, purchase_order_id: int, exclude_bill_id: int | None = None) -> dict:
    """Received lines of a PO with the quantity still to bill, to prefill a bill."""
    po = db.get(PurchaseOrder, purchase_order_id)
    if po is None:
        _error("Purchase order not found", status.HTTP_404_NOT_FOUND)
    items = db.execute(select(PurchaseOrderItem).where(PurchaseOrderItem.po_id == po.id)
                       .order_by(PurchaseOrderItem.id)).scalars().all()
    products = {p.id: p for p in db.execute(select(Product).where(
        Product.id.in_({i.product_id for i in items}))).scalars()} if items else {}
    billed = _billed_quantities(db, (i.id for i in items), exclude_bill_id)
    supplier = db.get(Supplier, po.supplier_id) if po.supplier_id else None
    lines = []
    for item in items:
        done = billed.get(item.id, Decimal("0"))
        product = products.get(item.product_id)
        lines.append({
            "purchase_order_item_id": item.id,
            "product_id": item.product_id,
            "sku": product.sku if product else None,
            "description": product.product_name if product else f"#{item.product_id}",
            "ordered_quantity": Decimal(item.quantity).quantize(QTY),
            "received_quantity": Decimal(item.received_quantity).quantize(QTY),
            "billed_quantity": done.quantize(QTY),
            "billable_quantity": max(Decimal(item.received_quantity) - done, Decimal("0")).quantize(QTY),
            "unit_price": Decimal(item.unit_price).quantize(ZERO),
            **product_unit_service.unit_of(item),
        })
    return phase8_json({
        "purchase_order_id": po.id, "po_number": po.po_number, "status": po.status,
        "supplier_id": po.supplier_id, "supplier_name": supplier.supplier_name if supplier else None,
        "credit_term_days": supplier.credit_term_days if supplier else None, "lines": lines,
    })


def billable_pos_service(db: Session, supplier_id: int) -> dict:
    """Received purchase orders of a supplier that still have received quantity to bill."""
    pos = db.execute(select(PurchaseOrder).where(
        PurchaseOrder.supplier_id == supplier_id, PurchaseOrder.status.in_(BILLABLE_PO_STATUSES))
        .order_by(PurchaseOrder.id.desc()).limit(200)).scalars().all()
    if not pos:
        return phase8_json({"items": []})
    items = db.execute(select(PurchaseOrderItem).where(PurchaseOrderItem.po_id.in_([p.id for p in pos]))).scalars().all()
    billed = _billed_quantities(db, (i.id for i in items))
    left: dict[int, Decimal] = {}
    for item in items:
        rest = Decimal(item.received_quantity) - billed.get(item.id, Decimal("0"))
        if rest > 0:
            left[item.po_id] = left.get(item.po_id, Decimal("0")) + rest * Decimal(item.unit_price) / item.unit_factor
    return phase8_json({"items": [
        {"id": p.id, "po_number": p.po_number, "status": p.status, "created_at": p.created_at,
         "billable_amount": round_money(left[p.id])}
        for p in pos if p.id in left
    ]})


def _expense_accounts():
    """Accounts a free line can name: in use, not a group, not money, and not kept by another posting rule
    (stock, VAT, receivables ... are booked by their own documents). Wages stay a choice: a bill from an
    agency for its workers is one."""
    kept = select(GlPostingRule.account_id).where(GlPostingRule.role.not_in(("BILL_EXPENSE", "WAGES", "WAGES_SSO_COST")))
    return select(GlAccount).where(
        GlAccount.is_active, GlAccount.is_group.is_(False), GlAccount.is_money.is_(False),
        GlAccount.account_type.in_(gl_rules.ROLE_BY_KEY["BILL_EXPENSE"].types), GlAccount.id.not_in(kept))


def expense_accounts_service(db: Session, supplier_id: int | None = None) -> dict:
    """The choices for a free line, the account used when none is chosen, and the one this supplier's
    latest bill used (the same landlord is rent every month)."""
    ids = list(db.execute(_expense_accounts().with_only_columns(GlAccount.id)).scalars())
    names = _account_names(db, ids)
    last = db.execute(
        select(SupplierBillItem.expense_account_id)
        .join(SupplierBill, SupplierBill.id == SupplierBillItem.supplier_bill_id)
        .where(SupplierBill.supplier_id == supplier_id, SupplierBill.status != "VOID",
               SupplierBillItem.expense_account_id.is_not(None))
        .order_by(SupplierBill.id.desc(), SupplierBillItem.line_no).limit(1)).scalar_one_or_none()
    default = gl_rules.accounts_by_role(db).get("BILL_EXPENSE")
    return {
        "items": sorted(names.values(), key=lambda a: (a["account_type"] != "EXPENSE", a["code"])),
        "default_account": _account_names(db, [default]).get(default) if default else None,
        "last_used_id": last if last in names else None,
    }


def _check_expense_accounts(db: Session, items) -> None:
    """Every account the lines name can still be used. FOR SHARE: it stays so until this is saved."""
    wanted = {i.expense_account_id for i in items if i.expense_account_id}
    if not wanted:
        return
    usable = set(db.execute(_expense_accounts().with_only_columns(GlAccount.id).where(GlAccount.id.in_(wanted))
                            .with_for_update(read=True, of=GlAccount)).scalars())
    for number, item in enumerate(items, start=1):
        if item.expense_account_id and item.expense_account_id not in usable:
            _invalid(f"Line {number}: this expense account can't be used; choose another one")


def _check_po_lines(db: Session, bill_id: int | None, supplier: Supplier, po: PurchaseOrder | None,
                    data: SupplierBillInput) -> dict[int, PurchaseOrderItem]:
    if po is None:
        return {}
    if po.supplier_id != supplier.id:
        _invalid(f"Purchase order {po.po_number} belongs to another supplier")
    if po.status not in BILLABLE_PO_STATUSES:
        _invalid(f"Purchase order {po.po_number} is {po.status}; only received goods can be billed")
    wanted = {line.purchase_order_item_id for line in data.items if line.purchase_order_item_id}
    po_items = {i.id: i for i in db.execute(select(PurchaseOrderItem).where(
        PurchaseOrderItem.po_id == po.id)).scalars()}
    stray = wanted - set(po_items)
    if stray:
        _invalid(f"Purchase order line {min(stray)} is not on {po.po_number}")
    billed = _billed_quantities(db, wanted, bill_id)
    for line in data.items:
        if line.purchase_order_item_id is None:
            continue
        item = po_items[line.purchase_order_item_id]
        left = Decimal(item.received_quantity) - billed.get(item.id, Decimal("0"))
        if line.quantity > left:
            _invalid(f"Purchase order line {item.id}: {line.quantity} is more than the {left.quantize(QTY)} "
                     "received and not yet billed")
    return po_items


def _check_duplicate(db: Session, bill_id: int | None, supplier_id: int, number: str | None) -> None:
    if not number:
        return
    query = select(SupplierBill.id, SupplierBill.bill_number).where(
        SupplierBill.supplier_id == supplier_id, SupplierBill.supplier_invoice_no == number,
        SupplierBill.status != "VOID")
    if bill_id is not None:
        query = query.where(SupplierBill.id != bill_id)
    other = db.execute(query).first()
    if other is not None:
        _error(f"Supplier invoice {number} is already recorded ({other.bill_number or f'draft #{other.id}'})")


def _fill_bill(db: Session, bill: SupplierBill, supplier: Supplier, po: PurchaseOrder | None,
               data: SupplierBillInput) -> None:
    po_items = _check_po_lines(db, bill.id, supplier, po, data)
    _check_duplicate(db, bill.id, supplier.id, data.supplier_invoice_no)
    _check_expense_accounts(db, data.items)
    if data.supplier_invoice_date and data.supplier_invoice_date > _today():
        _invalid("The supplier's invoice date can't be in the future")
    product_ids = {line.product_id for line in data.items if line.product_id} | {
        po_items[line.purchase_order_item_id].product_id for line in data.items if line.purchase_order_item_id}
    products = {p.id: p for p in db.execute(select(Product).where(Product.id.in_(product_ids))).scalars()} \
        if product_ids else {}
    missing = {line.product_id for line in data.items if line.product_id} - set(products)
    if missing:
        _error(f"Product {min(missing)} not found", status.HTTP_404_NOT_FOUND)
    bill.items.clear()
    db.flush()
    subtotal = ZERO
    for number, line in enumerate(data.items, start=1):
        product_id = line.product_id
        if line.purchase_order_item_id:
            product_id = po_items[line.purchase_order_item_id].product_id
        product = products.get(product_id)
        description = line.description or (product.product_name if product else None) or "-"
        # billed in the unit it was ordered in
        if line.purchase_order_item_id:
            unit = product_unit_service.unit_of(po_items[line.purchase_order_item_id])
        elif product is not None:
            unit = product_unit_service.line_unit(product, line.unit_id, line.unit_factor)
        else:
            unit = {"unit_factor": product_unit_service.ONE}
        total = round_money(line.quantity * line.unit_price / unit["unit_factor"])
        bill.items.append(SupplierBillItem(
            line_no=number, purchase_order_item_id=line.purchase_order_item_id, product_id=product_id,
            expense_account_id=line.expense_account_id, description=description[:300], quantity=line.quantity, unit_price=line.unit_price,
            line_total=total, **unit))
        subtotal += total
    if data.discount_amount > subtotal:
        _invalid("The discount is larger than the bill's lines")
    bill.supplier_id = supplier.id
    bill.purchase_order_id = po.id if po else None
    bill.supplier_invoice_no = data.supplier_invoice_no
    bill.supplier_invoice_date = data.supplier_invoice_date
    bill.credit_days = (data.credit_days if data.credit_days is not None
                        else supplier.credit_term_days if supplier.credit_term_days is not None
                        else DEFAULT_CREDIT_DAYS)
    bill.notes = (data.notes or "").strip() or None
    bill.subtotal = subtotal
    bill.discount_amount = data.discount_amount
    bill.vat_amount = data.vat_amount
    bill.grand_total = subtotal - data.discount_amount + data.vat_amount
    bill.updated_at = func.now()


def _load_parties(db: Session, data: SupplierBillInput) -> tuple[Supplier, PurchaseOrder | None]:
    """Lock order: purchase order (if any), then supplier."""
    po = _lock(db, PurchaseOrder, data.purchase_order_id, "Purchase order") if data.purchase_order_id else None
    supplier = _lock(db, Supplier, data.supplier_id, "Supplier")
    return supplier, po


def create_bill_service(db: Session, data: SupplierBillInput, user: User) -> dict:
    with UnitOfWork(db):
        supplier, po = _load_parties(db, data)
        bill = SupplierBill(status="DRAFT", supplier_id=supplier.id, credit_days=DEFAULT_CREDIT_DAYS,
                            created_by_user_id=user.id)
        db.add(bill)
        db.flush()
        _fill_bill(db, bill, supplier, po, data)
        _audit(db, "supplier_bills", bill.id, _bill_label(bill), bill.status, user, "CREATE_SUPPLIER_BILL",
               f"Supplier {supplier.supplier_name}; total {bill.grand_total}")
    db.refresh(bill)
    return bill_detail(db, bill)


def _require_draft(bill: SupplierBill) -> None:
    if bill.status != "DRAFT":
        _error(f"Supplier bill is {bill.status}; only a draft can be changed")


def update_bill_service(db: Session, bill_id: int, data: SupplierBillInput, user: User) -> dict:
    with UnitOfWork(db):
        supplier, po = _load_parties(db, data)
        bill = _lock(db, SupplierBill, bill_id, "Supplier bill")
        _require_draft(bill)
        _fill_bill(db, bill, supplier, po, data)
        _audit(db, "supplier_bills", bill.id, _bill_label(bill), bill.status, user, "UPDATE_SUPPLIER_BILL",
               f"Total {bill.grand_total}")
    db.refresh(bill)
    return bill_detail(db, bill)


def delete_bill_service(db: Session, bill_id: int, user: User) -> dict:
    with UnitOfWork(db):
        bill = _lock(db, SupplierBill, bill_id, "Supplier bill")
        _require_draft(bill)
        files = attachment_counts(db, DocumentAttachment.supplier_bill_id, [bill.id]).get(bill.id, 0)
        _audit(db, "supplier_bills", bill.id, _bill_label(bill), "DELETED", user, "DELETE_SUPPLIER_BILL",
               f"{files} attached file(s) removed with it" if files else "")
        db.delete(bill)
    return {"id": bill_id, "deleted": True}


def issue_bill_service(db: Session, bill_id: int, user: User) -> dict:
    with UnitOfWork(db):
        peek = db.get(SupplierBill, bill_id)
        if peek is None:
            _error("Supplier bill not found", status.HTTP_404_NOT_FOUND)
        po = _lock(db, PurchaseOrder, peek.purchase_order_id, "Purchase order") if peek.purchase_order_id else None
        supplier = _lock(db, Supplier, peek.supplier_id, "Supplier")
        bill = _lock(db, SupplierBill, bill_id, "Supplier bill")
        _require_draft(bill)
        if not bill.items:
            _error("A bill needs at least one line before it is issued")
        # Re-check the PO limits and the duplicate number under the locks.
        if po is not None:
            billed = _billed_quantities(db, (i.purchase_order_item_id for i in bill.items
                                             if i.purchase_order_item_id), bill.id)
            for item in bill.items:
                if item.purchase_order_item_id is None:
                    continue
                po_item = db.get(PurchaseOrderItem, item.purchase_order_item_id)
                left = Decimal(po_item.received_quantity) - billed.get(po_item.id, Decimal("0"))
                if item.quantity > left:
                    _error(f"Purchase order line {po_item.id}: only {left.quantize(QTY)} is left to bill")
        _check_duplicate(db, bill.id, supplier.id, bill.supplier_invoice_no)
        _check_expense_accounts(db, bill.items)
        today = _today()
        bill.bill_date = bill.supplier_invoice_date or today
        bill.due_date = bill.bill_date + timedelta(days=bill.credit_days)
        bill.bill_number = allocate_number(db, BILL_DOC, today)
        bill.status = "ISSUED"
        bill.supplier_snapshot = supplier_snapshot(supplier)
        bill.issued_at = func.now()
        bill.issued_by_user_id = user.id
        bill.updated_at = func.now()
        _audit(db, "supplier_bills", bill.id, bill.bill_number, bill.status, user, "ISSUE_SUPPLIER_BILL",
               f"Total {bill.grand_total}; due {bill.due_date}")
        gl_document_posting.document_recorded(db, "SUPPLIER_BILL", bill.id, user)
    db.refresh(bill)
    return bill_detail(db, bill)


def void_bill_service(db: Session, bill_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        bill = _lock(db, SupplierBill, bill_id, "Supplier bill")
        if bill.status != "ISSUED":
            _error(f"Supplier bill is {bill.status}; only an issued bill can be voided")
        if bill_paid(db, bill.id) > 0:
            _error("This bill has an issued payment voucher. Void the voucher first.")
        bill.status = "VOID"
        bill.void_reason = reason
        bill.voided_at = func.now()
        bill.voided_by_user_id = user.id
        bill.updated_at = func.now()
        _audit(db, "supplier_bills", bill.id, bill.bill_number, bill.status, user, "VOID_SUPPLIER_BILL",
               f"Reason: {reason}")
        gl_document_posting.document_voided(db, "SUPPLIER_BILL", bill.id, reason, user)
    db.refresh(bill)
    return bill_detail(db, bill)


# ================================================================ payment vouchers


def _voucher_summary(voucher: PaymentVoucher, supplier_name: str | None) -> dict:
    return {
        "id": voucher.id,
        "voucher_number": voucher.voucher_number,
        "status": voucher.status,
        "supplier_id": voucher.supplier_id,
        "supplier_name": (voucher.supplier_snapshot or {}).get("name") or supplier_name,
        "paid_date": voucher.paid_date,
        "method": voucher.method,
        "reference": voucher.reference,
        "amount_total": voucher.amount_total,
        "wht_total": voucher.wht_total,
        "settled_total": voucher.settled_total,
        "created_at": voucher.created_at,
    }


def voucher_detail(db: Session, voucher: PaymentVoucher) -> dict:
    ids = [a.supplier_bill_id for a in voucher.allocations]
    bills = {b.id: b for b in db.execute(select(SupplierBill).where(SupplierBill.id.in_(ids))).scalars()} \
        if ids else {}
    return phase8_json({
        **_voucher_summary(voucher, _supplier_name(db, voucher.supplier_id)),
        "notes": voucher.notes,
        "supplier_snapshot": voucher.supplier_snapshot,
        "seller_snapshot": voucher.seller_snapshot,
        "void_reason": voucher.void_reason,
        "voided_at": voucher.voided_at,
        "allocations": [
            {
                "id": a.id,
                "line_no": a.line_no,
                "supplier_bill_id": a.supplier_bill_id,
                "bill_number": bills[a.supplier_bill_id].bill_number if a.supplier_bill_id in bills else None,
                "supplier_invoice_no": bills[a.supplier_bill_id].supplier_invoice_no
                if a.supplier_bill_id in bills else None,
                "bill_total": bills[a.supplier_bill_id].grand_total if a.supplier_bill_id in bills else None,
                "amount": a.amount,
                "wht_amount": a.wht_amount,
                "wht_certificate_no": a.wht_certificate_no,
            }
            for a in voucher.allocations
        ],
    })


def get_voucher_service(db: Session, voucher_id: int) -> dict:
    voucher = db.get(PaymentVoucher, voucher_id)
    if voucher is None:
        _error("Payment voucher not found", status.HTTP_404_NOT_FOUND)
    return voucher_detail(db, voucher)


def list_vouchers_service(db: Session, params: ListParams, supplier_id: int | None = None,
                          bill_id: int | None = None) -> dict:
    query = db.query(PaymentVoucher)
    if params.status:
        query = query.filter(PaymentVoucher.status == params.status.upper())
    if supplier_id:
        query = query.filter(PaymentVoucher.supplier_id == supplier_id)
    if bill_id:
        query = query.filter(PaymentVoucher.id.in_(
            select(PaymentVoucherAllocation.payment_voucher_id).where(PaymentVoucherAllocation.supplier_bill_id == bill_id)))
    if params.search:
        pattern = f"%{params.search}%"
        query = query.filter(or_(
            PaymentVoucher.voucher_number.ilike(pattern),
            PaymentVoucher.reference.ilike(pattern),
            PaymentVoucher.supplier_id.in_(select(Supplier.id).where(Supplier.supplier_name.ilike(pattern))),
            PaymentVoucher.id.in_(
                select(PaymentVoucherAllocation.payment_voucher_id)
                .join(SupplierBill, SupplierBill.id == PaymentVoucherAllocation.supplier_bill_id)
                .where(or_(SupplierBill.bill_number.ilike(pattern), SupplierBill.supplier_invoice_no.ilike(pattern)))),
        ))
    ordering = resolve_ordering(params, {
        "id": PaymentVoucher.id,
        "created_at": PaymentVoucher.created_at,
        "paid_date": PaymentVoucher.paid_date,
        "voucher_number": PaymentVoucher.voucher_number,
        "settled_total": PaymentVoucher.settled_total,
        "status": PaymentVoucher.status,
    }, "created_at", PaymentVoucher.id)
    items, total = paginate(query, params, ordering)
    supplier_ids = {v.supplier_id for v in items}
    names = dict(db.execute(select(Supplier.id, Supplier.supplier_name)
                            .where(Supplier.id.in_(supplier_ids))).all()) if supplier_ids else {}
    files = attachment_counts(db, DocumentAttachment.payment_voucher_id, [v.id for v in items])
    return paginated_body([{**_voucher_summary(v, names.get(v.supplier_id)), "attachment_count": files.get(v.id, 0)}
                           for v in items], total, params, "Payment vouchers retrieved")


def _lock_bills(db: Session, bill_ids) -> dict[int, SupplierBill]:
    ids = sorted(set(bill_ids))
    rows = db.execute(select(SupplierBill).where(SupplierBill.id.in_(ids)).order_by(SupplierBill.id)
                      .with_for_update()).scalars()
    found = {bill.id: bill for bill in rows}
    missing = [i for i in ids if i not in found]
    if missing:
        _error(f"Supplier bill {missing[0]} not found", status.HTTP_404_NOT_FOUND)
    return found


def create_voucher_service(db: Session, data: PaymentVoucherInput, user: User) -> dict:
    with UnitOfWork(db):
        supplier = _lock(db, Supplier, data.supplier_id, "Supplier")
        if data.client_request_id:
            existing = db.execute(select(PaymentVoucher).where(
                PaymentVoucher.client_request_id == data.client_request_id)).scalar_one_or_none()
            if existing is not None:
                if existing.supplier_id != supplier.id:
                    _error("This request id was already used for another supplier")
                return {**voucher_detail(db, existing), "voucher_created": False}
        today = _today()
        paid_date = data.paid_date or today
        if paid_date > today:
            _invalid("The payment date can't be in the future")
        bills = _lock_bills(db, (a.supplier_bill_id for a in data.allocations))
        voucher = PaymentVoucher(
            status="ISSUED", supplier_id=supplier.id, paid_date=paid_date, method=data.method,
            reference=data.reference, notes=(data.notes or "").strip() or None,
            client_request_id=data.client_request_id, created_by_user_id=user.id,
        )
        amount_total = wht_total = ZERO
        for number, line in enumerate(data.allocations, start=1):
            bill = bills[line.supplier_bill_id]
            label = _bill_label(bill)
            if bill.supplier_id != supplier.id:
                _invalid(f"Bill {label} belongs to another supplier")
            if bill.status != "ISSUED":
                _invalid(f"Bill {label} is {bill.status}; only issued bills can be paid")
            balance = bill.grand_total - bill_paid(db, bill.id)
            if balance <= 0:
                _invalid(f"Bill {label} is already fully paid")
            settled = line.amount + line.wht_amount
            if settled > balance:
                _invalid(f"Bill {label}: {settled} is more than the balance {balance}")
            voucher.allocations.append(PaymentVoucherAllocation(
                line_no=number, supplier_bill_id=bill.id, amount=line.amount, wht_amount=line.wht_amount,
                wht_certificate_no=line.wht_certificate_no))
            amount_total += line.amount
            wht_total += line.wht_amount
        voucher.amount_total = amount_total
        voucher.wht_total = wht_total
        voucher.settled_total = amount_total + wht_total
        voucher.voucher_number = allocate_number(db, VOUCHER_DOC, today)
        voucher.seller_snapshot = quotation_service._seller_snapshot(db)
        voucher.supplier_snapshot = supplier_snapshot(supplier)
        db.add(voucher)
        db.flush()
        numbers = ", ".join(bills[a.supplier_bill_id].bill_number for a in data.allocations)
        _audit(db, "payment_vouchers", voucher.id, voucher.voucher_number, voucher.status, user,
               "CREATE_PAYMENT_VOUCHER", f"Paid {voucher.amount_total}, WHT {voucher.wht_total}; bills {numbers}")
        bank_links.link_new_document(db, data.bank_transaction_id, voucher, user)
        gl_document_posting.document_recorded(db, "PAYMENT_VOUCHER", voucher.id, user)
    db.refresh(voucher)
    return {**voucher_detail(db, voucher), "voucher_created": True}


def void_voucher_service(db: Session, voucher_id: int, reason: str, user: User) -> dict:
    with UnitOfWork(db):
        peek = db.get(PaymentVoucher, voucher_id)
        if peek is None:
            _error("Payment voucher not found", status.HTTP_404_NOT_FOUND)
        _lock_bills(db, [a.supplier_bill_id for a in peek.allocations])
        voucher = _lock(db, PaymentVoucher, voucher_id, "Payment voucher")
        if voucher.status != "ISSUED":
            _error(f"Payment voucher is {voucher.status}; only an issued voucher can be voided")
        voucher.status = "VOID"
        voucher.void_reason = reason
        voucher.voided_at = func.now()
        voucher.voided_by_user_id = user.id
        _audit(db, "payment_vouchers", voucher.id, voucher.voucher_number, voucher.status, user,
               "VOID_PAYMENT_VOUCHER", f"Reason: {reason}")
        bank_links.release(db, voucher, user)
        gl_document_posting.document_voided(db, "PAYMENT_VOUCHER", voucher.id, reason, user)
    db.refresh(voucher)
    return voucher_detail(db, voucher)


# ================================================================ AP aging


def _bucket(days_past_due: int) -> str:
    if days_past_due <= 0:
        return "not_due"
    if days_past_due <= 30:
        return "days_1_30"
    if days_past_due <= 60:
        return "days_31_60"
    if days_past_due <= 90:
        return "days_61_90"
    return "days_over_90"


def ap_aging_service(db: Session, as_of: date | None = None) -> dict:
    """What we still owe per supplier, by days past due on ``as_of`` (default today)."""
    as_of = as_of or _today()
    balance = balance_expression()
    rows = db.execute(
        select(SupplierBill.id, SupplierBill.supplier_id, SupplierBill.due_date, SupplierBill.supplier_snapshot,
               balance.label("balance"))
        .where(SupplierBill.status == "ISSUED", balance > 0)
    ).all()
    names = dict(db.execute(select(Supplier.id, Supplier.supplier_name)
                            .where(Supplier.id.in_({r.supplier_id for r in rows}))).all()) if rows else {}
    by_supplier: dict[int, dict] = {}
    for row in rows:
        entry = by_supplier.setdefault(row.supplier_id, {
            "supplier_id": row.supplier_id,
            "supplier_name": (row.supplier_snapshot or {}).get("name") or names.get(row.supplier_id),
            **{bucket: ZERO for bucket in AGING_BUCKETS},
            "total": ZERO,
            "bill_count": 0,
            "oldest_due_date": None,
        })
        days = (as_of - row.due_date).days if row.due_date else 0
        amount = Decimal(row.balance).quantize(ZERO)
        entry[_bucket(days)] += amount
        entry["total"] += amount
        entry["bill_count"] += 1
        if row.due_date and (entry["oldest_due_date"] is None or row.due_date < entry["oldest_due_date"]):
            entry["oldest_due_date"] = row.due_date
    suppliers = sorted(by_supplier.values(), key=lambda e: (-e["total"], e["supplier_name"] or ""))
    totals = {bucket: sum((s[bucket] for s in suppliers), ZERO) for bucket in (*AGING_BUCKETS, "total")}
    totals["bill_count"] = sum(s["bill_count"] for s in suppliers)
    return phase8_json({"as_of": as_of, "buckets": list(AGING_BUCKETS), "rows": suppliers, "totals": totals})


_AGING_HEADERS = {
    "en": ["Supplier", "Bills", "Not yet due", "1-30 days", "31-60 days", "61-90 days", "Over 90 days", "Total"],
    "th": ["ผู้จำหน่าย", "จำนวนบิล", "ยังไม่ถึงกำหนด", "1-30 วัน", "31-60 วัน", "61-90 วัน", "เกิน 90 วัน", "รวม"],
}


def ap_aging_xlsx(db: Session, as_of: date | None, lang: str) -> bytes:
    report = ap_aging_service(db, as_of)
    wb = Workbook()
    ws = wb.active
    ws.title = "AP aging"
    ws.append([("เจ้าหนี้ค้างจ่าย ณ วันที่" if lang == "th" else "Accounts payable aging as of"), report["as_of"]])
    ws.append(_AGING_HEADERS[lang])
    for cell in ws[2]:
        cell.font = Font(bold=True)
    for row in report["rows"]:
        ws.append([row["supplier_name"], row["bill_count"],
                   *[float(Decimal(row[b])) for b in AGING_BUCKETS], float(Decimal(row["total"]))])
    totals = report["totals"]
    ws.append(["รวม" if lang == "th" else "Total", totals["bill_count"],
               *[float(Decimal(totals[b])) for b in AGING_BUCKETS], float(Decimal(totals["total"]))])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
    for column in "CDEFGH":
        for cell in ws[column][2:]:
            cell.number_format = "#,##0.00"
        ws.column_dimensions[column].width = 15
    ws.column_dimensions["A"].width = 36
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
