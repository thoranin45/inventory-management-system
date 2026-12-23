"""One-step shipping for small orders: confirm, pick, pack and ship in one transaction."""
from datetime import timedelta
from decimal import Decimal

import pytest

from app.core.batch_eligibility import business_today
from app.models import AuditLog, InventoryMovement, OutboxMessage, SalesOrder, SalesOrderBatchAllocation, StockBalance
from tests import test_sales_order as sales
from tests.test_sales_order_fulfillment import action, advance, detail
from tests.test_stock import _create_batch, _create_product


def _order(client, headers, product_id, quantity="1.125"):
    customer = sales._create_customer(client, headers)
    return sales._create_sales_order(
        client, headers, customer["id"], product_id, quantity=quantity, unit_price=1)["sales_order_id"]


def _balance(db, product_id):
    db.expire_all()
    return db.query(StockBalance).filter_by(product_id=product_id).one()


@pytest.mark.parametrize("state", ["DRAFT", "CONFIRMED"])
def test_ships_the_whole_order_at_once(client, admin_headers, admin_user, db_session, state):
    product = _create_product(client, admin_headers, initial_stock="3.000")
    order_id = _order(client, admin_headers, product["id"])
    advance(client, admin_headers, order_id, state)

    response = action(client, admin_headers, order_id, "ship-in-one-step")

    assert response.status_code == 200, response.text
    assert response.json()["data"]["status"] == "SHIPPED"
    assert response.json()["data"]["shipment_number"]
    balance = _balance(db_session, product["id"])
    assert (balance.on_hand_qty, balance.reserved_qty) == (Decimal("1.875"), Decimal("0"))
    movement = db_session.query(InventoryMovement).filter_by(
        reference_type="SALES_ORDER", reference_id=order_id).one()
    assert (movement.movement_type, movement.quantity) == ("SALES_SHIPMENT", Decimal("-1.125"))
    order = db_session.get(SalesOrder, order_id)
    assert order.picked_by_user_id == order.packed_by_user_id == order.shipped_by_user_id == admin_user.id
    assert order.picked_at and order.packed_at and order.shipped_at
    allocation = db_session.query(SalesOrderBatchAllocation).filter_by(sales_order_id=order_id).one()
    assert allocation.picked_quantity == allocation.packed_quantity == allocation.quantity
    actions = [a.action for a in db_session.query(AuditLog).filter_by(
        table_name="sales_orders", record_id=order_id).order_by(AuditLog.id)]
    assert actions == ["CREATE_SALES_ORDER", "CONFIRM_SALES_ORDER", "SKIP_PICK_AND_PACK", "SHIP_SALES_ORDER"]

    # the button pressed twice, or the answer lost: nothing leaves the stock a second time
    assert action(client, admin_headers, order_id, "ship-in-one-step").status_code == 409
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("1.875")
    # the order carries on as usual
    assert action(client, admin_headers, order_id, "complete").status_code == 200


def test_short_stock_leaves_the_draft_as_it_was(client, admin_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock="1.000")
    order_id = _order(client, admin_headers, product["id"], quantity="1.001")
    messages = db_session.query(OutboxMessage).count()

    response = action(client, admin_headers, order_id, "ship-in-one-step")

    assert response.status_code == 409
    assert detail(client, admin_headers, order_id)["status"] == "DRAFT"
    balance = _balance(db_session, product["id"])
    assert (balance.on_hand_qty, balance.reserved_qty) == (Decimal("1"), Decimal("0"))
    assert db_session.query(SalesOrderBatchAllocation).filter_by(sales_order_id=order_id).count() == 0
    assert db_session.query(OutboxMessage).count() == messages


def test_a_lot_that_expired_after_confirming_is_not_shipped(client, admin_headers, db_session, business_date):
    product = _create_product(client, admin_headers)
    _create_batch(client, admin_headers, product["id"], quantity=5, expiry_days=10)
    order_id = _order(client, admin_headers, product["id"], quantity="2")
    advance(client, admin_headers, order_id, "CONFIRMED")
    business_date(business_today() + timedelta(days=30))

    response = action(client, admin_headers, order_id, "ship-in-one-step")

    assert response.status_code == 409
    order = detail(client, admin_headers, order_id)
    assert (order["status"], order["picked_at"]) == ("CONFIRMED", None)
    assert Decimal(order["items"][0]["fulfillment_allocations"][0]["picked_quantity"]) == 0
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("5")


def test_an_order_being_picked_is_finished_the_usual_way(client, admin_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock="3.000")
    order_id = _order(client, admin_headers, product["id"])
    advance(client, admin_headers, order_id, "PICKING")
    assert action(client, admin_headers, order_id, "ship-in-one-step").status_code == 409
    assert detail(client, admin_headers, order_id)["status"] == "PICKING"
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("3")


def test_admin_only(client, admin_headers, warehouse_headers):
    product = _create_product(client, admin_headers, initial_stock="3.000")
    order_id = _order(client, admin_headers, product["id"])
    assert action(client, warehouse_headers, order_id, "ship-in-one-step").status_code == 403
    assert detail(client, admin_headers, order_id)["status"] == "DRAFT"
