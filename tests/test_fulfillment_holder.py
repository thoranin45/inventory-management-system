"""u01a00000001: one worker per order, and one effect per scan."""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.core.security import create_access_token, hash_password
from app.models import AuditLog, FulfillmentAttemptReceipt, Product, SalesOrder, SalesOrderBatchAllocation, User
from tests import test_sales_order as sales
from tests.test_inventory_concurrency import concurrent_inventory, overlap  # noqa: F401  (fixture + helper)
from tests.test_sales_order_fulfillment import action, advance, detail
from tests.test_stock import _create_product

HELD = "FULFILLMENT_HELD_BY_OTHER"
CONFLICT = "Idempotency-Key already used with a different payload"


def make_worker(db):
    """Another warehouse user and the headers that sign them in."""
    user = User(username=f"worker_{uuid4().hex[:8]}", password_hash=hash_password("Second-Worker-1!"),
                role="WAREHOUSE", is_active=True)
    db.add(user)
    db.commit()
    return user, {"Authorization": "Bearer " + create_access_token({"sub": str(user.id)})}


@pytest.fixture
def second_worker(db_session):
    return make_worker(db_session)


def make_order(client, headers, state="PICKING", quantity="2.000", stock="5.000"):
    product = _create_product(client, headers, initial_stock=stock)
    customer = sales._create_customer(client, headers)
    order = sales._create_sales_order(client, headers, customer["id"], product["id"], quantity=quantity, unit_price=1)
    advance(client, headers, order["sales_order_id"], state)
    return product, order["sales_order_id"]


def _scan(client, headers, order_id, barcode, *, name="scan-pick", key=None, **extra):
    headers = {**headers, "Idempotency-Key": key} if key else headers
    return client.post(f"/api/v1/sales-orders/{order_id}/{name}", headers=headers, json={"barcode": barcode, **extra})


def _undo(client, headers, order_id, allocation_id, *, name="undo-pick", key=None, **extra):
    headers = {**headers, "Idempotency-Key": key} if key else headers
    return client.post(f"/api/v1/sales-orders/{order_id}/{name}", headers=headers,
                       json={"allocation_id": allocation_id, **extra})


def _holder(client, headers, order_id):
    return detail(client, headers, order_id)["fulfillment_holder"]


def _allocation(db, order_id):
    db.expire_all()
    return db.query(SalesOrderBatchAllocation).filter_by(sales_order_id=order_id).one()


def _audits(db, order_id, name):
    db.expire_all()
    return db.query(AuditLog).filter_by(table_name="sales_orders", record_id=order_id, action=name).all()


def _refused(response, message=HELD):
    assert response.status_code == 409, response.text
    assert response.json()["message"] == message


# --------------------------------------------------------------- one effect per scan


@pytest.mark.parametrize("packing", [False, True])
def test_a_repeated_scan_and_a_repeated_undo_count_once(client, admin_headers, warehouse_headers, db_session, packing):
    product, order_id = make_order(client, admin_headers, state="PACKING" if packing else "PICKING")
    scan, undo, field = ("scan-pack", "undo-pack", "packed_quantity") if packing else (
        "scan-pick", "undo-pick", "picked_quantity")
    first = _scan(client, warehouse_headers, order_id, product["barcode"], name=scan, key="scan-1")
    again = _scan(client, warehouse_headers, order_id, product["barcode"], name=scan, key="scan-1")
    assert first.status_code == again.status_code == 200
    assert again.json()["data"] == first.json()["data"]
    allocation = _allocation(db_session, order_id)
    assert getattr(allocation, field) == Decimal("1")
    assert len(_audits(db_session, order_id, "SCAN_PACK" if packing else "SCAN_PICK")) == 1
    # a new key is a new physical scan
    assert _scan(client, warehouse_headers, order_id, product["barcode"], name=scan, key="scan-2").status_code == 200
    for _ in range(2):
        undone = _undo(client, warehouse_headers, order_id, allocation.id, name=undo, key="undo-1")
        assert undone.status_code == 200 and Decimal(str(undone.json()["data"][field])) == Decimal("1")
    assert getattr(_allocation(db_session, order_id), field) == Decimal("1")
    receipts = db_session.query(FulfillmentAttemptReceipt).filter_by(sales_order_id=order_id).all()
    assert sorted((r.operation_key, r.outcome) for r in receipts) == [
        ("scan-1", "APPLIED"), ("scan-2", "APPLIED"), ("undo-1", "APPLIED")]


def test_an_omitted_quantity_and_one_are_the_same_request(client, admin_headers, warehouse_headers, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="k").status_code == 200
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="k", quantity="1.000").status_code == 200
    assert _allocation(db_session, order_id).picked_quantity == Decimal("1")


def test_a_key_is_bound_to_its_request_and_its_user(client, admin_headers, warehouse_headers, second_worker, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="k").status_code == 200
    allocation = _allocation(db_session, order_id)
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"], key="k", quantity="0.500"), CONFLICT)
    _refused(_undo(client, warehouse_headers, order_id, allocation.id, key="k"), CONFLICT)
    _refused(_scan(client, second_worker[1], order_id, product["barcode"], key="k"), CONFLICT)
    assert _allocation(db_session, order_id).picked_quantity == Decimal("1")
    # keys belong to one order: the same key is new on another one
    other_product, other_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, other_id, other_product["barcode"], key="k").status_code == 200


def test_a_repeat_is_answered_after_the_order_moved_on(client, admin_headers, warehouse_headers, db_session):
    """The answer to the last scan was lost, and the order was completed from another screen."""
    product, order_id = make_order(client, admin_headers, quantity="1.000")
    first = _scan(client, warehouse_headers, order_id, product["barcode"], key="last")
    payload = sales._fulfillment_payload(client, admin_headers, order_id)
    assert action(client, warehouse_headers, order_id, "complete-picking", payload).status_code == 200
    again = _scan(client, warehouse_headers, order_id, product["barcode"], key="last")
    assert again.status_code == 200 and again.json()["data"] == first.json()["data"]
    assert _holder(client, admin_headers, order_id) is None  # the repeat does not take the order back
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"], key="new"),
             "Sales Order state conflict: PACKING; requires PICKING")


def test_a_rejected_scan_leaves_nothing_and_is_judged_again(client, admin_headers, warehouse_headers, db_session):
    product, order_id = make_order(client, admin_headers, quantity="1.000")
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"], key="k", quantity="2"),
             "ALLOCATION_SCAN_EXCEEDS_REMAINING")
    assert db_session.query(FulfillmentAttemptReceipt).filter_by(sales_order_id=order_id).count() == 0
    assert _holder(client, admin_headers, order_id) is None  # only a scan that counts takes the order
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="k").status_code == 200


@pytest.mark.parametrize("key", ["", "has space", "ก", "x" * 129])
def test_a_malformed_key_is_refused(client, admin_headers, warehouse_headers, db_session, key):
    product, order_id = make_order(client, admin_headers)
    headers = {**warehouse_headers, "Idempotency-Key": key.encode("utf-8")}
    response = client.post(f"/api/v1/sales-orders/{order_id}/scan-pick", headers=headers,
                           json={"barcode": product["barcode"]})
    assert response.status_code == 422
    assert _allocation(db_session, order_id).picked_quantity == Decimal("0")


def test_two_copies_of_one_scan_at_the_same_moment_count_once(concurrent_inventory):  # noqa: F811
    s = concurrent_inventory
    product, order_id = make_order(s.client, s.headers)
    request = ("POST", f"/api/v1/sales-orders/{order_id}/scan-pick", {"barcode": product["barcode"]}, "same-scan")
    responses = overlap(s, [request, request], "sales_orders", [order_id])
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json()["data"] == responses[1].json()["data"]
    with s.sessions() as db:
        assert db.query(SalesOrderBatchAllocation).one().picked_quantity == Decimal("1")
        assert db.query(FulfillmentAttemptReceipt).count() == 1


# --------------------------------------------------------------- one worker per order


def test_the_first_scan_takes_the_order_and_others_are_refused(
        client, admin_headers, warehouse_headers, warehouse_user, second_worker, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _holder(client, admin_headers, order_id) is None  # an admin started it; nobody holds it yet
    assert _scan(client, warehouse_headers, order_id, product["barcode"]).status_code == 200
    holder = _holder(client, second_worker[1], order_id)
    assert (holder["user_id"], holder["username"]) == (warehouse_user.id, warehouse_user.username)
    assert holder["since"].endswith(("Z", "+00:00"))

    allocation_id = _allocation(db_session, order_id).id
    payload = sales._fulfillment_payload(client, admin_headers, order_id)
    for headers in (second_worker[1], admin_headers):  # an admin takes over first, like anyone else
        _refused(_scan(client, headers, order_id, product["barcode"]))
        _refused(_scan(client, headers, order_id, product["barcode"], key=uuid4().hex))
        _refused(_undo(client, headers, order_id, allocation_id))
        _refused(action(client, headers, order_id, "complete-picking", payload))
    assert _allocation(db_session, order_id).picked_quantity == Decimal("1")
    assert db_session.query(FulfillmentAttemptReceipt).filter_by(sales_order_id=order_id).count() == 0
    row = next(r for r in client.get("/api/v1/sales-orders/", headers=second_worker[1],
                                     params={"page_size": 100}).json()["data"]["items"] if r["id"] == order_id)
    assert row["fulfillment_holder"] == holder


def test_completing_picking_frees_the_order_for_the_packer(
        client, admin_headers, warehouse_headers, second_worker, db_session):
    product, order_id = make_order(client, admin_headers, quantity="1.000")
    assert _scan(client, warehouse_headers, order_id, product["barcode"]).status_code == 200
    payload = sales._fulfillment_payload(client, admin_headers, order_id)
    assert action(client, warehouse_headers, order_id, "complete-picking", payload).status_code == 200
    assert _holder(client, admin_headers, order_id) is None
    assert _scan(client, second_worker[1], order_id, product["barcode"], name="scan-pack").status_code == 200
    assert _holder(client, admin_headers, order_id)["user_id"] == second_worker[0].id
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"], name="scan-pack"))
    # a request for the wrong step is still answered with the order's state
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"]),
             "Sales Order state conflict: PACKING; requires PICKING")
    assert action(client, second_worker[1], order_id, "complete-packing", payload).status_code == 200
    assert _holder(client, admin_headers, order_id) is None
    db_session.expire_all()
    assert db_session.get(SalesOrder, order_id).fulfillment_claim_epoch == 4  # taken, freed, taken, freed


def test_the_holder_releases_and_the_next_worker_continues(
        client, admin_headers, warehouse_headers, warehouse_user, second_worker, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, order_id, product["barcode"]).status_code == 200
    _refused(action(client, second_worker[1], order_id, "fulfillment/release"))
    for _ in range(2):  # a repeat finds it free already
        released = action(client, warehouse_headers, order_id, "fulfillment/release")
        assert released.status_code == 200 and released.json()["data"]["fulfillment_holder"] is None
    [row] = _audits(db_session, order_id, "RELEASE_FULFILLMENT")
    assert row.username == warehouse_user.username and warehouse_user.username in row.description
    assert _allocation(db_session, order_id).picked_quantity == Decimal("1")  # the count stays
    assert _scan(client, second_worker[1], order_id, product["barcode"]).status_code == 200
    # the first worker's late repeat of the release can't free the next worker's order
    _refused(action(client, warehouse_headers, order_id, "fulfillment/release"))
    # an admin can, without becoming the holder
    assert action(client, admin_headers, order_id, "fulfillment/release").status_code == 200
    assert _holder(client, admin_headers, order_id) is None


def test_an_admin_takes_over_and_a_worker_can_not(
        client, admin_headers, warehouse_headers, warehouse_user, second_worker, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="before").status_code == 200
    assert action(client, second_worker[1], order_id, "fulfillment/takeover").status_code == 403
    for _ in range(2):
        taken = action(client, admin_headers, order_id, "fulfillment/takeover")
        assert taken.status_code == 200, taken.text
    [row] = _audits(db_session, order_id, "TAKE_OVER_FULFILLMENT")
    assert warehouse_user.username in row.description
    holder = taken.json()["data"]["fulfillment_holder"]
    assert holder["username"] == row.username and holder == _holder(client, admin_headers, order_id)
    _refused(_scan(client, warehouse_headers, order_id, product["barcode"], key="after"))
    # the first worker still learns that their last scan counted
    assert _scan(client, warehouse_headers, order_id, product["barcode"], key="before").status_code == 200
    assert _allocation(db_session, order_id).picked_quantity == Decimal("1")
    assert _scan(client, admin_headers, order_id, product["barcode"]).status_code == 200


@pytest.mark.parametrize("state", ["DRAFT", "CONFIRMED", "READY_TO_SHIP"])
def test_only_an_order_being_picked_or_packed_is_taken_over(client, admin_headers, state):
    _, order_id = make_order(client, admin_headers, state="DRAFT")
    advance(client, admin_headers, order_id, state)
    _refused(action(client, admin_headers, order_id, "fulfillment/takeover"),
             f"Sales Order state conflict: {state}; requires PICKING, PACKING")
    assert action(client, admin_headers, order_id, "fulfillment/release").status_code == 200


def test_cancelling_frees_the_order(client, admin_headers, warehouse_headers, db_session):
    product, order_id = make_order(client, admin_headers)
    assert _scan(client, warehouse_headers, order_id, product["barcode"]).status_code == 200
    assert action(client, admin_headers, order_id, "cancel").status_code == 200
    assert _holder(client, admin_headers, order_id) is None


@pytest.mark.parametrize("name", ["release", "takeover"])
def test_an_unknown_order_is_not_found(client, admin_headers, name):
    assert action(client, admin_headers, 999_999, f"fulfillment/{name}").status_code == 404
    assert client.post(f"/api/v1/sales-orders/1/fulfillment/{name}").status_code == 401


def test_two_workers_at_the_same_moment_only_one_gets_the_order(concurrent_inventory):  # noqa: F811
    s = concurrent_inventory
    product, order_id = make_order(s.client, s.headers)
    with s.sessions() as db:
        _, other = make_worker(db)
    path, body = f"/api/v1/sales-orders/{order_id}/scan-pick", {"barcode": product["barcode"]}
    first_headers = s.headers

    class Two:  # overlap() signs both requests in with state.headers: give each request its own user
        engine = s.engine
        _next = iter([first_headers, other])

        @property
        def headers(self):
            return next(self._next)

    responses = overlap(Two(), [("POST", path, body), ("POST", path, body)], "sales_orders", [order_id])
    assert sorted(r.status_code for r in responses) == [200, 409]
    with s.sessions() as db:
        assert db.query(SalesOrderBatchAllocation).one().picked_quantity == Decimal("1")


# --------------------------------------------------------------- a typed quantity


def _count(client, headers, order_id, allocation_id, quantity, *, name="scan-pick", key=None):
    headers = {**headers, "Idempotency-Key": key} if key else headers
    return client.post(f"/api/v1/sales-orders/{order_id}/{name}", headers=headers,
                       json={"allocation_id": allocation_id, "quantity": quantity})


@pytest.mark.parametrize("packing", [False, True])
def test_a_typed_quantity_counts_at_once(client, admin_headers, warehouse_headers, db_session, packing):
    _, order_id = make_order(client, admin_headers, state="PACKING" if packing else "PICKING", quantity="2.500")
    name, field, audit = ("scan-pack", "packed_quantity", "COUNT_PACK") if packing else (
        "scan-pick", "picked_quantity", "COUNT_PICK")
    allocation_id = _allocation(db_session, order_id).id

    first = _count(client, warehouse_headers, order_id, allocation_id, "2.250", name=name, key="typed-1")
    again = _count(client, warehouse_headers, order_id, allocation_id, "2.250", name=name, key="typed-1")

    assert first.status_code == again.status_code == 200, first.text
    assert again.json()["data"] == first.json()["data"]
    assert getattr(_allocation(db_session, order_id), field) == Decimal("2.250")
    assert len(_audits(db_session, order_id, audit)) == 1
    _refused(_count(client, warehouse_headers, order_id, allocation_id, "0.251", name=name),
             "ALLOCATION_SCAN_EXCEEDS_REMAINING")
    assert getattr(_allocation(db_session, order_id), field) == Decimal("2.250")


def test_a_product_without_a_barcode_can_be_picked_and_packed(client, admin_headers, warehouse_headers, db_session):
    product, order_id = make_order(client, admin_headers)
    db_session.query(Product).filter_by(id=product["id"]).update({"barcode": None})
    db_session.commit()
    allocation_id = _allocation(db_session, order_id).id
    for name, done in (("scan-pick", "complete-picking"), ("scan-pack", "complete-packing")):
        assert _count(client, warehouse_headers, order_id, allocation_id, "2", name=name).status_code == 200
        completed = client.post(f"/api/v1/sales-orders/{order_id}/{done}", headers=warehouse_headers,
                                json={"allocations": [{"allocation_id": allocation_id, "quantity": "2"}]})
        assert completed.status_code == 200, completed.text
    assert detail(client, admin_headers, order_id)["status"] == "READY_TO_SHIP"


def test_a_typed_quantity_must_name_a_line_of_this_order(client, admin_headers, warehouse_headers, db_session):
    _, order_id = make_order(client, admin_headers)
    _, other_id = make_order(client, admin_headers)
    unnamed = client.post(f"/api/v1/sales-orders/{order_id}/scan-pick", headers=warehouse_headers,
                          json={"quantity": "1"})
    assert unnamed.status_code == 422
    foreign = _count(client, warehouse_headers, order_id, _allocation(db_session, other_id).id, "1")
    assert (foreign.status_code, foreign.json()["message"]) == (404, "ALLOCATION_NOT_IN_ORDER")


def test_only_the_worker_who_has_the_order_types_quantities(
        client, admin_headers, warehouse_headers, second_worker, db_session):
    _, order_id = make_order(client, admin_headers)
    allocation_id = _allocation(db_session, order_id).id
    assert _count(client, warehouse_headers, order_id, allocation_id, "1").status_code == 200
    _refused(_count(client, second_worker[1], order_id, allocation_id, "1"))
