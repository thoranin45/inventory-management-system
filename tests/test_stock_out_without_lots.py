"""Stock out for products without lots.

Such a product keeps its stock in one balance row per location (batch_id NULL).
Both /stock/out-fifo and /stock/out-fefo take from it: there is no lot order.
"""
from decimal import Decimal
from uuid import uuid4

import pytest

from app.models import AuditLog, InventoryMovement, StockBalance, StockTransaction
from tests.test_stock import _create_batch, _create_product

STRATEGIES = ["fifo", "fefo"]


def _out(client, headers, strategy: str, product_id: int, quantity: str, key: str | None = None):
    extra = {"Idempotency-Key": key} if key else {}
    return client.post(f"/api/v1/stock/out-{strategy}", headers={**headers, **extra},
                       json={"product_id": product_id, "quantity": quantity, "remark": "ใช้ในร้าน"})


def _balance(db, product_id: int) -> StockBalance:
    db.expire_all()
    return db.query(StockBalance).filter_by(product_id=product_id).one()


@pytest.mark.parametrize("strategy", STRATEGIES)
def test_takes_from_the_single_balance(client, warehouse_headers, admin_headers, db_session, strategy):
    product = _create_product(client, admin_headers, initial_stock=10)

    response = _out(client, warehouse_headers, strategy, product["id"], "2.125")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert [Decimal(data[k]) for k in ("previous_stock", "current_stock", "difference")] == [
        Decimal("10"), Decimal("7.875"), Decimal("-2.125")]
    balance = _balance(db_session, product["id"])
    assert (balance.batch_id, balance.on_hand_qty) == (None, Decimal("7.875"))
    movement = db_session.query(InventoryMovement).filter_by(
        product_id=product["id"], movement_type=f"STOCK_OUT_{strategy.upper()}").one()
    assert (movement.batch_id, movement.quantity, movement.balance_before, movement.balance_after) == (
        None, Decimal("-2.125"), Decimal("10"), Decimal("7.875"))
    transaction = db_session.get(StockTransaction, movement.reference_id)
    assert (transaction.transaction_type, transaction.quantity) == (f"OUT_{strategy.upper()}", Decimal("-2.125"))
    assert db_session.query(AuditLog).filter_by(
        action=f"STOCK_OUT_{strategy.upper()}", record_id=transaction.id).count() == 1


@pytest.mark.parametrize("strategy", STRATEGIES)
def test_more_than_the_stock_changes_nothing(client, admin_headers, db_session, strategy):
    product = _create_product(client, admin_headers, initial_stock=10)

    response = _out(client, admin_headers, strategy, product["id"], "10.001")

    assert response.status_code == 409
    assert response.json()["message"] == "Not enough stock"
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("10")


def test_stock_reserved_for_an_order_is_not_issued(client, admin_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock=10)
    _balance(db_session, product["id"]).reserved_qty = Decimal("4")
    db_session.commit()

    refused = _out(client, admin_headers, "fifo", product["id"], "6.001")

    assert (refused.status_code, refused.json()["message"]) == (409, "Not enough stock")
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("10")
    assert db_session.query(StockTransaction).filter_by(
        product_id=product["id"], transaction_type="OUT_FIFO").count() == 0
    assert _out(client, admin_headers, "fifo", product["id"], "6").status_code == 200
    balance = _balance(db_session, product["id"])
    assert (balance.on_hand_qty, balance.reserved_qty) == (Decimal("4"), Decimal("4"))


def test_same_key_is_applied_once(client, admin_headers, db_session):
    product = _create_product(client, admin_headers, initial_stock=10)
    key = f"stockout-{uuid4().hex}"

    first, second = (_out(client, admin_headers, "fifo", product["id"], "3", key) for _ in range(2))

    assert (first.status_code, second.status_code) == (200, 200)
    assert second.json()["data"] == first.json()["data"]
    assert _balance(db_session, product["id"]).on_hand_qty == Decimal("7")
    assert _out(client, admin_headers, "fifo", product["id"], "4", key).status_code == 409


def test_stock_outside_a_lot_is_not_issued_for_a_lot_product(client, admin_headers, db_session):
    """A lot product must keep naming its lots, even if a row without one exists."""
    product = _create_product(client, admin_headers)
    _create_batch(client, admin_headers, product["id"], quantity=5, expiry_days=180)
    lot_row = _balance(db_session, product["id"])
    db_session.add(StockBalance(
        product_id=product["id"], warehouse_id=lot_row.warehouse_id, location_id=lot_row.location_id,
        batch_id=None, on_hand_qty=Decimal("5"), reserved_qty=Decimal("0")))
    db_session.commit()

    response = _out(client, admin_headers, "fefo", product["id"], "6")

    assert (response.status_code, response.json()["message"]) == (409, "Not enough batch stock")
