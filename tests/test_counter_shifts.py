"""Shifts at the counter: no sale without one, a blind count, and what was short or over. And discounts."""
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from uuid import uuid4

import jwt
import pytest
from sqlalchemy import select, text

from app.core.login_guard import reset_login_guard
from app.core.money import share_discount
from app.core.security import ALGORITHM, SECRET_KEY, create_access_token, hash_password
from app.models import AuditLog, CounterSale, CounterShift, SalesOrder, SalesOrderItem, User
from app.services import counter_approval, receipt_slip_pdf
from tests.test_counter_sales import (  # noqa: F401
    API,
    SHIFTS,
    _bill,
    _cashier,
    _invoice,
    _line,
    _on_hand,
    _open_shift,
    _product,
    _sell,
    _sign_in,
    cashier,
    company,
    no_company,
)

PASSWORD = "Password123!"


@pytest.fixture
def till(client, db_session):
    """A cashier who has not opened a shift yet."""
    name = f"till-{uuid4().hex[:8]}"
    db_session.add(User(username=name, password_hash=hash_password(PASSWORD), role="CASHIER", is_active=True))
    db_session.commit()
    return _sign_in(client, name, PASSWORD)


@pytest.fixture
def boss(client, db_session):
    """An admin of this test alone, whose password the test knows."""
    name = f"boss-{uuid4().hex[:8]}"
    db_session.add(User(username=name, password_hash=hash_password(PASSWORD), role="ADMIN", is_active=True))
    db_session.commit()
    reset_login_guard()
    yield name
    reset_login_guard()
    db_session.rollback()
    db_session.execute(text("DELETE FROM counter_settings"))
    db_session.commit()


def _move_cash(client, headers, direction, amount, reason="Ice", expected=200, **more):
    answer = client.post(f"{SHIFTS}/mine/cash", headers=headers, json={
        "client_request_id": uuid4().hex, "direction": direction, "amount": amount, "reason": reason, **more})
    assert answer.status_code == expected, answer.text
    return answer.json().get("data")


def _close(client, headers, shift, counted, expected=200, **more):
    answer = client.post(f"{SHIFTS}/{shift['id']}/close", headers=headers, json={"counted_cash": counted, **more})
    assert answer.status_code == expected, answer.text
    return answer.json().get("data")


def approve(client, headers, admin, bill_or_refund, amount, *, purpose="DISCOUNT", password=PASSWORD, expected=200, **more):
    answer = client.post(f"{API}/approvals", headers=headers, json={
        "username": admin, "password": password, "purpose": purpose, "amount": amount,
        "client_request_id": bill_or_refund["client_request_id"], **more})
    assert answer.status_code == expected, answer.text
    return answer.json().get("data", {}).get("approval")


# ---------------------------------------------------------------- the shift


def test_nobody_sells_without_a_shift(client, admin_headers, till, db_session):
    product = _product(client, admin_headers, price=30)
    bill = _bill(_line(product), total="30.00")
    assert client.get(f"{API}/start", headers=till).json()["data"]["shift"] is None
    assert client.get(f"{SHIFTS}/mine", headers=till).json()["data"] is None
    refused = client.post(API, json=bill, headers=till)
    assert (refused.status_code, refused.json()["message"]) == (409, "Open a shift first")
    assert _on_hand(db_session, product) == 20
    _move_cash(client, till, "IN", "5", expected=409)

    shift = _open_shift(client, till, "500")
    assert (shift["opening_cash"], shift["cash_moves"]) == ("500.00", [])
    assert client.get(f"{API}/start", headers=till).json()["data"]["shift"] == shift
    assert client.post(SHIFTS, json={"opening_cash": "1"}, headers=till).status_code == 409  # one at a time
    sale = _sell(client, till, bill)
    assert db_session.get(CounterSale, sale["id"]).shift_id == shift["id"]


def test_a_shift_from_the_change_to_the_count(client, admin_headers, till, db_session):
    product = _product(client, admin_headers, price=30)
    shift = _open_shift(client, till, "500")
    _sell(client, till, _bill(_line(product, "2"), total="60.00", cash="100"))
    voided = _sell(client, till, _bill(_line(product), total="30.00", cash="100"))
    _sell(client, till, _bill(_line(product), total="30.00", cash=None))
    receipt = db_session.get(CounterSale, voided["id"]).payment_receipt_id
    assert client.post(f"/api/v1/payment-receipts/{receipt}/void", json={"reason": "Wrong"},
                       headers=admin_headers).status_code == 200
    _move_cash(client, till, "IN", "200", "Change from the safe")
    mine = _move_cash(client, till, "OUT", "45.50")
    assert [(m["amount"], m["reason"]) for m in mine["cash_moves"]] == [("200.00", "Change from the safe"), ("-45.50", "Ice")]

    # the count is blind: nothing the cashier can read says what should be there
    assert set(mine) == {"id", "opened_at", "opening_cash", "cash_moves"}
    assert client.get(f"{SHIFTS}/{shift['id']}", headers=till).status_code == 403
    assert client.get(SHIFTS, headers=till).status_code == 403

    closed = _close(client, till, shift, "700", note=" Coins are hard ")
    assert (closed["expected_cash"], closed["counted_cash"], closed["difference"]) == ("714.50", "700.00", "-14.50")
    assert {name: closed[name] for name in (
        "cash_sales", "cash_sales_count", "transfer_sales", "transfer_sales_count", "voided_count", "cash_in", "cash_out",
        "cash_refunds", "refund_count", "discounts", "note", "repeated")} == {
        "cash_sales": "60.00", "cash_sales_count": 1, "transfer_sales": "30.00", "transfer_sales_count": 1,
        "voided_count": 1, "cash_in": "200.00", "cash_out": "45.50", "cash_refunds": "0.00", "refund_count": 0,
        "discounts": "0.00", "note": "Coins are hard", "repeated": False}
    said = db_session.scalar(select(AuditLog.description).where(
        AuditLog.action == "CLOSE_COUNTER_SHIFT", AuditLog.record_id == shift["id"]))
    assert "difference -14.50" in said

    # the answer got lost: closing again changes nothing and says the same
    again = _close(client, till, shift, "999")
    assert again.pop("repeated") is True and again == {k: v for k, v in closed.items() if k != "repeated"}
    _sell(client, till, _bill(_line(product), total="30.00"), 409)
    assert _open_shift(client, till, "100")["id"] != shift["id"]


def test_a_void_after_closing_changes_no_count(client, admin_headers, till, db_session):
    product = _product(client, admin_headers, price=30)
    shift = _open_shift(client, till)
    sale = _sell(client, till, _bill(_line(product), total="30.00"))
    _close(client, till, shift, "30")
    receipt = db_session.get(CounterSale, sale["id"]).payment_receipt_id
    assert client.post(f"/api/v1/payment-receipts/{receipt}/void", json={"reason": "Wrong"},
                       headers=admin_headers).status_code == 200
    kept = client.get(f"{SHIFTS}/{shift['id']}", headers=admin_headers).json()["data"]
    assert (kept["cash_sales"], kept["difference"]) == ("30.00", "0.00")


def test_an_admin_sees_every_shift_and_closes_a_forgotten_one(client, admin_headers, till, db_session):
    product = _product(client, admin_headers, price=30)
    shift = _open_shift(client, till, "100")
    _sell(client, till, _bill(_line(product), total="30.00"))
    name = db_session.scalar(select(User.username).join(CounterShift, CounterShift.user_id == User.id)
                             .where(CounterShift.id == shift["id"]))

    def listed(**query):
        found = client.get(SHIFTS, headers=admin_headers, params={"search": name, **query})
        assert found.status_code == 200, found.text
        return found.json()["data"]["items"]

    (row,) = listed(status="open")
    assert (row["username"], row["expected_cash"], row["counted_cash"], row["difference"]) == (name, "130.00", None, None)
    assert listed(status="closed") == [] and listed(status="different") == []
    assert client.get(SHIFTS, headers=admin_headers, params={"status": "lost"}).status_code == 422

    other = _cashier(client, db_session)
    _close(client, other, shift, "130", expected=404)  # somebody else's
    closed = _close(client, admin_headers, shift, "131")
    assert closed["closed_by"] != name and closed["difference"] == "1.00"
    assert [r["id"] for r in listed(status="different")] == [shift["id"]]
    detail = client.get(f"{SHIFTS}/{shift['id']}", headers=admin_headers).json()["data"]
    assert (detail["cash_moves"], detail["refunds"], detail["username"]) == ([], [], name)
    assert client.get(f"{SHIFTS}/999999999", headers=admin_headers).status_code == 404


def test_cash_moved_once_per_request(client, till):
    _open_shift(client, till)
    request = uuid4().hex
    _move_cash(client, till, "OUT", "20", client_request_id=request)
    assert len(_move_cash(client, till, "OUT", "20", client_request_id=request)["cash_moves"]) == 1
    _move_cash(client, till, "OUT", "21", client_request_id=request, expected=409)
    for bad in ({"amount": "0"}, {"amount": "1.001"}, {"reason": "  "}, {"direction": "UP"}):
        body = {"client_request_id": uuid4().hex, "direction": "IN", "amount": "1", "reason": "Change", **bad}
        assert client.post(f"{SHIFTS}/mine/cash", headers=till, json=body).status_code == 422, bad


def test_closing_waits_for_a_sale_on_its_way(client, admin_headers, till, db_session):
    """Whatever comes first, the closed figures and the sales of the shift agree."""
    product = _product(client, admin_headers, price=10)
    shift = _open_shift(client, till)
    with ThreadPoolExecutor(4) as pool:
        sales = [pool.submit(client.post, API, json=_bill(_line(product), total="10.00"), headers=till) for _ in range(3)]
        closing = pool.submit(client.post, f"{SHIFTS}/{shift['id']}/close", json={"counted_cash": "0"}, headers=till)
        sold = sum(s.result().status_code == 201 for s in sales)
    assert {s.result().status_code for s in sales} <= {201, 409}
    closed = closing.result().json()["data"]
    assert (closed["cash_sales_count"], Decimal(closed["cash_sales"])) == (sold, sold * 10)


# ---------------------------------------------------------------- discounts


@pytest.mark.parametrize("amounts, discount, shares", [
    (["100", "50"], "15", ["10.00", "5.00"]),
    (["10", "10", "10"], "10", ["3.34", "3.33", "3.33"]),
    (["0", "0.01"], "0.01", ["0.00", "0.01"]),
    (["33.33", "66.67"], "100", ["33.33", "66.67"]),
    (["5"], "0", ["0.00"]),
])
def test_a_discount_on_the_bill_is_shared_to_the_cent(amounts, discount, shares):
    assert share_discount([Decimal(a) for a in amounts], Decimal(discount)) == [Decimal(s) for s in shares]


def test_a_discount_larger_than_the_bill_is_not_shared():
    with pytest.raises(ValueError):
        share_discount([Decimal("1")], Decimal("1.01"))


def _limit(client, headers, percent, expected=200):
    answer = client.put(f"{API}/settings", headers=headers, json={"cashier_discount_percent": percent})
    assert answer.status_code == expected, answer.text


def test_line_and_bill_discounts_reach_every_document(client, admin_headers, boss, company, db_session, monkeypatch):
    _open_shift(client, admin_headers)
    printed = []
    monkeypatch.setattr(receipt_slip_pdf, "_amount", lambda label, amount, s, real=receipt_slip_pdf._amount: (
        printed.append(f"{label} | {amount}"), real(label, amount, s))[1])
    tea, cup = _product(client, admin_headers, price=100), _product(client, admin_headers, price=30)
    # tea 200 - 20, cup 30; then 21 off the bill of 210: 18 and 3
    sale = _sell(client, admin_headers, _bill({**_line(tea, "2"), "discount_amount": "20"}, _line(cup),
                                              bill_discount="21", total="189.00"))
    assert (sale["amount_due"], sale["discount_total"], sale["cash_change"]) == ("189.00", "41.00", "811.00")
    invoice = _invoice(db_session, sale)
    assert [(i.discount_amount, i.line_total) for i in invoice.items] == [(38, 162), (3, 27)]
    assert (invoice.subtotal, invoice.discount_total, invoice.vat_base, invoice.vat_amount, invoice.grand_total) == (
        230, 41, Decimal("176.64"), Decimal("12.36"), 189)
    lines = db_session.scalars(select(SalesOrderItem).where(
        SalesOrderItem.sales_order_id == sale["sales_order_id"]).order_by(SalesOrderItem.id)).all()
    assert [(i.discount_amount, i.total_price) for i in lines] == [(38, 162), (3, 27)]
    assert db_session.get(SalesOrder, sale["sales_order_id"]).total_amount == invoice.vat_base
    order = client.get(f"/api/v1/sales-orders/{sale['sales_order_id']}", headers=admin_headers).json()
    assert [i["discount_amount"] for i in (order.get("data") or order)["items"]] == [38.0, 3.0]
    record = db_session.get(CounterSale, sale["id"])
    assert (record.bill_discount, record.bill_discount_shares, record.discount_approved_by_user_id) == (
        21, ["18.00", "3.00"], None)

    # the paper shows each discount where it was given
    assert client.get(f"{API}/{sale['id']}/receipt", headers=admin_headers).status_code == 200
    assert [line.split(" | ")[1] for line in printed[:2]] == ["180.00", "30.00"]
    assert {"รวม | 210.00", "ส่วนลดท้ายบิล | -21.00"} <= set(printed)


def test_a_discount_never_makes_the_bill_wrong(client, admin_headers, boss, db_session):
    _open_shift(client, admin_headers)
    product = _product(client, admin_headers, price=30)
    for bill in (_bill({**_line(product), "discount_amount": "30.01"}, total="1"),
                 _bill({**_line(product), "discount_amount": "10"}, bill_discount="20.01", total="1"),
                 _bill({**_line(product), "discount_amount": "10"}, total="30.00")):  # the screen forgot it
        assert client.post(API, json=bill, headers=admin_headers).status_code == 409
    for bill in (_bill({**_line(product), "discount_amount": "-1"}, total="31.00"),
                 _bill(_line(product), bill_discount="0.001", total="30.00"),
                 _bill(_line(product), bill_discount="30", total="0")):
        assert client.post(API, json=bill, headers=admin_headers).status_code == 422
    assert _on_hand(db_session, product) == 20


def test_a_cashier_discounts_up_to_the_limit(client, admin_headers, cashier, boss, db_session):  # noqa: F811
    product = _product(client, admin_headers, price="0.15", stock="100.000")
    other = _product(client, admin_headers, price=100)

    def give(discount, total, line=other, **more):
        return client.post(API, headers=cashier, json=_bill({**_line(line), "discount_amount": discount}, total=total, **more))

    assert give("0.01", "99.99").status_code == 403  # nothing until an admin says how much
    _limit(client, cashier, "10", 403)
    _limit(client, admin_headers, "100.01", 422)
    _limit(client, admin_headers, "10")
    assert client.get(f"{API}/start", headers=cashier).json()["data"]["cashier_discount_percent"] == "10.00"
    assert give("10", "90.00").status_code == 201
    refused = give("10.01", "89.99")
    assert (refused.status_code, refused.json()["message"]) == (403, "An admin must approve this")
    assert give("5", "89.99", bill_discount="5.01").status_code == 403  # both kinds count together
    # 10% of 0.15 is 0.02 on a line, and two such lines may each have it although the bill's 10% is 0.03
    two = _product(client, admin_headers, price="0.15")
    bill = _bill({**_line(product), "discount_amount": "0.02"}, {**_line(two), "discount_amount": "0.02"}, total="0.26")
    assert client.post(API, json=bill, headers=cashier).status_code == 201


def test_an_admin_approves_one_bill(client, admin_headers, cashier, boss, db_session):  # noqa: F811
    product = _product(client, admin_headers, price=100)
    bill = _bill(_line(product), bill_discount="30", total="70.00")
    yes = approve(client, cashier, boss, bill, "30")
    # it is for this bill, this much and this cashier; and nobody signs in with it
    for changed in (_bill(_line(product), bill_discount="30", total="70.00", approval=yes),
                    {**bill, "bill_discount": "30.01", "expected_total": "69.99", "approval": yes},
                    {**bill, "approval": "nonsense"}, {**bill, "approval": create_access_token({"sub": "1"})}):
        assert client.post(API, json=changed, headers=cashier).status_code == 403
    other = _cashier(client, db_session)
    assert client.post(API, json={**bill, "approval": yes}, headers=other).status_code == 403
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {yes}"}).status_code == 401

    sale = _sell(client, cashier, {**bill, "approval": yes})
    admin_id = db_session.scalar(select(User.id).where(User.username == boss))
    assert db_session.get(CounterSale, sale["id"]).discount_approved_by_user_id == admin_id
    said = db_session.scalar(select(AuditLog.description).where(AuditLog.action == "COUNTER_SALE",
                                                               AuditLog.record_id == sale["id"]))
    assert f"discount 30.00 approved by {boss}" in said
    again = _sell(client, cashier, bill, 200)  # sent again without the note: the same sale
    assert (again["id"], again["repeated"], again["differs"]) == (sale["id"], True, False)


def test_an_approval_runs_out_and_dies_with_the_admin(client, admin_headers, cashier, boss, db_session, monkeypatch):  # noqa: F811
    product = _product(client, admin_headers, price=100)
    bill = _bill(_line(product), bill_discount="30", total="70.00")
    yes = approve(client, cashier, boss, bill, "30")
    claims = jwt.decode(yes, SECRET_KEY, algorithms=[ALGORITHM], audience=counter_approval.AUDIENCE)
    old = jwt.encode({**claims, "exp": claims["iat"] - 1}, SECRET_KEY, algorithm=ALGORITHM)
    assert client.post(API, json={**bill, "approval": old}, headers=cashier).status_code == 403
    db_session.execute(text("UPDATE users SET is_active = false WHERE username = :name"), {"name": boss})
    db_session.commit()
    assert client.post(API, json={**bill, "approval": yes}, headers=cashier).status_code == 403


def test_who_can_approve(client, admin_headers, cashier, boss, db_session):  # noqa: F811
    bill = _bill({"product_id": 1, "quantity": "1"}, total="1.00")
    clerk = f"clerk-{uuid4().hex[:8]}"
    db_session.add(User(username=clerk, password_hash=hash_password(PASSWORD), role="CASHIER", is_active=True))
    db_session.commit()
    approve(client, cashier, clerk, bill, "1", expected=403)
    approve(client, cashier, boss, bill, "1", purpose="REFUND", expected=422)  # of which sale?
    approve(client, cashier, boss, bill, "1", sale_id=1, expected=422)
    # wrong passwords: a 403 (a 401 would sign the cashier out), and after a few nobody can try at this till
    for _ in range(20):
        answer = client.post(f"{API}/approvals", headers=cashier, json={
            "username": f"guess-{uuid4().hex[:8]}", "password": "wrong", "purpose": "DISCOUNT", "amount": "1",
            "client_request_id": bill["client_request_id"]})
        if answer.status_code == 429:
            break
        assert answer.status_code == 403, answer.text
    assert answer.status_code == 429 and int(answer.headers["Retry-After"]) > 0
    approve(client, cashier, boss, bill, "1", expected=429)
    approve(client, _cashier(client, db_session), boss, bill, "1")  # another till is not held back
