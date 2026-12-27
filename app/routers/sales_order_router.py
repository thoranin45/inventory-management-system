from typing import Annotated, Literal

from app.core.dependencies import require_warehouse

from fastapi import (
    APIRouter,
    Depends,
    Header,
    Query,
)
from fastapi.responses import Response

from app.core.dependencies import (
    DatabaseSession,
    InventoryMovementRepositoryDependency,
    SalesOrderRepositoryDependency,
    StockBalanceRepositoryDependency,
    require_admin,
)
from app.core.response import success_response
from app.services import line_order_service, order_payment_service, shipping_papers
from app.services.company_profile_service import sender_block
from app.core.pagination import ListParams, list_params, phase8_json
from app.models import User
from app.schemas.sales_order_schema import (
    SalesOrderCreate, SalesOrderDelivery, SalesOrderDetails, SalesOrderPaid, CompleteFulfillment, FulfillmentScan,
    FulfillmentUndo, ShipTo,
)
from app.schemas.sales_return_schema import (
    SalesReturnCreate,
)
from app.services.fulfillment_holder_service import release_fulfillment_service, take_over_fulfillment_service
from app.services.product_unit_service import LINE_UNIT
from app.services.sales_order_service import (
    cancel_sales_order_service,
    create_sales_order_service,
    get_sales_order_service,
    get_sales_orders_service,
    return_sales_order_items_service,
    sellable_stock_service,
    ship_in_one_step_service,
    ship_sales_order_service,
    confirm_sales_order_service, fulfillment_transition_service, scan_fulfillment_service,
    undo_fulfillment_service,
    update_delivery_service,
    update_details_service,
    update_sales_order_service,
    update_ship_to_service,
)


router = APIRouter(dependencies=[Depends(require_warehouse)],
    prefix="/sales-orders",
    tags=["Sales Orders"],
)

# Optional on scans and undos: a repeat with the same key counts once.
ScanKey = Annotated[str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128,
                                       pattern=r"^[A-Za-z0-9._:-]+$")]


@router.post("/")
def create_sales_order(
    data: SalesOrderCreate,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    balance_repo: StockBalanceRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    result = create_sales_order_service(
        db=db,
        sales_order_repo=sales_order_repo,
        balance_repo=balance_repo,
        data=data,
        current_user=current_user,
    )

    return success_response(
        "Sales Order Created",
        result,
    )


@router.get("/")
def get_sales_orders(
    sales_order_repo: SalesOrderRepositoryDependency,
    params: ListParams = Depends(list_params),
    channel: str | None = Query(default=None, max_length=100, description="C1: sales channel(s), comma separated"),
):
    return get_sales_orders_service(sales_order_repo=sales_order_repo, params=params, channel=channel)


@router.get("/availability")
def sellable_stock(
    balance_repo: StockBalanceRepositoryDependency,
    product_ids: Annotated[str, Query(pattern=r"^\d{1,9}(,\d{1,9}){0,99}$", description="Product ids, comma separated")],
):
    """How much of each product an order could reserve now."""
    ids = sorted({int(i) for i in product_ids.split(",")})
    return success_response("Stock available to sell", sellable_stock_service(balance_repo, ids))


@router.get("/{sales_order_id}")
def get_sales_order(
    sales_order_id: int,
    sales_order_repo: SalesOrderRepositoryDependency,
):
    result = get_sales_order_service(
        sales_order_repo=sales_order_repo,
        sales_order_id=sales_order_id,
    )

    return success_response(
        "Sales Order Retrieved",
        result,
    )


@router.get("/{sales_order_id}/packing-slip-data")
def packing_slip_data(
    sales_order_id: int,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
):
    order = get_sales_order_service(
        sales_order_repo=sales_order_repo, sales_order_id=sales_order_id
    )
    ship_to = order.get("ship_to") or {}  # C1: the order's ship-to (older orders: the customer's)
    return success_response("Packing slip data", {
        "so_number": order["so_number"],
        "status": order["status"],
        "created_at": order["created_at"],
        "shipment_number": order.get("shipment_number"),
        **{name: order[name] for name in ("customer_reference", "promised_date", "carrier", "tracking_number")},
        "sender": sender_block(db),  # UI pack 3c
        "customer": {
            "id": order["customer_id"],
            "name": ship_to.get("name"),
            "address": ship_to.get("address"),
            "phone": ship_to.get("phone"),
            "note": ship_to.get("note"),
        },
        "items": [
            {
                "product_id": item["product_id"],
                "quantity": item["quantity"],
                **{key: item[key] for key in LINE_UNIT},
                "batch_allocations": item["batch_allocations"],
                "fulfillment_allocations": item["fulfillment_allocations"],
            }
            for item in order["items"]
        ],
    })


@router.get("/{sales_order_id}/shipping-label-data")
def shipping_label_data(
    sales_order_id: int,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
):
    order = get_sales_order_service(
        sales_order_repo=sales_order_repo, sales_order_id=sales_order_id
    )
    ship_to = order.get("ship_to") or {}  # C1: the order's ship-to (older orders: the customer's)
    return success_response("Shipping label data", {
        "so_number": order["so_number"],
        "shipment_number": order.get("shipment_number"),
        "status": order["status"],
        "shipped_at": order.get("shipped_at"),
        "ship_from": sender_block(db),  # UI pack 3c
        "ship_to": {
            "name": ship_to.get("name"),
            "address": ship_to.get("address"),
            "phone": ship_to.get("phone"),
            "note": ship_to.get("note"),
        },
        "total_quantity": sum(
            (item["quantity"] for item in order["items"]), 0
        ),
        "order_barcode": order["so_number"],
    })


def _paper(content: bytes, name: str) -> Response:
    return Response(content=content, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{name}.pdf"', "Cache-Control": "no-store"})


@router.get("/{sales_order_id}/packing-slip/pdf", response_class=Response)
def packing_slip_pdf(sales_order_id: int, db: DatabaseSession, sales_order_repo: SalesOrderRepositoryDependency):
    """The packing slip to put in the box (A4)."""
    order = get_sales_order_service(sales_order_repo=sales_order_repo, sales_order_id=sales_order_id)
    return _paper(shipping_papers.packing_slip_pdf(db, order), f"{order['so_number']}-packing-slip")


@router.get("/{sales_order_id}/shipping-label/pdf", response_class=Response)
def shipping_label_pdf(sales_order_id: int, db: DatabaseSession, sales_order_repo: SalesOrderRepositoryDependency):
    """The shipping label (one 100 x 150 mm page)."""
    order = get_sales_order_service(sales_order_repo=sales_order_repo, sales_order_id=sales_order_id)
    return _paper(shipping_papers.shipping_label_pdf(db, order), f"{order['so_number']}-label")


@router.put("/{sales_order_id}")
def update_sales_order(
    sales_order_id: int,
    data: SalesOrderCreate,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    """Write a draft again from the start: the same body as a new order."""
    return success_response("Sales Order Updated", update_sales_order_service(
        db=db, sales_order_repo=sales_order_repo, sales_order_id=sales_order_id, data=data, current_user=current_user))


@router.put("/{sales_order_id}/details")
def update_details(
    sales_order_id: int,
    data: SalesOrderDetails,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    """The customer's PO number, the promised date and our notes."""
    return success_response("Order details updated", update_details_service(
        db=db, sales_order_repo=sales_order_repo, sales_order_id=sales_order_id, data=data, current_user=current_user))


@router.put("/{sales_order_id}/delivery")
def update_delivery(
    sales_order_id: int,
    data: SalesOrderDelivery,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_warehouse),
):
    """The courier and the tracking number, by whoever hands the parcel over."""
    return success_response("Delivery updated", update_delivery_service(
        db=db, sales_order_repo=sales_order_repo, sales_order_id=sales_order_id, data=data, current_user=current_user))


@router.get("/{sales_order_id}/line")
def order_line_news(sales_order_id: int, db: DatabaseSession):
    """What the customer was told about this order in LINE, and what can be told now."""
    return success_response("LINE messages retrieved", phase8_json(line_order_service.order_news_service(db, sales_order_id)))


@router.post("/{sales_order_id}/line/{kind}")
def send_order_line_news(sales_order_id: int, kind: Literal["total", "shipped"], db: DatabaseSession,
                         user: User = Depends(require_admin)):
    """Queue one message to the customer. The same words again are not sent twice."""
    return success_response("Message queued", phase8_json(
        line_order_service.send_order_news_service(db, sales_order_id, kind, user)))


@router.put("/{sales_order_id}/paid")
def mark_paid(
    sales_order_id: int,
    data: SalesOrderPaid,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    """The customer has paid. A mark on the order: nothing is posted, the receipt is still made on the invoice."""
    order_payment_service.mark_paid_service(db, sales_order_id, data, current_user)
    return success_response("Order marked as paid", get_sales_order_service(sales_order_repo, sales_order_id))


@router.delete("/{sales_order_id}/paid")
def clear_paid(
    sales_order_id: int,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    order_payment_service.clear_paid_service(db, sales_order_id, current_user)
    return success_response("Paid mark removed", get_sales_order_service(sales_order_repo, sales_order_id))


@router.put("/{sales_order_id}/ship-to")
def update_ship_to(
    sales_order_id: int,
    data: ShipTo,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    current_user: User = Depends(require_admin),
):
    """C1: change who and where an order ships to, until it has shipped."""
    return success_response(
        "Ship-to updated",
        update_ship_to_service(db=db, sales_order_repo=sales_order_repo, sales_order_id=sales_order_id,
                               data=data, current_user=current_user),
    )


@router.put("/{sales_order_id}/cancel")
def cancel_sales_order(
    sales_order_id: int,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    balance_repo: StockBalanceRepositoryDependency,
    current_user: User = Depends(require_warehouse),
):
    result = cancel_sales_order_service(
        db=db,
        sales_order_repo=sales_order_repo,
        balance_repo=balance_repo,
        sales_order_id=sales_order_id,
        current_user=current_user,
    )

    return success_response(
        "Sales Order Cancelled",
        result,
    )

@router.post("/{sales_order_id}/return")
def return_sales_order_items(
    sales_order_id: int,
    data: SalesReturnCreate,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    balance_repo: StockBalanceRepositoryDependency,
    movement_repo: InventoryMovementRepositoryDependency,
    # V1-H1: required, same rules as PO/transfer receiving. Missing/invalid -> 422.
    operation_key: str = Header(..., alias="Idempotency-Key", min_length=1, max_length=128,
                                pattern=r"^[A-Za-z0-9._:-]+$"),
    current_user: User = Depends(require_warehouse),
):
    result = return_sales_order_items_service(
        db=db,
        sales_order_repo=sales_order_repo,
        balance_repo=balance_repo,
        movement_repo=movement_repo,
        sales_order_id=sales_order_id,
        data=data,
        current_user=current_user,
        operation_key=operation_key,
    )

    return success_response(
        "Sales return completed",
        result,
    )

@router.post("/{sales_order_id}/ship")
def ship_sales_order(
    sales_order_id: int,
    db: DatabaseSession,
    sales_order_repo: SalesOrderRepositoryDependency,
    balance_repo: StockBalanceRepositoryDependency,
    movement_repo: InventoryMovementRepositoryDependency,
    current_user: User = Depends(require_warehouse),
):
    result = ship_sales_order_service(
        db=db,
        sales_order_repo=sales_order_repo,
        balance_repo=balance_repo,
        movement_repo=movement_repo,
        sales_order_id=sales_order_id,
        current_user=current_user,
    )

    return success_response(
        "Sales Order Shipped",
        result,
    )


@router.post("/{sales_order_id}/ship-in-one-step")
def ship_in_one_step(sales_order_id: int, db: DatabaseSession,
                     sales_order_repo: SalesOrderRepositoryDependency,
                     balance_repo: StockBalanceRepositoryDependency,
                     movement_repo: InventoryMovementRepositoryDependency,
                     current_user: User = Depends(require_admin)):
    """Small orders: confirm, pick, pack and ship at once, without scanning. Admin only."""
    return success_response("Sales Order Shipped", ship_in_one_step_service(
        db, sales_order_repo, balance_repo, movement_repo, sales_order_id, current_user))


# Fulfillment actions retain the router's Phase 1 authentication boundary.


@router.post("/{sales_order_id}/confirm")
def confirm_sales_order(sales_order_id: int, db: DatabaseSession,
                        sales_order_repo: SalesOrderRepositoryDependency,
                        balance_repo: StockBalanceRepositoryDependency,
                        current_user: User = Depends(require_admin)):
    return success_response("Sales Order Confirmed", confirm_sales_order_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user))


@router.post("/{sales_order_id}/start-picking")
def start_picking(sales_order_id: int, db: DatabaseSession,
                  sales_order_repo: SalesOrderRepositoryDependency,
                  balance_repo: StockBalanceRepositoryDependency,
                  current_user: User = Depends(require_warehouse)):
    return success_response("Picking Started", fulfillment_transition_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, "start-picking"))


@router.post("/{sales_order_id}/complete-picking")
def complete_picking(sales_order_id: int, data: CompleteFulfillment, db: DatabaseSession,
                     sales_order_repo: SalesOrderRepositoryDependency,
                     balance_repo: StockBalanceRepositoryDependency,
                     current_user: User = Depends(require_warehouse)):
    return success_response("Picking Completed", fulfillment_transition_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, "complete-picking", data))


@router.post("/{sales_order_id}/complete-packing")
def complete_packing(sales_order_id: int, data: CompleteFulfillment, db: DatabaseSession,
                     sales_order_repo: SalesOrderRepositoryDependency,
                     balance_repo: StockBalanceRepositoryDependency,
                     current_user: User = Depends(require_warehouse)):
    return success_response("Packing Completed", fulfillment_transition_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, "complete-packing", data))


@router.post("/{sales_order_id}/scan-pick")
def scan_pick(sales_order_id: int, data: FulfillmentScan, db: DatabaseSession,
              sales_order_repo: SalesOrderRepositoryDependency,
              balance_repo: StockBalanceRepositoryDependency,
              current_user: User = Depends(require_warehouse),
              operation_key: ScanKey = None):
    return success_response("Picking Progress", scan_fulfillment_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, data,
        operation_key=operation_key))


@router.post("/{sales_order_id}/scan-pack")
def scan_pack(sales_order_id: int, data: FulfillmentScan, db: DatabaseSession,
              sales_order_repo: SalesOrderRepositoryDependency,
              balance_repo: StockBalanceRepositoryDependency,
              current_user: User = Depends(require_warehouse),
              operation_key: ScanKey = None):
    return success_response("Packing Progress", scan_fulfillment_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing=True,
        operation_key=operation_key))


@router.post("/{sales_order_id}/undo-pick")
def undo_pick(sales_order_id: int, data: FulfillmentUndo, db: DatabaseSession,
              sales_order_repo: SalesOrderRepositoryDependency,
              balance_repo: StockBalanceRepositoryDependency,
              current_user: User = Depends(require_warehouse),
              operation_key: ScanKey = None):
    return success_response("Pick Undone", undo_fulfillment_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, data,
        operation_key=operation_key))


@router.post("/{sales_order_id}/undo-pack")
def undo_pack(sales_order_id: int, data: FulfillmentUndo, db: DatabaseSession,
              sales_order_repo: SalesOrderRepositoryDependency,
              balance_repo: StockBalanceRepositoryDependency,
              current_user: User = Depends(require_warehouse),
              operation_key: ScanKey = None):
    return success_response("Pack Undone", undo_fulfillment_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, data, packing=True,
        operation_key=operation_key))


@router.post("/{sales_order_id}/fulfillment/release")
def release_fulfillment(sales_order_id: int, db: DatabaseSession, sales_order_repo: SalesOrderRepositoryDependency,
                        current_user: User = Depends(require_warehouse)):
    """The holder, or an admin, frees the order for the next worker."""
    return success_response("Order Released", release_fulfillment_service(
        db, sales_order_repo, sales_order_id, current_user))


@router.post("/{sales_order_id}/fulfillment/takeover")
def take_over_fulfillment(sales_order_id: int, db: DatabaseSession, sales_order_repo: SalesOrderRepositoryDependency,
                          current_user: User = Depends(require_admin)):
    return success_response("Order Taken Over", take_over_fulfillment_service(
        db, sales_order_repo, sales_order_id, current_user))


@router.post("/{sales_order_id}/complete")
def complete_sales_order(sales_order_id: int, db: DatabaseSession,
                         sales_order_repo: SalesOrderRepositoryDependency,
                         balance_repo: StockBalanceRepositoryDependency,
                         current_user: User = Depends(require_admin)):
    return success_response("Sales Order Completed", fulfillment_transition_service(
        db, sales_order_repo, balance_repo, sales_order_id, current_user, "complete"))
