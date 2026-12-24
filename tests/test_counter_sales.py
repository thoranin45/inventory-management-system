"""Selling at the counter in one step, and the cashier account that can do nothing else."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from alembic import command
from fastapi.routing import APIRoute, iter_route_contexts
from reportlab.platypus import Table
from sqlalchemy import func, select, text, update

from app.core.security import get_counter_user, get_current_user, get_current_user_allow_password_change, hash_password
from app.main import app
from app.models import (
    AuditLog,
    CompanyProfile,
    CounterQuickProduct,
    CounterSale,
    Customer,
    GlPosting,
    InventoryMovement,
    Invoice,
    PaymentReceipt,
    Product,
    SalesOrder,
    StockBalance,
    User,
)
from app.services import counter_sale_service, receipt_slip_pdf
from tests.test_general_ledger import empty_ledger  # noqa: F401 - runs by itself: the ledger starts empty
from tests.test_general_ledger_migration import _move, _objects
from tests.test_gl_document_posting import ledger, posting  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_stock import _create_batch, _product_payload

API = "/api/v1/counter-sales"
SHIFTS = "/api/v1/counter-shifts"
PROMPTPAY = "0812345678"  # a made-up number


def _sign_in(client, username, password):
    answer = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert answer.status_code == 200, answer.text
    return {"Authorization": f"Bearer {answer.json()['access_token']}"}


def _cashier(client, db):
    name = f"till-{uuid4().hex[:8]}"
    db.add(User(username=name, password_hash=hash_password("Password123!"), role="CASHIER", is_active=True))
    db.commit()
    headers = _sign_in(client, name, "Password123!")
    _open_shift(client, headers)
    return headers


def _open_shift(client, headers, cash="0"):
    """The admin of the tests may have one open from another test."""
    answer = client.post("/api/v1/counter-shifts", json={"opening_cash": cash}, headers=headers)
    assert answer.status_code in (201, 409), answer.text
    return answer.json().get("data")


@pytest.fixture
def cashier(client, db_session):
    return _cashier(client, db_session)


@pytest.fixture(autouse=True)
def no_company(db_session):
    """The tests share one database: no VAT and no PromptPay unless a test says so."""
    db_session.execute(text("DELETE FROM company_profile"))
    db_session.commit()
    yield
    db_session.rollback()
    db_session.execute(text("DELETE FROM company_profile"))
    db_session.commit()


@pytest.fixture
def company(db_session, no_company):
    """VAT registered, and in orders the prices are before VAT."""
    profile = CompanyProfile(id=1)
    profile.legal_name_th = "ร้านตัวอย่าง"
    profile.vat_registered, profile.vat_rate, profile.prices_include_vat = True, Decimal("7.00"), False
    profile.tax_id = "0105536000315"
    db_session.add(profile)
    db_session.commit()
    return profile


def _unit(client, admin_headers, name):
    made = client.post("/api/v1/units", json={"name": f"{name} {uuid4().hex[:6]}"}, headers=admin_headers)
    assert made.status_code == 201, made.text
    return made.json()["data"]["id"]


def _product(client, admin_headers, *, price=55, stock="20.000", units=None):
    made = client.post("/api/v1/products", headers=admin_headers, json={
        **_product_payload(), "price": price, "base_unit_id": _unit(client, admin_headers, "ชิ้น") if units else None})
    assert made.status_code in (200, 201), made.text
    product = made.json()["data"]
    if stock:
        assert client.post("/api/v1/stock/in", headers=admin_headers, json={
            "product_id": product["id"], "quantity": stock, "remark": "Opening"}).status_code == 200
    if units:
        done = client.put(f"/api/v1/products/{product['id']}/units", json={"units": units}, headers=admin_headers)
        assert done.status_code == 200, done.text
    return product


def _without_a_price(client, admin_headers, db):
    product = _product(client, admin_headers)
    db.execute(update(Product).where(Product.id == product["id"]).values(price=0))  # a row from before prices were required
    db.commit()
    return product


def _bill(*items, total, cash="1000", **more):
    body = {"client_request_id": uuid4().hex, "items": list(items), "expected_total": total,
            "payment_method": "CASH" if cash else "TRANSFER", **more}
    return {**body, "cash_received": cash} if cash else body


def _line(product, quantity="1", **unit):
    return {"product_id": product["id"], "quantity": quantity, **unit}


def _sell(client, headers, bill, expected=201):
    response = client.post(API, json=bill, headers=headers)
    assert response.status_code == expected, response.text
    return response.json().get("data")


def _count(db, model):
    return db.scalar(select(func.count()).select_from(model))


def _invoice(db, sale):
    return db.scalar(select(Invoice).where(Invoice.invoice_number == sale["invoice_number"]))


def _on_hand(db, product):
    db.expire_all()
    return db.scalar(select(func.sum(StockBalance.on_hand_qty)).where(StockBalance.product_id == product["id"]))


# ---------------------------------------------------------------- the sale


def test_one_request_moves_the_goods_bills_them_and_takes_the_money(client, admin_headers, cashier, company, db_session):
    water, syrup = _product(client, admin_headers, price=55), _product(client, admin_headers, price=230)

    sale = _sell(client, cashier, _bill(_line(water, "2"), _line(syrup), total="340.00", cash="500"))

    assert (sale["amount_due"], sale["cash_received"], sale["cash_change"]) == ("340.00", "500.00", "160.00")
    assert (sale["repeated"], sale["differs"], sale["in_ledger"]) == (False, False, False)
    assert _on_hand(db_session, water) == Decimal("18")
    assert _on_hand(db_session, syrup) == Decimal("19")
    order = db_session.get(SalesOrder, sale["sales_order_id"])
    assert (order.status, order.sales_channel, order.prices_include_vat) == ("SHIPPED", "STORE", True)
    # the customer pays the price on the shelf; VAT is inside it: 340 x 7 / 107
    invoice = db_session.scalar(select(Invoice).where(Invoice.sales_order_id == order.id))
    assert (invoice.status, invoice.grand_total, invoice.vat_amount, invoice.vat_base) == (
        "ISSUED", Decimal("340.00"), Decimal("22.24"), Decimal("317.76"))
    assert invoice.due_date == invoice.issue_date
    assert invoice.seller_snapshot["prices_include_vat"] is True
    assert order.total_amount == Decimal("317.76")  # before VAT, like the company's other orders
    receipt = db_session.scalar(select(PaymentReceipt).where(PaymentReceipt.receipt_number == sale["receipt_number"]))
    assert (receipt.method, receipt.amount_total) == ("CASH", Decimal("340.00"))
    movement = db_session.scalar(select(InventoryMovement).where(
        InventoryMovement.reference_type == "SALES_ORDER", InventoryMovement.reference_id == order.id,
        InventoryMovement.product_id == water["id"]))
    assert (movement.movement_type, movement.quantity) == ("SALES_SHIPMENT", Decimal("-2"))
    trail = db_session.scalars(select(AuditLog).where(
        AuditLog.table_name == "counter_sales", AuditLog.record_id == sale["id"])).one()
    assert trail.action == "COUNTER_SALE" and trail.username.startswith("till-")
    assert sale["receipt_number"] in trail.description and "change 160.00" in trail.description


def test_the_same_bill_sent_again_does_not_sell_again(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers)
    bill = _bill(_line(product), total="55.00", cash="100")
    before = _count(db_session, CounterSale)
    first = _sell(client, cashier, bill)

    again = _sell(client, cashier, bill, expected=200)
    assert {**again, "repeated": False} == first
    assert again["repeated"] is True and again["differs"] is False

    # the answer was lost and the cashier changed the bill: what was sold stays, and the screen is told
    changed = _sell(client, cashier, {**bill, "items": [_line(product, "2")], "expected_total": "110.00",
                                      "cash_received": "110"}, expected=200)
    assert changed["differs"] is True
    assert (changed["id"], changed["amount_due"], changed["cash_change"]) == (first["id"], "55.00", "45.00")
    assert _on_hand(db_session, product) == Decimal("19")
    assert _count(db_session, CounterSale) == before + 1

    assert client.post(API, json=bill, headers=_cashier(client, db_session)).status_code == 409


def test_a_carton_and_single_pieces_on_one_bill(client, admin_headers, cashier, db_session):
    unit_id = _unit(client, admin_headers, "ลัง")
    product = _product(client, admin_headers, price=10, stock="40.000", units=[
        {"unit_id": unit_id, "factor": "12", "sale_price": "110.00", "barcode": "9990000000017"}])

    found = client.get(f"{API}/products", params={"search": "9990000000017"}, headers=cashier).json()["data"]
    assert (found["scanned"], found["unit_id"]) == (True, unit_id)
    assert found["products"][0]["units"][0]["price"] == "110.00"
    assert found["products"][0]["available"] == "40.000"

    _sell(client, cashier, _bill(_line(product, "24", unit_id=unit_id, unit_factor="12"), _line(product, "3"),
                                 total="250.00", cash=None))
    assert _on_hand(db_session, product) == Decimal("13")
    # the carton holds another number by now: the count on the screen would mean something else
    refused = client.post(API, json=_bill(_line(product, "10", unit_id=unit_id, unit_factor="10"), total="110.00"),
                          headers=cashier)
    assert refused.status_code == 409 and "units" in refused.json()["message"]


def test_a_refused_sale_leaves_nothing_behind(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers, stock="1.000")
    free = _without_a_price(client, admin_headers, db_session)
    kinds = (CounterSale, SalesOrder, Invoice, PaymentReceipt)
    before = [_count(db_session, kind) for kind in kinds]
    short = client.post(API, json=_bill(_line(product, "2"), total="110.00"), headers=cashier)
    assert short.status_code == 409 and "Not enough stock" in short.json()["message"]
    stale = client.post(API, json=_bill(_line(product), total="50.00"), headers=cashier)
    assert stale.status_code == 409 and "now 55.00" in stale.json()["message"]
    unpriced = client.post(API, json=_bill(_line(free), total="1.00"), headers=cashier)
    assert unpriced.status_code == 409 and "no price" in unpriced.json()["message"]
    assert client.post(API, json=_bill(_line(product), total="55.00", customer_id=999_999),
                       headers=cashier).status_code == 404
    assert [_count(db_session, kind) for kind in kinds] == before
    assert _on_hand(db_session, product) == Decimal("1")


@pytest.mark.parametrize("change", [
    {"cash_received": "54.99"}, {"cash_received": None}, {"payment_method": "TRANSFER"}, {"items": []},
    {"client_request_id": "x"}, {"unit_price": "1.00"}, {"expected_total": "0"}, {"payment_method": "CHEQUE"},
])
def test_what_is_not_a_bill_is_refused(client, admin_headers, cashier, change):
    product = _product(client, admin_headers)
    assert client.post(API, json={**_bill(_line(product), total="55.00", cash="55"), **change},
                       headers=cashier).status_code == 422


def test_an_expired_lot_is_never_sold(client, admin_headers, cashier, db_session, business_date):
    product = _product(client, admin_headers, stock=None)
    _create_batch(client, admin_headers, product["id"], quantity=5, expiry_days=1)
    business_date(business_date.get() + timedelta(days=3))
    found = client.get(f"{API}/products", params={"search": product["sku"]}, headers=cashier).json()["data"]
    assert found["products"][0]["available"] == "0.000"
    assert client.post(API, json=_bill(_line(product), total="55.00"), headers=cashier).status_code == 409


def test_two_tills_cannot_sell_the_last_one_twice(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers, stock="1.000")
    with ThreadPoolExecutor(4) as pool:
        codes = sorted(pool.map(lambda _: client.post(
            API, json=_bill(_line(product), total="55.00"), headers=cashier).status_code, range(4)))
    assert codes == [201, 409, 409, 409]
    assert _on_hand(db_session, product) == Decimal("0")


def test_the_same_bill_twice_at_once_is_one_sale(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers)
    bill = _bill(_line(product), total="55.00")
    with ThreadPoolExecutor(4) as pool:
        codes = sorted(pool.map(lambda _: client.post(API, json=bill, headers=cashier).status_code, range(4)))
    assert codes == [200, 200, 200, 201]
    assert _on_hand(db_session, product) == Decimal("19")


# ---------------------------------------------------------------- customers, VAT and the books


def test_the_walk_in_customer_is_one_row(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers)

    def buyers():
        """Who two sales at the same moment were to."""
        with ThreadPoolExecutor(2) as pool:
            sales = list(pool.map(lambda _: _sell(client, cashier, _bill(_line(product), total="55.00")), range(2)))
        return set(db_session.scalars(select(SalesOrder.customer_id).where(
            SalesOrder.id.in_([sale["sales_order_id"] for sale in sales]))))

    def forget():
        db_session.execute(update(Customer).where(Customer.is_walk_in).values(is_walk_in=False, customer_name="เดิม"))
        db_session.commit()

    forget()
    made = buyers()
    assert db_session.scalars(select(Customer.id).where(Customer.is_walk_in)).all() == list(made)

    forget()
    named = Customer(customer_name="ลูกค้าทั่วไป", customer_type="INDIVIDUAL")
    db_session.add(named)
    db_session.commit()
    assert buyers() == {named.id}  # a row the shop already had is taken, not made a second time


def test_a_known_customer_can_be_chosen(client, admin_headers, cashier, db_session):
    name = f"คุณตัวอย่าง {uuid4().hex[:8]}"
    customer = Customer(customer_name=name, phone="0800000001", credit_term_days=30)
    db_session.add(customer)
    db_session.commit()
    product = _product(client, admin_headers)
    found = client.get(f"{API}/customers", params={"search": name[5:]}, headers=cashier).json()["data"]
    assert found == [{"id": customer.id, "name": name, "phone": "0800000001"}]
    invoice = _invoice(db_session, _sell(client, cashier, _bill(_line(product), total="55.00", customer_id=customer.id)))
    assert (invoice.customer_id, invoice.credit_days, invoice.due_date) == (customer.id, 0, invoice.issue_date)


def test_without_vat_the_price_is_all_there_is(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers)
    assert client.get(f"{API}/start", headers=cashier).json()["data"]["vat_rate"] is None
    sale = _sell(client, cashier, _bill(_line(product), total="55.00"))
    invoice = _invoice(db_session, sale)
    assert (invoice.vat_amount, invoice.grand_total) == (Decimal("0"), Decimal("55"))
    assert db_session.get(SalesOrder, sale["sales_order_id"]).total_amount == Decimal("55")


def test_a_new_invoice_for_the_same_goods_still_includes_vat(client, admin_headers, cashier, company, db_session):
    """The admin voids the receipt and the invoice and bills the order again: nobody pays VAT on top of VAT."""
    product = _product(client, admin_headers, price=107)
    sale = _sell(client, cashier, _bill(_line(product), total="107.00"))
    record = db_session.get(CounterSale, sale["id"])
    for path in (f"payment-receipts/{record.payment_receipt_id}", f"invoices/{record.invoice_id}"):
        assert client.post(f"/api/v1/{path}/void", json={"reason": "wrong customer"},
                           headers=admin_headers).status_code == 200
    order = client.get(f"/api/v1/sales-orders/{sale['sales_order_id']}", headers=admin_headers).json()["data"]
    assert order["prices_include_vat"] is True
    assert (order["total_amount"], order["payment"]["amount_due"]) == (100.0, "107.00")

    draft = client.post("/api/v1/invoices", json={"sales_order_id": sale["sales_order_id"]}, headers=admin_headers)
    assert draft.status_code == 201, draft.text
    issued = client.post(f"/api/v1/invoices/{draft.json()['data']['id']}/issue", headers=admin_headers).json()["data"]
    assert (issued["vat_base"], issued["vat_amount"], issued["grand_total"]) == ("100.00", "7.00", "107.00")


def test_a_sale_is_posted_to_the_ledger(client, admin_headers, cashier, posting, company, db_session):  # noqa: F811
    product = _product(client, admin_headers, price=107)
    sale = _sell(client, cashier, _bill(_line(product), total="107.00", cash="200"))
    assert sale["in_ledger"] is True
    record = db_session.get(CounterSale, sale["id"])
    postings = {kind: db_session.scalars(select(GlPosting).where(
        GlPosting.source_type == kind, GlPosting.source_id == source)).one() for kind, source in (
        ("INVOICE", record.invoice_id), ("PAYMENT_RECEIPT", record.payment_receipt_id), ("SHIPMENT", record.sales_order_id))}
    income = {line["role"]: line["credit"] for line in postings["INVOICE"].lines if line["credit"] != "0.00"}
    assert income == {"SALES": "100.00", "OUTPUT_VAT": "7.00"}
    assert [line["role"] for line in postings["PAYMENT_RECEIPT"].lines if line["debit"] == "107.00"] == ["CASH"]


# ---------------------------------------------------------------- the page and the paper


def test_what_the_page_starts_with(client, admin_headers, cashier, company, db_session, monkeypatch):
    monkeypatch.setattr(counter_sale_service, "QUICK_PRODUCTS", 100_000)  # the tests share one database
    never, once, often = (_product(client, admin_headers, price=p) for p in (30, 20, 10))
    unpriced = _without_a_price(client, admin_headers, db_session)
    for _ in range(2):
        _sell(client, cashier, _bill(_line(often), total="10.00"))
    _sell(client, cashier, _bill(_line(once), total="20.00"))

    start = client.get(f"{API}/start", headers=cashier).json()["data"]

    order = [p["id"] for p in start["quick"]]
    assert order.index(often["id"]) < order.index(once["id"]) < order.index(never["id"])
    assert unpriced["id"] not in order
    assert (start["vat_rate"], start["promptpay"], start["walk_in_name"]) == ("7.00", False, "ลูกค้าทั่วไป")
    assert set(start["quick"][0]) == {"id", "sku", "name", "unit_name", "image_url", "price", "units", "available"}  # no cost
    assert start["quick_chosen"] is False


def test_an_admin_chooses_the_buttons(client, admin_headers, cashier, warehouse_headers, db_session):
    def choose(ids, headers=admin_headers, expected=200):
        answer = client.put(f"{API}/quick", json={"product_ids": ids}, headers=headers)
        assert answer.status_code == expected, answer.text
        return answer.json().get("data")

    def shown():
        start = client.get(f"{API}/start", headers=cashier).json()["data"]
        return [p["id"] for p in start["quick"]], start["quick_chosen"]

    first, second = (_product(client, admin_headers, price=p)["id"] for p in (30, 20))
    unpriced = _without_a_price(client, admin_headers, db_session)["id"]
    try:
        saved = choose([second, unpriced, first])
        assert ([p["id"] for p in saved["quick"]], saved["quick_chosen"]) == ([second, unpriced, first], True)
        assert shown() == ([second, unpriced, first], True)
        choose([first, second])
        assert shown() == ([first, second], True)

        assert db_session.scalar(select(AuditLog.description).where(AuditLog.action == "COUNTER_BUTTONS")
                                 .order_by(AuditLog.id.desc()).limit(1)).count(", ") == 1
        choose([first, first], expected=422)
        choose(list(range(1, 26)), expected=422)
        choose([first, 999_999_999], expected=404)
        choose([first], headers=cashier, expected=403)
        choose([first], headers=warehouse_headers, expected=403)
        assert shown() == ([first, second], True)  # a refusal changes nothing

        assert client.delete(f"/api/v1/products/{first}", headers=admin_headers).status_code == 200
        assert shown() == ([second], True)
        choose([])
        assert shown()[1] is False and _count(db_session, CounterQuickProduct) == 0
    finally:
        db_session.rollback()
        db_session.execute(text("DELETE FROM counter_quick_products"))
        db_session.commit()


def test_the_last_sales_can_be_printed_again(client, admin_headers, cashier, db_session):
    product = _product(client, admin_headers, price=30)
    cash = _sell(client, cashier, _bill(_line(product), total="30.00", cash="100"))
    transfer = _sell(client, cashier, _bill(_line(product), total="30.00", cash=None))
    other = _cashier(client, db_session)
    theirs = _sell(client, other, _bill(_line(product), total="30.00"))
    receipt = db_session.get(CounterSale, cash["id"]).payment_receipt_id
    voided = client.post(f"/api/v1/payment-receipts/{receipt}/void", json={"reason": "Wrong"}, headers=admin_headers)
    assert voided.status_code == 200, voided.text

    def recent(headers):
        return client.get(f"{API}/recent", headers=headers).json()["data"]

    mine = recent(cashier)
    assert [(s["id"], s["voided"]) for s in mine] == [(transfer["id"], False), (cash["id"], True)]
    assert (mine[1]["receipt_number"], mine[1]["amount_due"], mine[1]["cash_change"]) == (
        cash["receipt_number"], "30.00", "70.00")
    assert (mine[0]["payment_method"], mine[0]["cash_change"]) == ("TRANSFER", None)
    assert set(mine[0]) == {"id", "receipt_number", "payment_method", "voided", "amount_due", "cash_change", "sold_at", "sold_by",
                            "refunded"}
    assert [s["id"] for s in recent(other)] == [theirs["id"]]
    assert [s["id"] for s in recent(admin_headers)][:3] == [theirs["id"], transfer["id"], cash["id"]]


def test_the_products_of_a_bill_as_they_are_now(client, admin_headers, cashier, db_session):
    """A bill that waited: a new price shows, and what is no longer sold is not in the answer."""
    kept, gone = _product(client, admin_headers), _product(client, admin_headers)
    ids = f"{gone['id']},{kept['id']}"

    def basket(query=ids):
        return client.get(f"{API}/basket", headers=cashier, params={"ids": query})

    assert [p["id"] for p in basket().json()["data"]] == [kept["id"], gone["id"]]
    db_session.execute(text("UPDATE products SET price = 60 WHERE id = :id"), {"id": kept["id"]})
    db_session.execute(text("UPDATE products SET is_active = false WHERE id = :id"), {"id": gone["id"]})
    db_session.commit()
    (left,) = basket().json()["data"]
    assert (left["id"], left["price"]) == (kept["id"], "60.00") and not any("cost" in field for field in left)
    for bad in ("", "0", "1,", "1;2", "a", ",".join(["1"] * 101)):
        assert basket(bad).status_code == 422, bad


def test_payment_qr(client, cashier, company, db_session):
    assert client.get(f"{API}/payment-qr", params={"amount": "340.00"}, headers=cashier).status_code == 404
    company.promptpay_id = PROMPTPAY
    db_session.commit()
    qr = client.get(f"{API}/payment-qr", params={"amount": "340.00"}, headers=cashier).json()["data"]
    assert (qr["amount"], qr["payee"], qr["promptpay_id_display"]) == ("340.00", "ร้านตัวอย่าง", "081-234-5678")
    assert len(qr["modules"]) == len(qr["modules"][0]) and set("".join(qr["modules"])) == {"0", "1"}


def test_the_receipt_shows_cash_and_change_and_only_to_who_sold_it(client, admin_headers, cashier, company,
                                                                   db_session, monkeypatch):
    printed = []  # shaped Thai can't be read back from a PDF, so the rows are caught on their way in
    story = receipt_slip_pdf._story

    def kept(*args):
        lines = story(*args)
        printed.append([" | ".join(cell.getPlainText() for cell in line._cellvalues[0])
                        for line in lines if isinstance(line, Table)])
        return lines

    monkeypatch.setattr(receipt_slip_pdf, "_story", kept)
    product = _product(client, admin_headers, price=107)
    sale = _sell(client, cashier, _bill(_line(product), total="107.00", cash="200"))

    paper = client.get(f"{API}/{sale['id']}/receipt", headers=cashier)

    assert paper.headers["content-type"] == "application/pdf" and paper.content.startswith(b"%PDF")
    assert {f"เลขที่ | {sale['receipt_number']}", "ยอดก่อน VAT | 100.00", "VAT 7% | 7.00", "รับเงินแล้ว | 107.00",
            "เงินสดที่รับ | 200.00", "เงินทอน | 93.00"} <= set(printed[0])
    # an admin prints the same paper from the receipts page
    receipt_id = db_session.get(CounterSale, sale["id"]).payment_receipt_id
    assert client.get(f"/api/v1/payment-receipts/{receipt_id}/pdf?paper=80mm", headers=admin_headers).status_code == 200
    assert printed[1] == printed[0]
    transfer = _sell(client, cashier, _bill(_line(product), total="107.00", cash=None))
    assert client.get(f"{API}/{transfer['id']}/receipt", headers=cashier).status_code == 200
    assert not [line for line in printed[2] if "เงินทอน" in line]

    other = _cashier(client, db_session)
    assert client.get(f"{API}/{sale['id']}/receipt", headers=other).status_code == 404
    assert client.get(f"{API}/{sale['id']}/receipt", headers=admin_headers).status_code == 200
    assert client.get(f"{API}/999999999/receipt", headers=cashier).status_code == 404


# ---------------------------------------------------------------- who may do what


OPEN_TO_A_CASHIER = {
    ("GET", "/api/v1/auth/me"), ("POST", "/api/v1/auth/change-password"),
    ("GET", f"{API}/start"), ("GET", f"{API}/products"), ("GET", f"{API}/basket"),
    ("GET", f"{API}/customers"), ("GET", f"{API}/payment-qr"), ("GET", f"{API}/recent"),
    ("POST", API), ("GET", API + "/{sale_id}/receipt"),
    ("POST", f"{API}/approvals"), ("GET", f"{API}/sale"), ("POST", API + "/{sale_id}/refunds"),
    ("GET", API + "/refunds/{refund_id}/slip"),
    ("POST", SHIFTS), ("GET", f"{SHIFTS}/mine"), ("POST", f"{SHIFTS}/mine/cash"), ("POST", SHIFTS + "/{shift_id}/close"),
}


def _guards(dependant):
    return {dependant.call}.union(*(_guards(d) for d in dependant.dependencies))


def test_a_cashier_reaches_the_counter_and_nothing_else(client, cashier):
    """Every route that knows who is asking refuses a cashier, except the ones named above."""
    signed_in = refused = 0
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute):
            continue
        guards = _guards(route.dependant)
        if not guards & {get_current_user, get_counter_user, get_current_user_allow_password_change}:
            continue
        for method in route.methods:
            signed_in += 1
            if (method, route.path) in OPEN_TO_A_CASHIER:
                assert get_current_user not in guards
                continue
            assert get_current_user in guards, (method, route.path)
            path = route.path
            for name in route.param_convertors:
                path = path.replace("{" + name + "}", "1")
            answer = client.request(method, path, headers=cashier, json={} if method in ("POST", "PUT", "PATCH") else None)
            assert answer.status_code == 403, (method, path, answer.status_code)
            refused += 1
    assert signed_in - refused == len(OPEN_TO_A_CASHIER)


def test_a_warehouse_user_does_not_sell(client, warehouse_headers):
    assert client.get(f"{API}/start", headers=warehouse_headers).status_code == 403
    assert client.get(f"{API}/start").status_code == 401


def test_an_admin_makes_a_cashier_who_must_choose_a_password_first(client, admin_headers):
    name = f"till-{uuid4().hex[:8]}"
    made = client.post("/api/v1/users", headers=admin_headers, json={
        "username": name, "password": "Counter-Sale-2026", "role": "cashier"})
    assert made.status_code == 201, made.text
    headers = _sign_in(client, name, "Counter-Sale-2026")
    refused = client.get(f"{API}/start", headers=headers)
    assert (refused.status_code, refused.json()["message"]) == (403, "Password change required")
    me = client.get("/api/v1/auth/me", headers=headers).json()
    assert (me.get("data") or me)["role"].upper() == "CASHIER"


def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zb1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO customers (customer_name) VALUES ('เดิม'), ('เดิมอีกราย')"))
        connection.execute(text("INSERT INTO sales_orders (so_number, status, total_amount) VALUES ('SO-1', 'DRAFT', 1)"))
    _move(migration_engine, "zc1a00000001")
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT count(*) FROM customers WHERE is_walk_in")).scalar() == 0
        assert connection.execute(text("SELECT prices_include_vat FROM sales_orders")).scalar() is None
    with pytest.raises(Exception, match="uq_customers_walk_in"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE customers SET is_walk_in = true"))  # there is only ever one
    _move(migration_engine, "zb1a00000001", command.downgrade)
    assert _objects(migration_engine) == before


def test_migration_of_the_buttons_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zc1a00000001")
    before = _objects(migration_engine)
    _move(migration_engine, "zd1a00000001")
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO products (id, sku, product_name, stock_qty) VALUES (1, 'A', 'Tea', 0)"))
        connection.execute(text("INSERT INTO counter_quick_products (product_id, position) VALUES (1, 1)"))
    _move(migration_engine, "zc1a00000001", command.downgrade)
    assert _objects(migration_engine) == before


def test_migration_of_the_shifts_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zd1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO users (id, username, password_hash, role, is_active) "
                                "VALUES (1, 'till', 'x', 'CASHIER', true)"))
        connection.execute(text("INSERT INTO sales_orders (id, so_number, status, total_amount) VALUES (1, 'SO-1', 'DRAFT', 1)"))
        connection.execute(text("INSERT INTO products (id, sku, product_name, stock_qty) VALUES (1, 'A', 'Tea', 0)"))
        connection.execute(text("INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit_price, total_price)"
                                " VALUES (1, 1, 1, 1, 1)"))
    _move(migration_engine, "ze1a00000001")
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT discount_amount FROM sales_order_items")).scalar() == 0
        connection.execute(text("INSERT INTO counter_shifts (user_id, opening_cash) VALUES (1, 100)"))
    for broken, constraint in (
            ("INSERT INTO counter_shifts (user_id, opening_cash) VALUES (1, 5)", "uq_counter_shifts_open"),
            ("UPDATE counter_shifts SET closed_at = now()", "ck_counter_shifts_closed_whole"),
            ("INSERT INTO counter_settings (id, cashier_discount_percent) VALUES (2, 5)", "ck_counter_settings_single_row"),
            ("INSERT INTO counter_settings (id, cashier_discount_percent) VALUES (1, 101)", "ck_counter_settings_discount_range")):
        with pytest.raises(Exception, match=constraint), migration_engine.begin() as connection:
            connection.execute(text(broken))
    with pytest.raises(Exception, match="restore a backup"):  # a shift is kept
        _move(migration_engine, "zd1a00000001", command.downgrade)
    with migration_engine.begin() as connection:
        connection.execute(text("DELETE FROM counter_shifts"))
    _move(migration_engine, "zd1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
