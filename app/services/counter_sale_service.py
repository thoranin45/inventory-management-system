"""Selling at the counter: goods out, invoice, money in and the ledger, in one transaction.

A counter sale is an ordinary sales order, invoice and receipt, so stock, returns,
reports and the ledger treat it like any other sale. What differs:

- The prices are the ones on the product page and INCLUDE VAT: what the shelf says
  is what the customer pays. In a sales order the same prices follow the company
  profile. The order says so itself (``prices_include_vat``).
- The client sends no price. It sends the total it showed, and the sale is refused
  when that is no longer right.
- One request id is one bill. A request sent again, after a lost answer, gets the
  sale that was made the first time.
- Who doesn't give a name is the walk-in customer, one row made at the first sale.
- Nobody sells without an open shift (counter_shift_service).
- Discounts are in baht, on a line or on the whole bill. The discount on the bill is shared
  among the lines, so every line of the order and the invoice says what was paid for it.
  A cashier gives up to a percentage the admin chose; above it an admin approves.

Locks, in the order the rest of the app takes them: request id, shift, products and
balances, invoice number, receipt number, JV number (gl_document_posting: last).
"""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.money import Line, document_totals, line_amount, round_money, share_discount
from app.core.unit_of_work import UnitOfWork
from app.models import (
    WALK_IN_NAME,
    AuditLog,
    CompanyProfile,
    CounterQuickProduct,
    CounterRefund,
    CounterSale,
    Customer,
    GlPosting,
    Invoice,
    PaymentReceipt,
    Product,
    SalesOrder,
    SalesOrderItem,
    User,
)
from app.repositories.inventory_movement_repository import InventoryMovementRepository
from app.repositories.product_repository import ProductRepository
from app.repositories.sales_order_repository import SalesOrderRepository
from app.repositories.stock_balance_repository import StockBalanceRepository
from app.schemas.counter_sale_schema import CounterSaleInput
from app.schemas.payment_schema import AllocationInput, PaymentReceiptInput
from app.schemas.sales_order_schema import SalesOrderCreate
from app.services import (
    counter_approval,
    counter_shift_service,
    document_pdf,
    gl_document_posting,
    invoice_service,
    payment_service,
    product_unit_service,
    promptpay,
    quotation_service,
    sales_order_service,
)
from app.services.adjustment_visibility import is_admin
from app.services.company_profile_service import PROFILE_ID

QUICK_PRODUCTS = 6
QUICK_DAYS = 90
FOUND_PRODUCTS = 8
FOUND_CUSTOMERS = 8
RECENT_SALES = 20


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


# ================================================================ prices and goods


def _price(product: Product, factor: Decimal, sale_price: Decimal | None) -> Decimal | None:
    """The price of one unit: its own, or the product's price for as many as it holds."""
    if sale_price is not None:
        return sale_price
    price = round_money(product.price * factor) if product.price is not None else None
    return price or None  # 0.00 is a product nobody has priced yet


def _vat(db: Session) -> dict:
    return {**quotation_service._vat_settings(db), "prices_include_vat": True}


def _goods(db: Session, products: list[Product]) -> list[dict]:
    """Products as the counter shows them: what one costs in each unit, and how many are left to sell."""
    left = StockBalanceRepository(db).sellable_by_product([p.id for p in products], batch_eligibility.business_today())
    return [{
        "id": p.id, "sku": p.sku, "name": p.product_name, "unit_name": p.unit_name, "image_url": p.image_url,
        "price": _price(p, product_unit_service.ONE, None),
        "units": [{"unit_id": u["unit_id"], "unit_name": u["unit_name"], "factor": u["factor"],
                   "price": _price(p, u["factor"], u["sale_price"])} for u in p.units],
        "available": left.get(p.id, Decimal("0")).quantize(Decimal("0.001")),
    } for p in products]


def find_products_service(db: Session, search: str) -> dict:
    """A scanned bar code finds one product and the unit it is on; typed words find a few to choose from."""
    repo = ProductRepository(db)
    scanned = repo.get_active_by_barcode(search)
    if scanned is not None:
        unit = scanned.unit_with_barcode(search)
        return {"scanned": True, "unit_id": unit.from_unit_id if unit else None, "products": _goods(db, [scanned])}
    found = (repo.list_query(search=search, status="active").order_by(Product.product_name, Product.id)
             .limit(FOUND_PRODUCTS).all())
    return {"scanned": False, "unit_id": None, "products": _goods(db, found)}


def basket_service(db: Session, product_ids: list[int]) -> list[dict]:
    """These products as they are now. One that is no longer sold is left out."""
    return _goods(db, ProductRepository(db).list_query(ids=product_ids, status="active").order_by(Product.id).all())


def _quick_products(db: Session) -> dict:
    """The buttons: what the shop chose, else what was sold in the most orders lately (a new shop: its first products)."""
    chosen = (ProductRepository(db).list_query(status="active")
              .join(CounterQuickProduct, CounterQuickProduct.product_id == Product.id)
              .order_by(CounterQuickProduct.position).all())
    if chosen:
        return {"quick": _goods(db, chosen), "quick_chosen": True}
    sold = (select(SalesOrderItem.product_id, func.count().label("orders"))
            .join(SalesOrder, SalesOrder.id == SalesOrderItem.sales_order_id)
            .where(SalesOrder.status.in_(invoice_service.BILLABLE_ORDER_STATUSES),
                   SalesOrder.shipped_at >= datetime.now(timezone.utc) - timedelta(days=QUICK_DAYS))
            .group_by(SalesOrderItem.product_id).subquery())
    often = (ProductRepository(db).list_query(status="active").outerjoin(sold, sold.c.product_id == Product.id)
             .filter(Product.price > 0).order_by(func.coalesce(sold.c.orders, 0).desc(), Product.id)
             .limit(QUICK_PRODUCTS).all())
    return {"quick": _goods(db, often), "quick_chosen": False}


def choose_quick_products_service(db: Session, product_ids: list[int], user: User) -> dict:
    """Put these products on the buttons, in this order. None: back to what sells most."""
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended("counter_quick_products", 0))))
        skus = dict(db.execute(select(Product.id, Product.sku)
                               .where(Product.id.in_(product_ids), Product.is_active.is_(True))).all())
        if len(skus) != len(product_ids):
            _error("A product in this list is no longer sold. Take it out of the list", status.HTTP_404_NOT_FOUND)
        db.execute(delete(CounterQuickProduct))
        db.add_all(CounterQuickProduct(product_id=i, position=n) for n, i in enumerate(product_ids, start=1))
        db.add(AuditLog(username=user.username, action="COUNTER_BUTTONS", table_name="counter_quick_products",
                        description=(", ".join(skus[i] for i in product_ids) or "What sells most")[:500]))
    return _quick_products(db)


def save_settings_service(db: Session, percent: Decimal, user: User) -> dict:
    """How much of a bill a cashier may take off without asking."""
    with UnitOfWork(db):
        before = counter_approval.cashier_percent(db)
        counter_approval.set_cashier_percent(db, percent)
        db.add(AuditLog(username=user.username, action="COUNTER_SETTINGS", table_name="counter_settings", record_id=1,
                        description=f"Cashier discount limit: {before}% -> {percent}%"))
    return {"cashier_discount_percent": counter_approval.cashier_percent(db)}


def start_service(db: Session, user: User) -> dict:
    """What the page needs before the first sale."""
    vat = _vat(db)
    profile = db.get(CompanyProfile, PROFILE_ID)
    return {"vat_rate": vat["vat_rate"] if vat["vat_registered"] else None,
            "promptpay": bool(profile is not None and profile.promptpay_id),
            "shift": counter_shift_service.my_shift(db, user),
            "cashier_discount_percent": counter_approval.cashier_percent(db),
            "walk_in_name": db.scalar(select(Customer.customer_name).where(Customer.is_walk_in)) or WALK_IN_NAME,
            **_quick_products(db)}


def find_customers_service(db: Session, search: str) -> list[dict]:
    like = f"%{search}%"
    rows = db.execute(select(Customer.id, Customer.customer_name, Customer.phone)
                      .where(Customer.is_walk_in.is_(False),
                             or_(Customer.customer_name.ilike(like), Customer.phone.ilike(like)))
                      .order_by(Customer.customer_name, Customer.id).limit(FOUND_CUSTOMERS))
    return [{"id": r.id, "name": r.customer_name, "phone": r.phone} for r in rows]


def payment_qr_service(db: Session, amount: Decimal) -> dict:
    request = document_pdf.promptpay_for(db, amount)
    if request is None:
        _error("No PromptPay id is saved", status.HTTP_404_NOT_FOUND)
    return {"amount": request.amount, "payee": request.payee, "promptpay_id_display": request.target_display,
            "modules": ["".join("1" if dark else "0" for dark in row) for row in promptpay.matrix(request.payload)]}


# ================================================================ the sale


def _walk_in_customer(db: Session) -> Customer:
    """The customer without a name. The first sale makes the row, or takes one the shop already named so."""
    walk_in = select(Customer).where(Customer.is_walk_in)
    found = db.scalar(walk_in)
    if found is None:
        named = db.scalar(select(func.min(Customer.id)).where(Customer.customer_name == WALK_IN_NAME))
        if named is not None:
            db.execute(update(Customer).where(Customer.id == named)
                       .values(is_walk_in=True, line_user_id=None, line_linked_at=None, line_unfollowed_at=None,
                               messenger_user_id=None, messenger_linked_at=None)
                       .execution_options(synchronize_session=False))
        else:
            db.execute(insert(Customer).values(customer_name=WALK_IN_NAME, customer_type="INDIVIDUAL", is_walk_in=True)
                       .on_conflict_do_nothing(index_elements=[Customer.is_walk_in], index_where=Customer.is_walk_in))
        found = db.scalar(walk_in)
    return found


def _priced_lines(db: Session, data: CounterSaleInput) -> list[dict]:
    products = {p.id: p for p in ProductRepository(db).list_query(
        ids=[line.product_id for line in data.items], status="active").all()}
    lines = []
    for line in data.items:
        product = products.get(line.product_id)
        if product is None:
            _error("A product in this bill is no longer sold. Take it out of the bill", status.HTTP_404_NOT_FOUND)
        unit = product_unit_service.line_unit(product, line.unit_id, line.unit_factor)
        own = next((u["sale_price"] for u in product.units if u["unit_id"] == line.unit_id), None)
        price = _price(product, unit["unit_factor"], own)
        if price is None:
            _error(f"{product.product_name} has no price yet")
        amount = line_amount(line.quantity, price, factor=unit["unit_factor"])
        if line.discount_amount > amount:
            _error(f"{product.product_name}: the discount is more than its price {amount}")
        lines.append({"product_id": product.id, "quantity": line.quantity, "unit_id": line.unit_id,
                      "unit_factor": line.unit_factor, "unit_price": price, "factor": unit["unit_factor"],
                      "amount": amount, "discount": line.discount_amount})
    return lines


def _fingerprint(data: CounterSaleInput) -> str:
    bill = data.model_dump(mode="json", exclude={"client_request_id", "approval"})
    # No discount is left out: a bill sent before there were discounts is still the same bill.
    if not data.bill_discount:
        del bill["bill_discount"]
    for line, sent in zip(data.items, bill["items"]):
        if not line.discount_amount:
            del sent["discount_amount"]
    return hashlib.sha256(json.dumps(bill, sort_keys=True).encode()).hexdigest()


def sell_service(db: Session, data: CounterSaleInput, user: User) -> dict:
    """Sell, or say what was sold when this bill has been sold before. ``differs``: the request sent again
    is not what was sold, so the screen must not show its own numbers."""
    fingerprint = _fingerprint(data)
    with UnitOfWork(db):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(data.client_request_id, 0))))
        sale = db.scalar(select(CounterSale).where(CounterSale.client_request_id == data.client_request_id))
        repeated = sale is not None
        if sale is None:
            sale = _sell(db, data, fingerprint, user)
        elif sale.sold_by_user_id != user.id:
            _error("This request id was already used by another person")
    return {**_view(db, sale), "repeated": repeated, "differs": sale.request_fingerprint != fingerprint}


def _discount_approver(db: Session, data: CounterSaleInput, lines: list[dict], user: User) -> int | None:
    """Who answers for a discount above what a cashier gives alone; None when there is nothing to answer for."""
    discount = sum((line["discount"] for line in lines), data.bill_discount)
    allowed = counter_approval.cashier_allowance(counter_approval.cashier_percent(db), [line["amount"] for line in lines])
    if is_admin(user) or discount <= allowed:
        return None
    return counter_approval.approver(db, counter_approval.Matter(counter_approval.DISCOUNT, data.client_request_id),
                                     discount, user, data.approval)


def _sell(db: Session, data: CounterSaleInput, fingerprint: str, user: User) -> CounterSale:
    shift = counter_shift_service.working_shift(db, user)
    # Before anything is written: a new order line holds its product row a little, and two tills that both
    # do and then ask for the whole row would wait for each other for ever.
    balance_repo = StockBalanceRepository(db)
    balance_repo.lock_inventory([line.product_id for line in data.items])
    lines = _priced_lines(db, data)
    to_pay = [line["amount"] - line["discount"] for line in lines]
    if data.bill_discount > sum(to_pay):
        _error(f"The discount is more than the bill: {sum(to_pay)}")
    approver = _discount_approver(db, data, lines, user)
    shares = share_discount(to_pay, data.bill_discount)
    discounts = [line["discount"] + share for line, share in zip(lines, shares)]
    company_vat, vat = quotation_service._vat_settings(db), _vat(db)
    totals = document_totals((Line(line["quantity"], line["unit_price"], off, line["factor"])
                              for line, off in zip(lines, discounts)), **vat)
    if totals.grand_total != data.expected_total:
        _error(f"The prices have changed: this bill is now {totals.grand_total}, not {data.expected_total}")
    customer = _walk_in_customer(db) if data.customer_id is None else db.get(Customer, data.customer_id)
    if customer is None:
        _error("Customer not found", status.HTTP_404_NOT_FOUND)

    order_repo = SalesOrderRepository(db)
    order = sales_order_service.add_draft(db, order_repo, SalesOrderCreate(
        customer_id=customer.id, sales_channel="STORE",
        items=[{name: line[name] for name in ("product_id", "quantity", "unit_id", "unit_factor", "unit_price")}
               for line in lines]),
        user, detail="Counter sale.", discounts=discounts)
    order.prices_include_vat = True
    # Orders are added up in reports: this one counts the way the company's other orders do.
    order.total_amount = totals.grand_total if company_vat["prices_include_vat"] else totals.vat_base
    db.flush()
    sales_order_service.ship_at_once(db, order_repo, balance_repo, InventoryMovementRepository(db), order, user)
    db.flush()

    invoice = invoice_service.add_draft_from_order(db, order, user)
    invoice.credit_days = 0  # paid here and now, whatever terms the customer has
    invoice_service.issue_draft(db, invoice, user)
    db.flush()

    cash = data.cash_received
    receipt = payment_service.add_receipt(db, customer, {invoice.id: invoice}, PaymentReceiptInput(
        customer_id=customer.id, method=data.payment_method,
        allocations=[AllocationInput(invoice_id=invoice.id, amount=invoice.grand_total)]), user)
    sale = CounterSale(
        client_request_id=data.client_request_id, request_fingerprint=fingerprint, sales_order_id=order.id,
        invoice_id=invoice.id, payment_receipt_id=receipt.id, amount_due=invoice.grand_total, cash_received=cash,
        cash_change=None if cash is None else cash - invoice.grand_total, sold_by_user_id=user.id, shift_id=shift.id,
        bill_discount=data.bill_discount, bill_discount_shares=[str(s) for s in shares] if data.bill_discount else None,
        discount_approved_by_user_id=approver)
    db.add(sale)
    db.flush()
    db.refresh(sale)  # the amounts as they are kept: 500.00, not the 500 that was sent
    paid = "transfer" if cash is None else f"cash {cash}, change {sale.cash_change}"
    if invoice.discount_total:
        paid += f", discount {invoice.discount_total}"
    if approver is not None:
        paid += f" approved by {db.get(User, approver).username}"
    db.add(AuditLog(username=user.username, action="COUNTER_SALE", table_name="counter_sales", record_id=sale.id,
                    description=f"{order.so_number}, {invoice.invoice_number}, {receipt.receipt_number}: "
                                f"{sale.amount_due}, {paid}"))
    for source, document in (("SHIPMENT", order), ("INVOICE", invoice), ("PAYMENT_RECEIPT", receipt)):
        gl_document_posting.document_recorded(db, source, document.id, user)
    return sale


def _view(db: Session, sale: CounterSale) -> dict:
    receipt, invoice = db.get(PaymentReceipt, sale.payment_receipt_id), db.get(Invoice, sale.invoice_id)
    posted = db.scalar(select(func.count()).select_from(GlPosting).where(
        GlPosting.status == "POSTED",
        or_((GlPosting.source_type == "INVOICE") & (GlPosting.source_id == sale.invoice_id),
            (GlPosting.source_type == "PAYMENT_RECEIPT") & (GlPosting.source_id == sale.payment_receipt_id))))
    return {
        "id": sale.id, "sales_order_id": sale.sales_order_id,
        "so_number": db.scalar(select(SalesOrder.so_number).where(SalesOrder.id == sale.sales_order_id)),
        "invoice_number": invoice.invoice_number,
        "receipt_number": receipt.receipt_number, "payment_method": receipt.method,
        "amount_due": sale.amount_due, "discount_total": invoice.discount_total,
        "cash_received": sale.cash_received, "cash_change": sale.cash_change,
        "sold_at": sale.sold_at, "in_ledger": posted == 2,
    }


def recent_sales_service(db: Session, user: User) -> list[dict]:
    """The last sales, newest first: a cashier's own, for an admin everybody's."""
    refunded = (select(func.coalesce(func.sum(CounterRefund.amount), 0))
                .where(CounterRefund.counter_sale_id == CounterSale.id).correlate(CounterSale).scalar_subquery())
    query = (select(CounterSale, PaymentReceipt.receipt_number, PaymentReceipt.method, PaymentReceipt.status,
                    User.username, refunded)
             .join(PaymentReceipt, PaymentReceipt.id == CounterSale.payment_receipt_id)
             .join(User, User.id == CounterSale.sold_by_user_id))
    if not is_admin(user):
        query = query.where(CounterSale.sold_by_user_id == user.id)
    rows = db.execute(query.order_by(CounterSale.sold_at.desc(), CounterSale.id.desc()).limit(RECENT_SALES))
    return [{"id": sale.id, "receipt_number": number, "payment_method": method, "voided": state == "VOID",
             "amount_due": sale.amount_due, "cash_change": sale.cash_change, "sold_at": sale.sold_at, "sold_by": seller,
             "refunded": Decimal(back).quantize(Decimal("0.01"))}
            for sale, number, method, state, seller, back in rows]


def receipt_slip_service(db: Session, sale_id: int, user: User) -> tuple[bytes, str]:
    """The 80 mm receipt. A cashier can only see their own sales."""
    sale = db.get(CounterSale, sale_id)
    if sale is None or not (is_admin(user) or sale.sold_by_user_id == user.id):
        _error("Counter sale not found", status.HTTP_404_NOT_FOUND)
    receipt = db.get(PaymentReceipt, sale.payment_receipt_id)
    return document_pdf.receipt_slip(db, receipt), receipt.receipt_number
