"""Warehouses and the locations in them.

- Codes are unique (a location's within its warehouse) and written in capitals.
- A new warehouse gets a location DEFAULT, so stock can be moved into it at once.
- Nothing is deleted, because the history names it. It is switched off, and only
  when no stock, open transfer or waiting adjustment is there.
- MAIN / DEFAULT keeps its code and stays on: sales, stock in and stock out work
  there. The transit storage belongs to the system and is never shown.
"""
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AuditLog,
    InventoryTransfer,
    InventoryTransferItem,
    StockAdjustmentRequest,
    StockBalance,
    User,
    Warehouse,
    WarehouseLocation,
)
from app.repositories.stock_balance_repository import StockBalanceRepository
from app.schemas.warehouse_schema import WarehouseInput, WarehouseLocationInput

MAIN, DEFAULT = "MAIN", "DEFAULT"
OPEN_TRANSFERS = ("DRAFT", "IN_TRANSIT", "PARTIALLY_RECEIVED")
CODE_LOCK_KEY = 0x5748_5345  # "WHSE"


def _is_default(warehouse: Warehouse, location: WarehouseLocation) -> bool:
    return warehouse.warehouse_code == MAIN and location.location_code == DEFAULT


def _view(db: Session, warehouses: list[Warehouse]) -> list[dict[str, Any]]:
    counts = dict(db.execute(
        select(StockBalance.location_id, func.count(func.distinct(StockBalance.product_id)))
        .where(StockBalance.on_hand_qty > 0, StockBalance.warehouse_id.in_([w.id for w in warehouses]))
        .group_by(StockBalance.location_id)).all())
    return [{
        "id": w.id, "warehouse_code": w.warehouse_code, "warehouse_name": w.warehouse_name,
        "warehouse_type": w.warehouse_type, "address": w.address, "is_active": w.is_active,
        "is_default": w.warehouse_code == MAIN,
        "locations": [{
            "id": loc.id, "location_code": loc.location_code, "location_name": loc.location_name,
            "location_type": loc.location_type, "is_active": loc.is_active,
            "is_default": _is_default(w, loc), "product_count": counts.get(loc.id, 0),
        } for loc in sorted(w.locations, key=lambda loc: loc.location_code)],
    } for w in warehouses]


def list_service(db: Session, *, active_only: bool) -> list[dict[str, Any]]:
    return _view(db, StockBalanceRepository(db).list_warehouses(active_only=active_only))


def _get_warehouse(db: Session, warehouse_id: int) -> Warehouse:
    warehouse = db.get(Warehouse, warehouse_id)
    if warehouse is None or warehouse.warehouse_type == "TRANSIT" or warehouse.warehouse_code == "__TRANSIT__":
        raise AppException("Warehouse not found", 404)
    return warehouse


def _refuse_taken(db: Session, query) -> None:
    db.execute(select(func.pg_advisory_xact_lock(CODE_LOCK_KEY)))
    if db.execute(query.limit(1)).first() is not None:
        raise AppException("This code is already used", 409)


def _refuse_while_used(db: Session, locations: list[WarehouseLocation]) -> None:
    """Refuse to switch off storage that something still needs.

    Balances are locked before the locations, the same order as stock writers:
    one that is moving stock here finishes first and its result is seen.
    """
    ids = [loc.id for loc in locations]
    db.execute(select(StockBalance.id).where(StockBalance.location_id.in_(ids)).order_by(
        StockBalance.id).with_for_update())
    # a first balance row for this place holds its location (foreign key), so it is waited for here
    db.execute(select(WarehouseLocation.id).where(WarehouseLocation.id.in_(ids)).order_by(
        WarehouseLocation.id).with_for_update())
    stock = select(StockBalance.id).where(
        StockBalance.location_id.in_(ids), or_(StockBalance.on_hand_qty != 0, StockBalance.reserved_qty != 0))
    if db.execute(stock.limit(1)).first() is not None:
        raise AppException("There is still stock here. Transfer it first", 409)
    transfer = select(InventoryTransfer.id).join(
        InventoryTransferItem, InventoryTransferItem.transfer_id == InventoryTransfer.id,
    ).where(InventoryTransfer.status.in_(OPEN_TRANSFERS), or_(
        InventoryTransferItem.from_location_id.in_(ids), InventoryTransferItem.to_location_id.in_(ids)))
    adjustment = select(StockAdjustmentRequest.id).where(
        StockAdjustmentRequest.status == "PENDING", StockAdjustmentRequest.location_id.in_(ids))
    for query in (transfer, adjustment):
        if db.execute(query.limit(1)).first() is not None:
            raise AppException("An open transfer or a waiting adjustment uses this place", 409)


def _audit(db: Session, user: User, action: str, record, table: str, text: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name=table, record_id=record.id,
                    description=text[:500]))


def _changes(record, values: dict[str, Any]) -> list[str]:
    """Set what differs; return it as "field: old -> new" for the history."""
    changed = []
    for field, value in values.items():
        old = getattr(record, field)
        if old != value:
            changed.append(f"{field}: {old} -> {value}")
            setattr(record, field, value)
    return changed


def create_warehouse_service(db: Session, data: WarehouseInput, user: User) -> dict[str, Any]:
    with UnitOfWork(db):
        _refuse_taken(db, select(Warehouse.id).where(func.upper(Warehouse.warehouse_code) == data.warehouse_code))
        warehouse = Warehouse(**data.model_dump())
        warehouse.locations.append(WarehouseLocation(location_code=DEFAULT, is_active=True))
        db.add(warehouse)
        db.flush()
        _audit(db, user, "CREATE_WAREHOUSE", warehouse, "warehouses",
               f"Create warehouse {data.warehouse_code}: {data.warehouse_name}")
    return _view(db, [warehouse])[0]


def update_warehouse_service(db: Session, warehouse_id: int, data: WarehouseInput, user: User) -> dict[str, Any]:
    with UnitOfWork(db):
        warehouse = _get_warehouse(db, warehouse_id)
        if warehouse.warehouse_code == MAIN and (data.warehouse_code != MAIN or not data.is_active):
            raise AppException("MAIN keeps its code and stays on", 409)
        if data.warehouse_code != warehouse.warehouse_code:
            _refuse_taken(db, select(Warehouse.id).where(
                func.upper(Warehouse.warehouse_code) == data.warehouse_code, Warehouse.id != warehouse.id))
        if warehouse.is_active and not data.is_active:
            _refuse_while_used(db, warehouse.locations)
        code = warehouse.warehouse_code
        changed = _changes(warehouse, data.model_dump())
        if changed:
            _audit(db, user, "UPDATE_WAREHOUSE", warehouse, "warehouses", f"Update warehouse {code}: {'; '.join(changed)}")
    return _view(db, [warehouse])[0]


def create_location_service(db: Session, warehouse_id: int, data: WarehouseLocationInput, user: User) -> dict[str, Any]:
    with UnitOfWork(db):
        warehouse = _get_warehouse(db, warehouse_id)
        _refuse_taken(db, select(WarehouseLocation.id).where(
            WarehouseLocation.warehouse_id == warehouse.id,
            func.upper(WarehouseLocation.location_code) == data.location_code))
        location = WarehouseLocation(**data.model_dump())
        warehouse.locations.append(location)
        db.flush()
        _audit(db, user, "CREATE_LOCATION", location, "warehouse_locations",
               f"Create location {warehouse.warehouse_code}/{data.location_code}")
    return _view(db, [warehouse])[0]


def update_location_service(
    db: Session, warehouse_id: int, location_id: int, data: WarehouseLocationInput, user: User,
) -> dict[str, Any]:
    with UnitOfWork(db):
        warehouse = _get_warehouse(db, warehouse_id)
        location = next((loc for loc in warehouse.locations if loc.id == location_id), None)
        if location is None:
            raise AppException("Warehouse location not found", 404)
        if _is_default(warehouse, location) and (data.location_code != DEFAULT or not data.is_active):
            raise AppException("MAIN / DEFAULT keeps its code and stays on", 409)
        if data.location_code != location.location_code:
            _refuse_taken(db, select(WarehouseLocation.id).where(
                WarehouseLocation.warehouse_id == warehouse.id, WarehouseLocation.id != location.id,
                func.upper(WarehouseLocation.location_code) == data.location_code))
        if location.is_active and not data.is_active:
            _refuse_while_used(db, [location])
        code = location.location_code
        changed = _changes(location, data.model_dump())
        if changed:
            _audit(db, user, "UPDATE_LOCATION", location, "warehouse_locations",
                   f"Update location {warehouse.warehouse_code}/{code}: {'; '.join(changed)}")
    return _view(db, [warehouse])[0]
