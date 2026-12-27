import hashlib
import json
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import uuid4

from fastapi import status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.money import line_amount
from app.core.quantity import encode_quantities
from app.core.unit_of_work import UnitOfWork
from app.models import (AuditLog, InventoryMovement, SalesOrder, SalesOrderBatchAllocation, SalesOrderItem,
                        SalesReturnReceipt, StockTransaction)
from app.repositories.sales_order_repository import SalesOrderRepository
from app.repositories.stock_balance_repository import StockBalanceRepository
from app.repositories.inventory_movement_repository import InventoryMovementRepository
from app.repositories.product_repository import ProductRepository
from app.core.thai_address import address_parts_of, compose_address
from app.schemas.sales_order_schema import SalesOrderCreate, SalesOrderDelivery, SalesOrderDetails, ShipTo
from app.schemas.sales_return_schema import SalesReturnCreate
from app.services import (cost_service, fulfillment_holder_service, gl_document_posting, outbox_service,
                          product_unit_service)

SO_STATUS_COMPLETED = "COMPLETED"
QTY_STEP = Decimal("0.001")
TX_SALE_RETURN = "SALE_RETURN"
# C1: the ship-to can change until the order leaves the warehouse.
SHIP_TO_EDITABLE = ("DRAFT", "CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP")
# A tracking number often comes after the parcel has left.
DELIVERY_EDITABLE = ("CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP", "SHIPPED", "COMPLETED")
DETAIL_LABELS = {"customer_reference": "Customer PO", "promised_date": "Promised date", "notes": "Notes",
                 "carrier": "Carrier", "tracking_number": "Tracking"}


def ship_to_snapshot(data: ShipTo) -> dict:
    """C1: the ship-to stored on an order (address printed from its parts)."""
    parts = data.address_parts if data.address_parts is not None and not data.address_parts.is_empty() else None
    return {"name": data.name, "phone": data.phone,
            "address": compose_address(parts) if parts is not None else None,
            "address_parts": parts.model_dump() if parts is not None else None,
            "note": data.note}


def ship_to_from_customer(customer) -> dict:
    """C1: the customer's own name, phone and address as an order's ship-to."""
    return {"name": customer.customer_name, "phone": customer.phone, "address": customer.address,
            "address_parts": address_parts_of(customer, "address"), "note": None}


def effective_ship_to(order, customer) -> dict | None:
    """Where this order ships: its own snapshot, or (orders made before C1)
    the customer's current details. ``source`` says which."""
    if order.ship_to:
        # a copy of the customer's details follows the customer when the order is written again
        same = customer is not None and order.ship_to == ship_to_from_customer(customer)
        return {**order.ship_to, "source": "order", "matches_customer": same}
    if customer is None:
        return None
    return {**ship_to_from_customer(customer), "source": "customer", "matches_customer": True}


def _raise_error(message, status_code=409):
    raise AppException(message=message, status_code=status_code)


def _get_required_sales_order(sales_order_repo, sales_order_id):
    order = sales_order_repo.get_sales_order_by_id(sales_order_id)
    if order is None:
        _raise_error("Sales Order not found", 404)
    return order


def _get_required_sales_order_for_update(sales_order_repo, sales_order_id):
    order = sales_order_repo.get_sales_order_by_id_for_update(sales_order_id)
    if order is None:
        _raise_error("Sales Order not found", 404)
    return order


def _require_state(order, *states):
    if order.status not in states:
        _raise_error(f"Sales Order state conflict: {order.status}; requires {', '.join(states)}")


def _audit(db, order, user, action, previous=None, detail=""):
    db.add(AuditLog(username=user.username, action=action, table_name="sales_orders",
                    record_id=order.id, description=f"{order.so_number}: {previous or order.status} -> {order.status}. {detail}"))


def _result(order):
    return {"sales_order_id": order.id, "so_number": order.so_number, "status": order.status,
            "shipment_number": order.shipment_number}


def _validate_allocations(allocations, expected_quantity: Decimal, sales_order_item_id):
    if sum((a.quantity for a in allocations), Decimal(0)) != expected_quantity:
        _raise_error(f"Batch allocation does not match sales order item {sales_order_item_id}")


def _allocations(repo, order, items):
    if not items:
        _raise_error("Order has no items")
    rows = []
    for item in items:
        allocations = repo.get_item_allocations(order.id, item.id)
        _validate_allocations(allocations, item.quantity, item.id)
        for a in allocations:
            if a.product_id != item.product_id or a.stock_balance_id is None:
                _raise_error(f"Invalid allocation ownership/source: {a.id}")
        rows.extend(allocations)
    if {a.id for a in rows} != {a.id for a in repo.get_order_allocations(order.id)}:
        _raise_error("Invalid allocation membership")
    return rows


def _source(db, allocation):
    product = SalesOrderRepository(db).get_product_by_id(allocation.product_id)
    if product is None or bool(product.track_batch) != (allocation.batch_id is not None):
        _raise_error(f"Invalid allocation tracking identity: {allocation.id}")
    balance = StockBalanceRepository(db).get_by_id(allocation.stock_balance_id)
    if (balance is None or balance.product_id != allocation.product_id or
            balance.batch_id != allocation.batch_id):
        _raise_error(f"Invalid pinned allocation source: {allocation.id}")
    StockBalanceRepository(db).require_operational_storage(balance.warehouse_id, balance.location_id)
    if allocation.batch_id is not None:
        batch = SalesOrderRepository(db).get_batch_by_id(allocation.batch_id)
        if batch is None or batch.product_id != allocation.product_id:
            _raise_error(f"Invalid allocated batch: {allocation.id}")
    return balance


def _expiry(repo, allocation):
    if allocation.batch_id is not None:
        batch = repo.get_batch_by_id(allocation.batch_id)
        if batch_eligibility.is_expired(batch):
            _raise_error(f"Expired allocated batch: {batch.id}")


def create_sales_order_service(db: Session, sales_order_repo: SalesOrderRepository,
                               balance_repo: StockBalanceRepository, data: SalesOrderCreate, current_user: Any) -> dict:
    with UnitOfWork(db):
        order = add_draft(db, sales_order_repo, data, current_user)
    return {**_result(order), "total_amount": float(order.total_amount)}


def add_draft(db: Session, sales_order_repo: SalesOrderRepository, data: SalesOrderCreate, current_user: Any,
              detail: str = "", discounts: list[Decimal] | None = None) -> SalesOrder:
    """A new draft order. The caller owns the transaction. ``discounts``: baht off each line (the counter)."""
    order = SalesOrder(so_number=None, status="DRAFT")
    _write_draft(sales_order_repo, order, data, discounts)
    _audit(db, order, current_user, "CREATE_SALES_ORDER", detail=detail)
    return order


def update_sales_order_service(db: Session, sales_order_repo: SalesOrderRepository, sales_order_id: int,
                               data: SalesOrderCreate, current_user: Any) -> dict:
    """Write a draft again from the start. A confirmed order holds stock, so it is cancelled and ordered again."""
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        _require_state(order, "DRAFT")
        before = order.total_amount
        sales_order_repo.delete_order_items(order.id)
        _write_draft(sales_order_repo, order, data)
        _audit(db, order, current_user, "UPDATE_SALES_ORDER",
               detail=f"Lines {len(data.items)}; total {before} -> {order.total_amount}")
    return {**_result(order), "total_amount": float(order.total_amount)}


def _write_draft(sales_order_repo, order, data: SalesOrderCreate, discounts: list[Decimal] | None = None) -> None:
    """The whole draft as asked: customer, ship-to, details and lines. The caller owns the transaction."""
    customer = sales_order_repo.get_customer_by_id(data.customer_id)
    if customer is None:
        _raise_error("Customer not found", 404)
    order.customer_id = customer.id
    order.sales_channel = data.sales_channel
    order.ship_to = ship_to_snapshot(data.ship_to) if data.ship_to is not None else ship_to_from_customer(customer)
    for name in SalesOrderDetails.model_fields:
        setattr(order, name, getattr(data, name))
    order.delivery_fee = data.delivery_fee
    order.total_amount = Decimal("0.00")
    if order.id is None:
        sales_order_repo.create_sales_order(order)
        order.so_number = f"SO-{order.id:06d}"
    for line, off in zip(data.items, discounts or [Decimal("0.00")] * len(data.items), strict=True):
        product = sales_order_repo.get_active_product_by_id(line.product_id)
        if product is None:
            _raise_error(f"Product not found: {line.product_id}", 404)
        unit = product_unit_service.line_unit(product, line.unit_id, line.unit_factor)
        amount = line_amount(line.quantity, line.unit_price, off, unit["unit_factor"])
        sales_order_repo.create_sales_order_item(SalesOrderItem(sales_order_id=order.id,
            product_id=line.product_id, quantity=line.quantity, unit_price=line.unit_price, discount_amount=off,
            total_price=amount, **unit))
        order.total_amount += amount


def sellable_stock_service(balance_repo: StockBalanceRepository, product_ids: list[int]) -> list[dict]:
    """What an order could reserve now. Only a help while typing: confirming counts again, under a lock."""
    sellable = balance_repo.sellable_by_product(product_ids, batch_eligibility.business_today())
    return [{"product_id": i, "available": sellable.get(i, Decimal(0)).quantize(QTY_STEP)} for i in product_ids]


def confirm_sales_order_service(db: Session, sales_order_repo: SalesOrderRepository,
                                balance_repo: StockBalanceRepository, sales_order_id: int, current_user: Any) -> dict:
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        _confirm(db, sales_order_repo, balance_repo, order, current_user)
    return _result(order)


def _confirm(db, sales_order_repo, balance_repo, order, current_user) -> None:
    """Reserve stock for a draft. The caller owns the transaction and the order row lock."""
    _require_state(order, "DRAFT")
    items = sales_order_repo.get_order_items(order.id)
    if not items:
        _raise_error("Order has no items")
    balance_repo.lock_inventory([i.product_id for i in items])
    _require_enough_stock(sales_order_repo, balance_repo, items)
    for item in items:
        product = sales_order_repo.get_active_product_by_id(item.product_id)
        if product is None:
            _raise_error("Product not found", 404)
        if sales_order_repo.get_item_allocations(order.id, item.id):
            _raise_error("Draft already has allocation evidence")
        if product.track_batch:
            today = batch_eligibility.business_today()
            batches = sales_order_repo.get_available_batches_fefo(product.id)
            candidates = [(b.id, balance_repo.get_default_batch_balance_for_update(product.id, b.id))
                          for b in batches if batch_eligibility.is_batch_eligible(b, today)]
        else:
            candidates = [(None, balance_repo.get_default_product_balance_for_update(product.id))]
        remaining = item.quantity
        for batch_id, balance in candidates:
            if balance is None:
                continue
            quantity = min(remaining, balance.on_hand_qty - balance.reserved_qty)
            if quantity <= 0:
                continue
            balance.reserved_qty += quantity
            sales_order_repo.create_batch_allocation(SalesOrderBatchAllocation(
                sales_order_id=order.id, sales_order_item_id=item.id, product_id=item.product_id,
                batch_id=batch_id, stock_balance_id=balance.id, quantity=quantity,
                picked_quantity=Decimal(0), packed_quantity=Decimal(0)))
            remaining -= quantity
        if remaining:
            _raise_error(f"Not enough stock of product {product.id}")
    order.status = "CONFIRMED"
    _audit(db, order, current_user, "CONFIRM_SALES_ORDER", "DRAFT")
    outbox_service.emit_sales_order(db, "sales_order.confirmed", order)


def _require_enough_stock(sales_order_repo, balance_repo, items) -> None:
    """Refuse the whole order at once, naming every product that is short and by how much."""
    needed: dict[int, Decimal] = {}
    for item in items:  # one product can be on two lines, in two units
        needed[item.product_id] = needed.get(item.product_id, Decimal(0)) + item.quantity
    sellable = balance_repo.sellable_by_product(list(needed), batch_eligibility.business_today())
    short = []
    for product_id, quantity in needed.items():
        available = sellable.get(product_id, Decimal(0))
        product = sales_order_repo.get_product_by_id(product_id)
        if available < quantity and product is not None:
            short.append(f"{product.sku} {product.product_name} "
                         f"(needs {quantity.normalize():f}, has {available.normalize():f} {product.unit_name or ''}".rstrip() + ")")
    if short:
        _raise_error(f"Not enough stock: {'; '.join(short)}")


COMPLETED_PHASE = {"complete-picking": "PICK", "complete-packing": "PACK"}


def fulfillment_transition_service(db, sales_order_repo, balance_repo, sales_order_id, current_user, action, data=None):
    phase = COMPLETED_PHASE.get(action)
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        if phase is not None:
            fulfillment_holder_service.require_free_or_mine(order, current_user, phase)
        result = apply_fulfillment_transition(db, sales_order_repo, balance_repo, order, current_user, action, data)
        if phase is not None:
            fulfillment_holder_service.free_order(order)  # the next phase is for whoever scans first
    return result


def apply_fulfillment_transition(db, sales_order_repo, balance_repo, order, current_user, action, data=None):
    """Original completion core; caller owns the transaction and order row lock."""
    transitions = {"start-picking": ("CONFIRMED", "PICKING"),
                   "complete-picking": ("PICKING", "PACKING"),
                   "complete-packing": ("PACKING", "READY_TO_SHIP"), "complete": ("SHIPPED", "COMPLETED")}
    before, after = transitions[action]
    _require_state(order, before)
    if action in {"complete-picking", "complete-packing"} and data is None:
        _raise_error("Complete allocation quantities are required", 422)
    if action != "complete":
        items = sales_order_repo.get_order_items(order.id)
        balance_repo.lock_inventory([i.product_id for i in items])
        allocations = _allocations(sales_order_repo, order, items)
        for a in allocations:
            _source(db, a)
        if data is not None:
            submitted = {line.allocation_id: line.quantity for line in data.allocations}
            if set(submitted) != {a.id for a in allocations}:
                _raise_error("Allocation membership must exactly match this order")
            field = "picked_quantity" if action == "complete-picking" else "packed_quantity"
            stage = "picked" if field == "picked_quantity" else "packed"
            for a in allocations:
                if submitted[a.id] != a.quantity:
                    _raise_error(f"Incomplete or excessive allocation quantity: {a.id}")
                # Completion integrity: the scanned counter is the sole
                # authority. Complete only transitions state; it never
                # fills quantities, so a handcrafted payload can never
                # bypass scan-pick / scan-pack.
                if getattr(a, field) != a.quantity:
                    _raise_error(
                        f"Allocation {a.id} is not fully {stage}: "
                        f"{getattr(a, field)} of {a.quantity}"
                    )
            setattr(order, stage + "_at", datetime.now(timezone.utc))
            setattr(order, stage + "_by_user_id", current_user.id)
    order.status = after
    _audit(db, order, current_user, action.upper().replace("-", "_"), before)
    return _result(order)


def _has_room(allocation, counted, packing) -> bool:
    done, limit = ((allocation.packed_quantity, allocation.picked_quantity) if packing
                   else (allocation.picked_quantity, allocation.quantity))
    return done is not None and limit is not None and done + counted <= limit


def apply_fulfillment_scan(db, sales_order_repo, balance_repo, order, current_user, data, packing=False):
    """Transaction-free scan business core (R5-SAFE.1B extraction, logic unchanged).

    The caller owns the transaction and must already hold the sales-order row
    lock (``_get_required_sales_order_for_update``). Every rejection is raised
    before the counter and the audit row are written. Returns the allocation.
    Shared by the legacy route service below and the keyed integrity service.
    """
    _require_state(order, "PACKING" if packing else "PICKING")
    typed = data.barcode is None
    counted = data.quantity
    items = sales_order_repo.get_order_items(order.id)
    product = None
    if not typed:
        product = ProductRepository(db).get_active_by_barcode(data.barcode)
        if product is None:
            _raise_error("BARCODE_NOT_FOUND", 404)
        if product.id not in {i.product_id for i in items}:
            _raise_error("PRODUCT_NOT_IN_ORDER")
        carton = product.unit_with_barcode(data.barcode)
        scanned_factor = carton.conversion_factor if carton is not None else Decimal(1)
        if carton is not None:  # one scan of a carton counts what is in it
            counted = (data.quantity * scanned_factor).quantize(QTY_STEP)
    balance_repo.lock_inventory([i.product_id for i in items])
    allocations = _allocations(sales_order_repo, order, items)
    if data.allocation_id is not None:
        # Targeted scan: the line is the authority on which product is
        # expected. A scan whose decoded product is not this line's
        # product is a clean, operator-safe rejection — never a vague
        # "identify the allocation" error.
        target = next((a for a in allocations if a.id == data.allocation_id), None)
        if target is None:
            _raise_error("ALLOCATION_NOT_IN_ORDER", 404)
        if not typed and target.product_id != product.id:
            _raise_error("SCANNED_PRODUCT_MISMATCHES_LINE")
        a = target
    else:
        matches = [a for a in allocations if a.product_id == product.id]
        if len({a.batch_id for a in matches}) != 1:
            _raise_error("ALLOCATION_IDENTIFICATION_REQUIRED")
        # Sold in two units, the same goods are on two lines: count on the line in the scanned
        # unit while it has room, then on the other.
        factors = {i.id: i.unit_factor for i in items}
        matches.sort(key=lambda m: (not _has_room(m, counted, packing),
                                    factors[m.sales_order_item_id] != scanned_factor, m.id))
        a = matches[0]
    _source(db, a)
    field = "packed_quantity" if packing else "picked_quantity"
    limit = a.picked_quantity if packing else a.quantity
    current = getattr(a, field)
    if not _has_room(a, counted, packing):
        _raise_error("ALLOCATION_SCAN_EXCEEDS_REMAINING")
    setattr(a, field, current + counted)
    # a typed count was not checked against a barcode: the history says so
    _audit(db, order, current_user, ("COUNT_" if typed else "SCAN_") + ("PACK" if packing else "PICK"),
           detail=f"Allocation {a.id}; increment {counted}; {field}={getattr(a, field)}")
    return a


def _count_once(db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing, operation_key,
                operation, apply):
    """One scan or undo under the order row lock: one effect per key, one worker per order.

    The recorded result is looked up before the holder and the state are checked,
    so a repeat of a scan that counted is answered even after someone else has
    taken the order over or it has moved to the next step.
    """
    phase = "PACK" if packing else "PICK"
    fingerprint = fulfillment_holder_service.request_fingerprint(sales_order_id, operation, data)
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        if operation_key is not None:
            recorded = fulfillment_holder_service.find_recorded_result(
                sales_order_repo, order, current_user, operation_key, fingerprint)
            if recorded is not None:
                return recorded  # repeat: no count, no audit row
        fulfillment_holder_service.require_free_or_mine(order, current_user, phase)
        a = apply(db, sales_order_repo, balance_repo, order, current_user, data, packing)
        fulfillment_holder_service.hold_if_free(order, current_user, phase)
        result = {**_result(order), "allocation_id": a.id, "quantity": a.quantity,
                  "picked_quantity": a.picked_quantity, "packed_quantity": a.packed_quantity}
        if operation_key is not None:
            fulfillment_holder_service.record_result(
                sales_order_repo, order, current_user, operation, operation_key, fingerprint, result)
    return result


def scan_fulfillment_service(db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing=False,
                             operation_key=None):
    return _count_once(db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing, operation_key,
                       "SCAN_PACK" if packing else "SCAN_PICK", apply_fulfillment_scan)


def undo_fulfillment_service(db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing=False,
                             operation_key=None):
    """Reverse pick/pack scan progress by a chosen quantity (default 1).

    Counter-only, exactly like scan_fulfillment_service: no stock balance
    movement, no InventoryMovement. The order row lock (SELECT FOR UPDATE)
    serialises this against scans and other undos for the same order, so no
    allocation-level or inventory-balance lock is taken.
    """
    return _count_once(db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing, operation_key,
                       "UNDO_PACK" if packing else "UNDO_PICK", apply_fulfillment_undo)


def apply_fulfillment_undo(db, sales_order_repo, balance_repo, order, current_user, data, packing=False):
    """Transaction-free undo business core (R5-SAFE.1B extraction, logic unchanged).

    Same contract as ``apply_fulfillment_scan``: caller owns the transaction and
    the sales-order row lock; rejections precede the write. Returns the allocation.
    """
    _require_state(order, "PACKING" if packing else "PICKING")
    items = sales_order_repo.get_order_items(order.id)
    balance_repo.lock_inventory([i.product_id for i in items])
    allocations = _allocations(sales_order_repo, order, items)
    a = next((x for x in allocations if x.id == data.allocation_id), None)
    if a is None:
        _raise_error("ALLOCATION_NOT_IN_ORDER", 404)
    field = "packed_quantity" if packing else "picked_quantity"
    current = getattr(a, field)
    if current is None:
        _raise_error("ALLOCATION_NOT_FULFILLABLE")
    new_value = current - data.quantity
    if new_value < 0:
        _raise_error("UNDO_BELOW_ZERO")
    # Never let picked drop under packed (DB CHECK also enforces picked >= packed).
    if not packing and a.packed_quantity is not None and new_value < a.packed_quantity:
        _raise_error("UNDO_BELOW_PACKED")
    setattr(a, field, new_value)
    _audit(db, order, current_user, "PACK_UNDO" if packing else "PICK_UNDO",
           detail=f"Allocation {a.id}; decrement {data.quantity}; {field}={new_value}")
    return a


def ship_sales_order_service(db: Session, sales_order_repo: SalesOrderRepository,
                             balance_repo: StockBalanceRepository, movement_repo: InventoryMovementRepository,
                             sales_order_id: int, current_user: Any) -> dict:
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        _ship(db, sales_order_repo, balance_repo, movement_repo, order, current_user)
        gl_document_posting.document_recorded(db, "SHIPMENT", order.id, current_user)
    return _result(order)


def ship_in_one_step_service(db: Session, sales_order_repo: SalesOrderRepository,
                             balance_repo: StockBalanceRepository, movement_repo: InventoryMovementRepository,
                             sales_order_id: int, current_user: Any) -> dict:
    """Confirm if needed, take the whole order as picked and packed, and ship it.

    For small orders whose goods are already in hand. It is one transaction: if
    stock is short or a lot has expired, the order stays as it was. Nothing was
    scanned, and the history says so. An order that is already being picked is
    finished the usual way.
    """
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        ship_at_once(db, sales_order_repo, balance_repo, movement_repo, order, current_user)
        gl_document_posting.document_recorded(db, "SHIPMENT", order.id, current_user)
    return _result(order)


def ship_at_once(db, sales_order_repo, balance_repo, movement_repo, order, current_user) -> None:
    """Confirm if needed, skip picking and packing, ship. The caller owns the transaction and the order
    row lock, and posts the shipment to the ledger last."""
    _require_state(order, "DRAFT", "CONFIRMED")
    if order.status == "DRAFT":
        _confirm(db, sales_order_repo, balance_repo, order, current_user)
        db.flush()  # the allocations are read back below
    now = datetime.now(timezone.utc)
    for a in _allocations(sales_order_repo, order, sales_order_repo.get_order_items(order.id)):
        a.picked_quantity = a.packed_quantity = a.quantity
    order.picked_at = order.packed_at = now
    order.picked_by_user_id = order.packed_by_user_id = current_user.id
    order.status = "READY_TO_SHIP"
    _audit(db, order, current_user, "SKIP_PICK_AND_PACK", "CONFIRMED", "All quantities taken as picked and packed.")
    _ship(db, sales_order_repo, balance_repo, movement_repo, order, current_user)


def _ship(db, sales_order_repo, balance_repo, movement_repo, order, current_user) -> None:
    """Take the goods out of stock. The caller owns the transaction and the order row lock, and posts
    the shipment to the ledger last."""
    _require_state(order, "READY_TO_SHIP")
    items = sales_order_repo.get_order_items(order.id)
    balance_repo.lock_inventory([i.product_id for i in items])
    allocations = _allocations(sales_order_repo, order, items)
    demand, sources = {}, {}
    for a in allocations:
        if a.picked_quantity != a.quantity or a.packed_quantity != a.quantity:
            _raise_error(f"Allocation not completely picked and packed: {a.id}")
        balance = _source(db, a)
        _expiry(sales_order_repo, a)
        demand[balance.id] = demand.get(balance.id, Decimal(0)) + a.quantity
        sources[balance.id] = balance
    for balance_id, quantity in demand.items():
        b = sources[balance_id]
        if b.reserved_qty < quantity or b.on_hand_qty < quantity:
            _raise_error("Insufficient reserved or on-hand stock")
    for balance_id, quantity in demand.items():
        b = sources[balance_id]
        before = b.on_hand_qty
        b.on_hand_qty -= quantity
        b.reserved_qty -= quantity
        movement_repo.create(InventoryMovement(product_id=b.product_id, batch_id=b.batch_id,
            warehouse_id=b.warehouse_id, location_id=b.location_id, movement_type="SALES_SHIPMENT",
            quantity=-quantity, balance_before=before, balance_after=b.on_hand_qty,
            reference_type="SALES_ORDER", reference_id=order.id, reference_number=order.so_number,
            remark=f"Shipment from {order.so_number}", created_by_user_id=current_user.id))
    for item in items:
        sales_order_repo.create_stock_transaction(StockTransaction(product_id=item.product_id,
            transaction_type="SALE_SHIPMENT", quantity=-item.quantity, remark=f"Shipment from {order.so_number}"))
        balance_repo.sync_aggregates(item.product_id, current_user.username)
    cost_service.snapshot_shipment_costs(db, allocations)  # F4a: freeze cost of goods sold
    order.shipment_number = f"SHIP-{order.id:06d}"
    order.shipped_at = datetime.now(timezone.utc)
    order.shipped_by_user_id = current_user.id
    order.status = "SHIPPED"
    _audit(db, order, current_user, "SHIP_SALES_ORDER", "READY_TO_SHIP")
    outbox_service.emit_sales_order(db, "sales_order.shipped", order)
    _line_orders().tell_shipped(db, order, current_user)


def cancel_sales_order_service(db: Session, sales_order_repo: SalesOrderRepository,
                               balance_repo: StockBalanceRepository, sales_order_id: int, current_user: Any) -> dict:
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        if order.status == "CANCELLED":
            _raise_error("Sales Order already cancelled")
        if order.status in {"SHIPPED", "COMPLETED"}:
            _raise_error("Completed Sales Order cannot be cancelled. Use sales return instead.")
        _require_state(order, "DRAFT", "CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP")
        previous = order.status
        if previous != "DRAFT":
            items = sales_order_repo.get_order_items(order.id)
            balance_repo.lock_inventory([i.product_id for i in items])
            allocations = _allocations(sales_order_repo, order, items)
            demand, sources = {}, {}
            for a in allocations:
                b = _source(db, a)
                demand[b.id] = demand.get(b.id, Decimal(0)) + a.quantity
                sources[b.id] = b
            for balance_id, quantity in demand.items():
                if sources[balance_id].reserved_qty < quantity:
                    _raise_error("Reserved stock is lower than allocated quantity")
                sources[balance_id].reserved_qty -= quantity
        order.status = "CANCELLED"
        fulfillment_holder_service.free_order(order)
        _audit(db, order, current_user, "CANCEL_SALES_ORDER", previous)
    return _result(order)


_SALES_SORTS = None  # built lazily to avoid import cycles


def _pct(numerator: Decimal, denominator: Decimal) -> float:
    if not denominator:
        return 0.0
    return float((numerator / denominator * 100).quantize(Decimal("0.1")))


def _line_orders():
    # Built on the payments of an order, like the one below.
    from app.services import line_order_service
    return line_order_service


def _payments():
    # Invoices are built on quotations, and quotations on this module.
    from app.services import order_payment_service
    return order_payment_service


def get_sales_orders_service(sales_order_repo, params, channel: str | None = None,
                             date_from: date | None = None, date_to: date | None = None) -> dict:
    from app.core.batch_eligibility import business_today
    from app.core.pagination import paginate, paginated_body, resolve_ordering
    from app.models import SalesOrder as _SO

    sorts = {
        "id": _SO.id,
        "created_at": _SO.created_at,
        "status": _SO.status,
        "so_number": _SO.so_number,
        "total_amount": _SO.total_amount,
        "promised_date": _SO.promised_date,
    }
    ordering = resolve_ordering(params, sorts, "created_at", _SO.id)
    items, total = paginate(
        sales_order_repo.list_query(search=params.search, status=params.status, channel=channel,
                                    date_from=date_from, date_to=date_to),
        params,
        ordering,
    )
    order_ids = [o.id for o in items]
    item_agg = sales_order_repo.item_aggregates(order_ids)
    ful_agg = sales_order_repo.fulfillment_aggregates(order_ids)
    blocked = sales_order_repo.blocked_by_expiry_ids(order_ids, business_today())
    names = sales_order_repo.customer_names([o.customer_id for o in items if o.customer_id])
    workers = sales_order_repo.usernames([o.fulfillment_claim_user_id for o in items if o.fulfillment_claim_user_id])
    payments = _payments().payment_states(sales_order_repo.db, items)

    def _naive(t):
        if t is None:
            return None
        return t.replace(tzinfo=None) if t.tzinfo is not None else t

    rows = []
    for o in items:
        count, total_qty = item_agg.get(o.id, (0, Decimal("0")))
        alloc_qty, picked, packed = ful_agg.get(o.id, (Decimal("0"), Decimal("0"), Decimal("0")))
        last_activity = max(
            _naive(t) for t in (o.created_at, o.picked_at, o.packed_at, o.shipped_at) if t is not None
        )
        rows.append({
            "id": o.id,
            "so_number": o.so_number,
            "customer_id": o.customer_id,
            "customer_name": names.get(o.customer_id),
            "status": o.status,
            "sales_channel": o.sales_channel,
            "promised_date": o.promised_date,
            "tracking_number": o.tracking_number,
            "payment_state": payments[o.id],
            "item_count": count,
            "total_quantity": total_qty,
            "total_amount": o.total_amount,
            "created_at": o.created_at,
            "last_activity_at": last_activity,
            "picked_pct": _pct(picked, alloc_qty),
            "packed_pct": _pct(packed, alloc_qty),
            "attention_reason": "expired_allocation" if o.id in blocked else None,
            "fulfillment_holder": fulfillment_holder_service.holder_view(o, workers),
        })
    return paginated_body(rows, total, params, "Sales Orders Retrieved")


def get_sales_order_service(sales_order_repo, sales_order_id):
    order = _get_required_sales_order(sales_order_repo, sales_order_id)
    items = []
    lots = sales_order_repo.lot_numbers(order.id)
    for item in sales_order_repo.get_order_items(order.id):
        allocations = sales_order_repo.get_item_allocations(order.id, item.id)
        items.append({"id": item.id, "sales_order_id": order.id, "product_id": item.product_id,
                      "quantity": item.quantity, "unit_price": float(item.unit_price),
                      "discount_amount": float(item.discount_amount), "total_price": float(item.total_price),
                      **product_unit_service.unit_of(item),
                      "batch_allocations": [{"id": a.id, "batch_id": a.batch_id, "quantity": a.quantity}
                                            for a in allocations if a.batch_id is not None],
                      "fulfillment_allocations": [{"id": a.id, "batch_id": a.batch_id, "lot_no": lots.get(a.batch_id),
                          "stock_balance_id": a.stock_balance_id, "quantity": a.quantity, "picked_quantity": a.picked_quantity, "packed_quantity": a.packed_quantity}
                          for a in allocations]})
    customer = sales_order_repo.get_customer_by_id(order.customer_id) if order.customer_id else None
    worker_id = order.fulfillment_claim_user_id
    workers = sales_order_repo.usernames([worker_id]) if worker_id is not None else {}
    blocked = sales_order_repo.blocked_by_expiry_ids([order.id], batch_eligibility.business_today())
    return {"id": order.id, "so_number": order.so_number, "customer_id": order.customer_id,
            "status": order.status, "total_amount": float(order.total_amount), "created_at": order.created_at,
            "prices_include_vat": order.prices_include_vat, "sales_channel": order.sales_channel, "ship_to": effective_ship_to(order, customer),
            "customer_name": customer.customer_name if customer is not None else None,
            **{name: getattr(order, name) for name in DETAIL_LABELS},
            "delivery_fee": str(order.delivery_fee) if order.delivery_fee is not None else None,
            "payment": _payments().payment_view(sales_order_repo.db, order),
            "fulfillment_holder": fulfillment_holder_service.holder_view(order, workers),
            "attention_reason": "expired_allocation" if blocked else None,
            "items": items, **{field: getattr(order, field) for field in ("picked_at", "picked_by_user_id",
                "packed_at", "packed_by_user_id", "shipped_at", "shipped_by_user_id", "shipment_number")}}


def update_ship_to_service(db: Session, sales_order_repo: SalesOrderRepository, sales_order_id: int,
                           data: ShipTo, current_user: Any) -> dict:
    """C1: change where an order ships, until it is shipped. Audited without the address itself."""
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        _require_state(order, *SHIP_TO_EDITABLE)
        order.ship_to = ship_to_snapshot(data)
        _audit(db, order, current_user, "UPDATE_SHIP_TO", detail="Ship-to changed.")
    return get_sales_order_service(sales_order_repo, sales_order_id)


def _set_details(db, order, data: SalesOrderDetails | SalesOrderDelivery, current_user, action: str) -> None:
    """Write the fields of ``data`` on the order. The history says what changed, but not what a note says."""
    changed = []
    for name in type(data).model_fields:
        before, after = getattr(order, name), getattr(data, name)
        if before != after:
            setattr(order, name, after)
            changed.append(DETAIL_LABELS[name] + ("" if name == "notes" else f": {before or 'none'} -> {after or 'none'}"))
    if changed:
        _audit(db, order, current_user, action, detail="; ".join(changed))


def update_details_service(db: Session, sales_order_repo: SalesOrderRepository, sales_order_id: int,
                           data: SalesOrderDetails, current_user: Any) -> dict:
    """The customer's PO number, the promised date and our notes, at any time."""
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        if order.status == "CANCELLED":
            _raise_error("The order is cancelled")
        _set_details(db, order, data, current_user, "UPDATE_ORDER_DETAILS")
    return get_sales_order_service(sales_order_repo, sales_order_id)


def update_delivery_service(db: Session, sales_order_repo: SalesOrderRepository, sales_order_id: int,
                            data: SalesOrderDelivery, current_user: Any) -> dict:
    """The courier and the tracking number."""
    with UnitOfWork(db):
        order = _get_required_sales_order_for_update(sales_order_repo, sales_order_id)
        _require_state(order, *DELIVERY_EDITABLE)
        _set_details(db, order, data, current_user, "UPDATE_DELIVERY")
    return get_sales_order_service(sales_order_repo, sales_order_id)


def _return_source(db, balance_repo, sales_order_repo, order, item, allocation=None):
    if allocation is None:
        rows = sales_order_repo.get_item_allocations(order.id, item.id)
        if rows:
            _validate_allocations(rows, item.quantity, item.id)
            if len(rows) != 1:
                _raise_error("Ambiguous non-batch return source")
            allocation = rows[0]
    if allocation is not None and allocation.stock_balance_id is not None:
        if allocation.product_id != item.product_id:
            _raise_error("Invalid return allocation ownership")
        return _source(db, allocation)
    if order.shipment_number is not None:
        _raise_error("Missing shipment source evidence")
    # Pre-Phase-4 completed orders used MAIN/DEFAULT exclusively. Retain that
    # existing return path without inventing fulfillment metadata or balances.
    if order.status != "COMPLETED":
        _raise_error("Missing legacy shipment evidence")
    if allocation is not None:
        return balance_repo.get_default_batch_balance_for_update(item.product_id, allocation.batch_id)
    return balance_repo.get_default_product_balance_for_update(item.product_id)

IDEMPOTENCY_CONFLICT = fulfillment_holder_service.KEY_CONFLICT


def _return_fingerprint(sales_order_id: int, data: SalesReturnCreate) -> str:
    """Canonical request identity. Quantities are normalised to scale 3, so
    ``2``, ``2.0`` and ``2.000`` are the same request; line order is irrelevant
    (product ids are unique per request)."""
    payload = {"version": 1, "sales_order_id": sales_order_id,
               "items": [{"product_id": i.product_id, "quantity": format(i.quantity, ".3f"), "reason": i.reason}
                         for i in sorted(data.items, key=lambda i: i.product_id)]}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False).encode("utf-8")).hexdigest()


def take_back(db: Session, sales_order_repo: SalesOrderRepository, balance_repo: StockBalanceRepository,
              movement_repo: InventoryMovementRepository, sales_order: SalesOrder, data: SalesReturnCreate,
              current_user: Any, operation_key: str) -> SalesReturnReceipt:
    """Put sold goods back where they came from. The caller owns the transaction, holds the order's lock,
    has checked that the key is new, and posts the return to the ledger last."""
    returned_items = []

    if sales_order.status not in {"SHIPPED", "COMPLETED"}:
        _raise_error(
            message=(
                "Only completed Sales Order "
                "can be returned"
            ),
            status_code=status.HTTP_409_CONFLICT,
        )

    balance_repo.lock_inventory([item.product_id for item in data.items])

    try:
        receipt = sales_order_repo.create_return_receipt(SalesReturnReceipt(
            sales_order_id=sales_order.id, receipt_number="SRR-" + uuid4().hex,
            operation_key=operation_key, request_fingerprint=_return_fingerprint(sales_order.id, data),
            returned_by_user_id=current_user.id, response_snapshot={}))
    except IntegrityError:
        # Unreachable while the order row lock is held; kept as a backstop so a
        # key collision is a clean 409, never a generic constraint error.
        _raise_error(IDEMPOTENCY_CONFLICT, status.HTTP_409_CONFLICT)

    for return_item in data.items:
        sold_items = (
            sales_order_repo
            .get_order_items_of_product(
                sales_order_id=sales_order.id,
                product_id=return_item.product_id,
            )
        )

        if not sold_items:
            _raise_error(
                message=(
                    f"Product "
                    f"{return_item.product_id} "
                    "not found in this sales order"
                ),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        previously_returned = (
            sales_order_repo.get_returned_quantity(
                so_number=sales_order.so_number,
                product_id=return_item.product_id,
            )
        )

        remaining_returnable = (
            sum(sold.quantity for sold in sold_items)
            - previously_returned
        )

        if (
            return_item.quantity
            > remaining_returnable
        ):
            _raise_error(
                message=(
                    "Return quantity exceeds "
                    "remaining returnable quantity "
                    f"for product "
                    f"{return_item.product_id}. "
                    f"Remaining: "
                    f"{remaining_returnable}"
                ),
                status_code=status.HTTP_409_CONFLICT,
            )

        product = (
            sales_order_repo.get_product_by_id_for_update(
                return_item.product_id
            )
        )

        if product is None:
            _raise_error(
                message="Product not found",
                status_code=status.HTTP_404_NOT_FOUND,
            )

        # =================================================
        # Batch product
        # =================================================
        if product.track_batch:
            allocations = []

            for sold_item in sold_items:
                rows = (
                    sales_order_repo
                    .get_item_allocations(
                        sales_order_id=sales_order.id,
                        sales_order_item_id=sold_item.id,
                    )
                )

                _validate_allocations(
                    allocations=rows,
                    expected_quantity=sold_item.quantity,
                    sales_order_item_id=sold_item.id,
                )

                allocations += [(sold_item, a) for a in rows]

            remaining_previous = (
                previously_returned
            )

            remaining_return = (
                return_item.quantity
            )

            for sold_item, allocation in allocations:
                allocation_quantity = (
                    allocation.quantity
                )

                if (
                    remaining_previous
                    >= allocation_quantity
                ):
                    remaining_previous -= (
                        allocation_quantity
                    )
                    continue

                already_returned_in_allocation = (
                    remaining_previous
                )

                remaining_previous = Decimal("0")

                available_to_restore = (
                    allocation_quantity
                    - already_returned_in_allocation
                )

                quantity_to_restore = min(
                    available_to_restore,
                    remaining_return,
                )

                if quantity_to_restore <= 0:
                    continue

                batch = (
                    sales_order_repo
                    .get_batch_by_id_for_update(
                        allocation.batch_id
                    )
                )

                if batch is None:
                    _raise_error(
                        message=(
                            "Allocated batch not found: "
                            f"{allocation.batch_id}"
                        ),
                        status_code=(
                            status.HTTP_404_NOT_FOUND
                        ),
                    )

                balance = _return_source(db, balance_repo, sales_order_repo, sales_order, sold_item, allocation)

                if balance is None:
                    _raise_error(
                        message=(
                            "Stock balance not found"
                        ),
                        status_code=(
                            status.HTTP_404_NOT_FOUND
                        ),
                    )

                balance_before = (
                    balance.on_hand_qty
                )

                balance.on_hand_qty += (
                    quantity_to_restore
                )

                movement = InventoryMovement(
                    product_id=(
                        return_item.product_id
                    ),
                    batch_id=batch.id,
                    warehouse_id=(
                        balance.warehouse_id
                    ),
                    location_id=(
                        balance.location_id
                    ),
                    movement_type=(
                        "SALES_RETURN"
                    ),
                    quantity=(
                        quantity_to_restore
                    ),
                    balance_before=(
                        balance_before
                    ),
                    balance_after=(
                        balance.on_hand_qty
                    ),
                    reference_type=(
                        "SALES_ORDER"
                    ),
                    reference_id=(
                        sales_order.id
                    ),
                    reference_number=(
                        sales_order.so_number
                    ),
                    remark=(
                        f"Return from "
                        f"{sales_order.so_number}. "
                        f"Reason: "
                        f"{return_item.reason}"
                    ),
                    created_by_user_id=(
                        current_user.id
                    ),
                )

                movement_repo.create(
                    movement
                )

                remaining_return -= (
                    quantity_to_restore
                )

                if remaining_return <= 0:
                    break

            if remaining_return > 0:
                _raise_error(
                    message=(
                        "Return quantity exceeds "
                        "available batch allocation"
                    ),
                    status_code=(
                        status.HTTP_409_CONFLICT
                    ),
                )

        # =================================================
        # Non-batch product
        # =================================================
        else:
            sources = [_return_source(db, balance_repo, sales_order_repo, sales_order, sold)
                       for sold in sold_items]
            balance = sources[0]  # goods without lots are kept in one place

            if any(source is not balance for source in sources):
                _raise_error("Ambiguous non-batch return source")

            if balance is None:
                _raise_error(
                    message=(
                        "Stock balance not found "
                        f"for product {product.id}"
                    ),
                    status_code=(
                        status.HTTP_404_NOT_FOUND
                    ),
                )

            balance_before = (
                balance.on_hand_qty
            )

            balance.on_hand_qty += (
                return_item.quantity
            )

            movement = InventoryMovement(
                product_id=(
                    return_item.product_id
                ),
                batch_id=None,
                warehouse_id=(
                    balance.warehouse_id
                ),
                location_id=(
                    balance.location_id
                ),
                movement_type=(
                    "SALES_RETURN"
                ),
                quantity=(
                    return_item.quantity
                ),
                balance_before=(
                    balance_before
                ),
                balance_after=(
                    balance.on_hand_qty
                ),
                reference_type=(
                    "SALES_ORDER"
                ),
                reference_id=(
                    sales_order.id
                ),
                reference_number=(
                    sales_order.so_number
                ),
                remark=(
                    f"Return from "
                    f"{sales_order.so_number}. "
                    f"Reason: "
                    f"{return_item.reason}"
                ),
                created_by_user_id=(
                    current_user.id
                ),
            )

            movement_repo.create(
                movement
            )

        # =================================================
        # Stock transaction
        # =================================================
        transaction = StockTransaction(
            product_id=return_item.product_id,
            transaction_type=(
                TX_SALE_RETURN
            ),
            quantity=(
                return_item.quantity
            ),
            remark=(
                f"Return from "
                f"{sales_order.so_number}. "
                f"Reason: "
                f"{return_item.reason}"
            ),
        )

        sales_order_repo.create_stock_transaction(
            transaction
        )

        balance_repo.sync_aggregates(product.id, current_user.username)

        returned_items.append(
            {
                "product_id": (
                    return_item.product_id
                ),
                "returned_quantity": (
                    return_item.quantity
                ),
                "previously_returned": (
                    previously_returned
                ),
                "total_returned": (
                    previously_returned
                    + return_item.quantity
                ),
                "remaining_returnable": (
                    remaining_returnable
                    - return_item.quantity
                ),
            }
        )

    audit = AuditLog(
        username=current_user.username,
        action="SALES_RETURN",
        table_name="sales_orders",
        record_id=sales_order.id,
        description=(
            f"Return items from "
            f"{sales_order.so_number}; "
            f"Receipt: {receipt.receipt_number}"
        ),
    )

    db.add(audit)

    # The snapshot is the final, already-encoded response body, so a replay
    # returns exactly what the first call returned.
    result = encode_quantities({
        "sales_order_id": sales_order.id,
        "so_number": sales_order.so_number,
        "returned_items": returned_items,
    })
    receipt.response_snapshot = result
    return receipt


def return_sales_order_items_service(
    db: Session,
    sales_order_repo: SalesOrderRepository,
    balance_repo: StockBalanceRepository,
    movement_repo: InventoryMovementRepository,
    sales_order_id: int,
    data: SalesReturnCreate,
    current_user: Any,
    operation_key: str,
) -> dict:
    """Apply a sales return exactly once per (sales order, Idempotency-Key).

    The sales-order row lock serialises every return of that order, so a
    concurrent request with the same key waits, then finds the committed
    receipt and replays it. The receipt is written in the same transaction as
    the stock mutation: a failed return leaves neither behind.
    """

    fingerprint = _return_fingerprint(sales_order_id, data)

    with UnitOfWork(db):
        sales_order = (
            _get_required_sales_order_for_update(
                sales_order_repo=sales_order_repo,
                sales_order_id=sales_order_id,
            )
        )

        existing = sales_order_repo.get_return_receipt(sales_order.id, operation_key)
        if existing is not None:
            if existing.request_fingerprint != fingerprint:
                _raise_error(IDEMPOTENCY_CONFLICT, status.HTTP_409_CONFLICT)
            return existing.response_snapshot  # replay: no stock, ledger or audit change

        receipt = take_back(db, sales_order_repo, balance_repo, movement_repo, sales_order, data, current_user,
                            operation_key)
        gl_document_posting.document_recorded(db, "SALES_RETURN", receipt.id, current_user)
        result = receipt.response_snapshot

    return result
