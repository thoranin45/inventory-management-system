"""Stock in and out per business day (GET /inventory-movements/daily)."""
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest

from app.core.batch_eligibility import business_today
from app.models import InventoryMovement, Product, Warehouse, WarehouseLocation

URL = "/api/v1/inventory-movements/daily"
BANGKOK = ZoneInfo("Asia/Bangkok")


@pytest.fixture
def move(db_session):
    """Writes one ledger line for a fresh product: change, days ago, Bangkok time, type."""
    tag = uuid4().hex[:8]
    product = Product(sku=f"DAY-{tag}", product_name="น้ำดื่ม", price=Decimal("1"), stock_qty=0)
    warehouse = Warehouse(warehouse_code=f"W{tag}", warehouse_name="คลัง", warehouse_type="MAIN")
    db_session.add_all([product, warehouse])
    db_session.flush()
    location = WarehouseLocation(warehouse_id=warehouse.id, location_code=f"L{tag}", location_name="ชั้น")
    db_session.add(location)
    db_session.flush()

    def _move(change: str, days_ago: int, at=time(12), kind="STOCK_IN", recorded=True):
        moment = datetime.combine(business_today() - timedelta(days=days_ago), at, tzinfo=BANGKOK).astimezone(timezone.utc)
        amount = Decimal(change)
        line = InventoryMovement(
            product_id=product.id, warehouse_id=warehouse.id, location_id=location.id, movement_type=kind, quantity=abs(amount),
            balance_before=Decimal("100"), balance_after=Decimal("100") + amount,
            created_at=moment.replace(tzinfo=None), recorded_at_utc=moment)
        db_session.add(line)
        db_session.flush()
        if not recorded:  # history from before the verified time existed
            db_session.query(InventoryMovement).filter_by(id=line.id).update({"recorded_at_utc": None})
        db_session.commit()

    _move.product_id = product.id
    return _move


def _days(client, headers, **params) -> list[dict]:
    response = client.get(URL, params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]["days"]


def test_every_day_is_there_and_split_by_bangkok_midnight(client, warehouse_headers, move):
    move("10.500", 0)
    move("-2.250", 0, kind="SALES_SHIPMENT")
    move("-1", 0, kind="STOCK_ADJUST")
    move("4", 1, at=time(23, 59))       # one minute before midnight: yesterday, although 16:59 UTC
    move("3", 1, at=time(0, 1), recorded=False)  # yesterday in Bangkok, the day before in UTC
    move("7", 14)                       # the day before the 14 that are shown
    days = _days(client, warehouse_headers, product_id=move.product_id)
    today = business_today()
    assert [day["date"] for day in days] == [(today - timedelta(days=n)).isoformat() for n in range(13, -1, -1)]
    assert days[-1] == {"date": today.isoformat(), "lines_in": 1, "lines_out": 2, "quantity_in": "10.500", "quantity_out": "3.250"}
    assert (days[-2]["lines_in"], Decimal(days[-2]["quantity_in"]), days[-2]["lines_out"]) == (2, Decimal("7"), 0)
    assert all(day["lines_in"] == day["lines_out"] == 0 for day in days[:-2])
    assert Decimal(_days(client, warehouse_headers, product_id=move.product_id, days=15)[0]["quantity_in"]) == 7


def test_a_transfer_is_neither_in_nor_out(client, admin_headers, move):
    for kind, change in (("TRANSFER_OUT", "-5"), ("TRANSFER_TRANSIT_IN", "5"), ("TRANSFER_TRANSIT_OUT", "-5"), ("TRANSFER_IN", "5")):
        move(change, 0, kind=kind)
    day = _days(client, admin_headers, product_id=move.product_id)[-1]
    assert (day["lines_in"], day["lines_out"]) == (0, 0)


def test_all_products_give_lines_but_no_quantity(client, admin_headers, move):
    before = _days(client, admin_headers)[-1]
    move("1", 0)
    after = _days(client, admin_headers)[-1]
    assert after["lines_in"] == before["lines_in"] + 1 and after["lines_out"] == before["lines_out"]
    assert after["quantity_in"] is None and after["quantity_out"] is None


def test_the_range_is_bounded_and_needs_a_sign_in(client, admin_headers):
    for params in ({"days": 6}, {"days": 91}, {"product_id": 0}):
        assert client.get(URL, params=params, headers=admin_headers).status_code == 422
    client.cookies.clear()
    assert client.get(URL).status_code == 401
