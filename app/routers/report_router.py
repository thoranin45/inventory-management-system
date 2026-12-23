from app.core.dependencies import require_warehouse
from app.core.quantity import encode_quantities, quantity_text
from decimal import Decimal
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import Date, cast, func

from app.core.batch_eligibility import business_timezone, business_today, stored_day_bounds
from app.core.config import settings
from app.core.pagination import ListParams, list_params, phase8_json
from app.database import get_db
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from app.models import Product, SalesOrder, StockTransaction, ProductBatch, User
from app.repositories.sales_order_repository import SalesOrderRepository

from fastapi.responses import FileResponse
from openpyxl import Workbook
from starlette.background import BackgroundTask
import os
import uuid

router = APIRouter(dependencies=[Depends(require_warehouse)], prefix="/reports", tags=["Reports"])

# Bound spreadsheet exports so a single request cannot exhaust memory. Callers
# hitting the cap must narrow their filters.
_EXPORT_MAX_ROWS = 50_000
_EXPORT_DIR = "exports"


def _export_guard(row_count: int) -> None:
    if row_count > _EXPORT_MAX_ROWS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Export too large ({row_count} rows > {_EXPORT_MAX_ROWS}); "
                "narrow the filters and retry"
            ),
        )


def _unique_export_path(prefix: str) -> str:
    os.makedirs(_EXPORT_DIR, exist_ok=True)
    return os.path.join(_EXPORT_DIR, f"{prefix}_{uuid.uuid4().hex}.xlsx")


def _cleanup_file(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def _xlsx_response(path: str, download_name: str) -> FileResponse:
    return FileResponse(
        path,
        filename=download_name,
        background=BackgroundTask(_cleanup_file, path),
    )


# Spreadsheet column headers per language. ``lang`` is a display choice only;
# the data and column order are identical in every language.
_EXPORT_HEADERS = {
    "stock": {
        "en": ["Product ID", "SKU", "Product Name", "Stock Qty", "Price", "Stock Value"],
        "th": ["รหัสสินค้า (ID)", "SKU", "ชื่อสินค้า", "จำนวนคงเหลือ", "ราคาต่อหน่วย", "มูลค่าสต็อก"],
    },
    "sales": {
        "en": ["SO Number", "Customer", "Status", "Total Amount", "Created At"],
        "th": ["เลขที่ใบสั่งขาย", "ลูกค้า", "สถานะ", "ยอดรวม", "สร้างเมื่อ"],
    },
    "low-stock": {
        "en": ["Product ID", "SKU", "Product Name", "Stock Qty", "Threshold"],
        "th": ["รหัสสินค้า (ID)", "SKU", "ชื่อสินค้า", "จำนวนคงเหลือ", "เกณฑ์สต็อกต่ำ"],
    },
    "expiring": {
        "en": ["Batch ID", "Product ID", "Lot No", "Quantity", "MFG Date", "Expiry Date", "Days Left"],
        "th": ["รหัสล็อต (ID)", "รหัสสินค้า (ID)", "เลขล็อต", "จำนวน", "วันผลิต", "วันหมดอายุ", "เหลืออีก (วัน)"],
    },
}
_QTY_FORMAT = "#,##0.000"
_MONEY_FORMAT = "#,##0.00"


def _headers(report: str, lang: str) -> list[str]:
    return _EXPORT_HEADERS[report]["th" if lang == "th" else "en"]


def _qty_cell(value: Decimal):
    """A quantity as a real spreadsheet number when a double holds it exactly
    at three places (every realistic quantity), else as exact text — Excel
    keeps only ~15 significant digits and must never show a rounded stock."""
    text = quantity_text(value)
    as_float = float(text)
    if Decimal(repr(as_float)).quantize(Decimal("0.001")) == Decimal(text):
        return as_float
    return text


def _format_columns(ws, formats: dict[int, str]) -> None:
    """Apply number formats to data rows (1-based column -> format)."""
    for row in ws.iter_rows(min_row=2):
        for col, fmt in formats.items():
            cell = row[col - 1]
            if isinstance(cell.value, (int, float, datetime)):
                cell.number_format = fmt


def _report_page(items, total, params, message):
    import math
    return {
        "success": True,
        "message": message,
        "data": {
            "items": phase8_json(items),
            "pagination": {
                "page": params.page,
                "page_size": params.page_size,
                "total_items": total,
                "total_pages": math.ceil(total / params.page_size) if total else 0,
            },
        },
    }


@router.get("/stock-balance")
def stock_balance(db: Session = Depends(get_db)):
    products = db.query(Product).filter(
        Product.is_active == True
    ).all()

    return encode_quantities([
        {
            "product_id": p.id,
            "sku": p.sku,
            "product_name": p.product_name,
            "stock_qty": p.stock_qty,
            "price": float(p.price),
            "stock_value": float(p.price * p.stock_qty),
            "category_id": p.category_id,
        }
        for p in products
    ])


@dataclass
class SalesFilters:
    """The same filters for the sales report's list, totals, chart and workbook."""
    search: str | None
    status: str | None
    date_from: date | None
    date_to: date | None


def sales_filters(
    search: str | None = Query(default=None, max_length=100),
    status: str | None = Query(default=None, max_length=50),
    date_from: date | None = Query(default=None, description="First business day of the order date"),
    date_to: date | None = Query(default=None, description="Last business day of the order date"),
) -> SalesFilters:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="date_from must not be after date_to")
    return SalesFilters((search or "").strip() or None, (status or "").strip() or None, date_from, date_to)


# A draft may never be ordered, and a cancelled order was not a sale.
_NOT_A_SALE = ("DRAFT", "CANCELLED")


def _sales(db: Session, filters: SalesFilters):
    return (SalesOrderRepository(db).list_query(**vars(filters))
            .filter(SalesOrder.status.notin_(_NOT_A_SALE)))


@router.get("/sales-summary")
def sales_summary(db: Session = Depends(get_db), filters: SalesFilters = Depends(sales_filters)):
    """How many orders were sold and for how much, without drafts and cancelled ones."""
    total_orders, total_sales_amount = _sales(db, filters).with_entities(
        func.count(SalesOrder.id), func.coalesce(func.sum(SalesOrder.total_amount), 0)).one()

    return {
        "total_orders": total_orders,
        "total_sales_amount": float(total_sales_amount)
    }


@router.get("/stock-movement")
def stock_movement(
    db: Session = Depends(get_db),
    transaction_type: str | None = Query(default=None),
    date_from: date | datetime | None = Query(default=None, description="A business day (also when the time is 00:00:00), or an instant"),
    date_to: date | datetime | None = Query(default=None, description="A business day, included (also when the time is 00:00:00), or an instant"),
    params: ListParams = Depends(list_params),
    current_user: User = Depends(require_warehouse),
):
    """Bounded StockTransaction history (Phase 8: no longer dumps the whole table).

    Phase 14C: adjustment remarks are filtered through the shared
    adjustment-visibility policy. Same keys and shape as before."""
    from app.services import adjustment_visibility as visibility

    query = db.query(StockTransaction)
    if transaction_type:
        query = query.filter(StockTransaction.transaction_type == transaction_type)
    if isinstance(date_from, datetime):
        query = query.filter(StockTransaction.created_at >= date_from)
    elif date_from is not None:
        query = query.filter(StockTransaction.created_at >= stored_day_bounds(date_from)[0])
    if isinstance(date_to, datetime):
        query = query.filter(StockTransaction.created_at <= date_to)
    elif date_to is not None:
        query = query.filter(StockTransaction.created_at < stored_day_bounds(date_to)[1])
    total = query.count()
    rows = (
        query.order_by(StockTransaction.created_at.desc(), StockTransaction.id.desc())
        .offset((params.page - 1) * params.page_size)
        .limit(params.page_size)
        .all()
    )
    requests = visibility.requests_for_transactions(db, rows)
    return _report_page(
        [
            {
                "id": t.id,
                "product_id": t.product_id,
                "transaction_type": t.transaction_type,
                "quantity": t.quantity,
                "remark": visibility.transaction_remark(current_user, t, requests).remark,
                "created_at": getattr(t, "created_at", None),
            }
            for t in rows
        ],
        total,
        params,
        "Stock movement report",
    )


@router.get("/operational-stock")
def operational_stock_report(
    db: Session = Depends(get_db),
    params: ListParams = Depends(list_params),
):
    """Per-product owned vs operational-available vs expired vs near-expiry vs transit."""
    from app.repositories.product_repository import ProductRepository
    from app.repositories.stock_balance_repository import StockBalanceRepository
    from app.services.product_service import enrich_products, _PRODUCT_SORTS
    from app.core.pagination import paginate, resolve_ordering

    repo = ProductRepository(db)
    ordering = resolve_ordering(params, _PRODUCT_SORTS, "id", Product.id)
    items, total = paginate(repo.list_query(search=params.search), params, ordering)
    rows = enrich_products(
        StockBalanceRepository(db), items, business_today(), settings.near_expiry_days
    )
    return _report_page(rows, total, params, "Operational stock report")


@router.get("/low-stock-operational")
def low_stock_operational_report(db: Session = Depends(get_db)):
    from app.repositories.stock_balance_repository import StockBalanceRepository
    from app.services.attention_service import _low_stock_products, _low_stock_threshold

    rows = _low_stock_products(db, StockBalanceRepository(db), business_today())
    return encode_quantities({
        "items": [
            {
                "product_id": p.id,
                "sku": p.sku,
                "product_name": p.product_name,
                "operational_available_quantity": avail,
                "threshold": _low_stock_threshold(p),
            }
            for p, avail in rows
        ]
    })


def _batch_rows(db, batches, today):
    from app.core import batch_eligibility
    from app.models import Product, Unit

    # UI pack 3c (additive): name, SKU and unit of each lot's product, so a
    # list of lots reads "140.000 ถุง" without a second lookup. One query.
    ids = {b.product_id for b in batches}
    products = {
        row.id: row
        for row in db.query(Product.id, Product.sku, Product.product_name, Unit.name.label("unit_name"))
        .outerjoin(Unit, Unit.id == Product.base_unit_id)
        .filter(Product.id.in_(ids))
        .all()
    } if ids else {}
    return [
        {
            "batch_id": b.id,
            "product_id": b.product_id,
            "lot_no": b.lot_no,
            "quantity": b.quantity,
            "expiry_date": b.expiry_date,
            "days_to_expiry": batch_eligibility.days_to_expiry(b, today),
            "sku": getattr(products.get(b.product_id), "sku", None),
            "product_name": getattr(products.get(b.product_id), "product_name", None),
            "unit_name": getattr(products.get(b.product_id), "unit_name", None),
        }
        for b in batches
    ]


@router.get("/expired-stock")
def expired_stock_report(db: Session = Depends(get_db)):
    from app.repositories.dashboard_repository import DashboardRepository

    today = business_today()
    return encode_quantities(
        {"items": _batch_rows(db, DashboardRepository(db).get_expired_batches(today), today)}
    )


@router.get("/near-expiry-stock")
def near_expiry_stock_report(
    db: Session = Depends(get_db),
    days: int = Query(default=None, ge=1, le=3650),
):
    from app.repositories.dashboard_repository import DashboardRepository

    today = business_today()
    window = today + timedelta(days=days or settings.near_expiry_days)
    batches = DashboardRepository(db).get_batches_expiring_between(today, window)
    return encode_quantities({"items": _batch_rows(db, batches, today)})


@router.get("/in-transit-stock")
def in_transit_stock_report(db: Session = Depends(get_db)):
    from app.repositories.stock_balance_repository import StockBalanceRepository

    rows = StockBalanceRepository(db).in_transit_query().all()
    return encode_quantities({
        "items": [
            {
                "id": r.id,
                "product_id": r.product_id,
                "batch_id": r.batch_id,
                "warehouse_id": r.warehouse_id,
                "location_id": r.location_id,
                "on_hand_qty": r.on_hand_qty,
            }
            for r in rows
        ]
    })

@router.get("/low-stock")
def low_stock_report(
    threshold: Decimal = Decimal("10.000"),
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db)
):
    products = db.query(Product).filter(
        Product.is_active == True,
        Product.stock_qty <= threshold
    ).all()

    return encode_quantities([
        {
            "product_id": p.id,
            "sku": p.sku,
            "product_name": p.product_name,
            "stock_qty": p.stock_qty,
            "threshold": threshold
        }
        for p in products
    ])

@router.get("/expiring")
def expiring_report(
    days: int = 90,
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db)
):
    today = business_today()
    target_date = today + timedelta(days=days)

    batches = db.query(ProductBatch).filter(
        ProductBatch.quantity > 0,
        ProductBatch.expiry_date >= today,
        ProductBatch.expiry_date <= target_date,
    ).order_by(
        ProductBatch.expiry_date.asc()
    ).all()

    return encode_quantities([
        {
            "batch_id": b.id,
            "product_id": b.product_id,
            "lot_no": b.lot_no,
            "quantity": b.quantity,
            "mfg_date": b.mfg_date,
            "expiry_date": b.expiry_date,
            "days_left": (b.expiry_date - today).days
        }
        for b in batches
    ])

@router.get("/chart/sales")
def sales_chart(db: Session = Depends(get_db), filters: SalesFilters = Depends(sales_filters)):
    """Sales per business day, counted as in the summary."""
    # stored as UTC without its zone: name the zone, then read the business day
    day = cast(func.timezone(settings.timezone, func.timezone("UTC", SalesOrder.created_at)), Date)
    data = _sales(db, filters).with_entities(
        day.label("date"),
        func.count(SalesOrder.id).label("orders"),
        func.coalesce(func.sum(SalesOrder.total_amount), 0).label("sales")
    ).group_by(day).order_by(day).all()

    return encode_quantities([
        {
            "date": str(row.date),
            "orders": row.orders,
            "sales": float(row.sales)
        }
        for row in data
    ])


@router.get("/chart/stock")
def stock_chart(
    db: Session = Depends(get_db),
    limit: int = Query(default=20, ge=1, le=100),
):
    products = db.query(Product).filter(
        Product.is_active == True
    ).order_by(
        Product.stock_qty.desc(), Product.id.asc()
    ).limit(limit).all()

    return encode_quantities([
        {
            "product_name": p.product_name,
            "stock_qty": p.stock_qty
        }
        for p in products
    ])


@router.get("/chart/expiry")
def expiry_chart(
    db: Session = Depends(get_db),
    limit: int = Query(default=50, ge=1, le=200),
):
    from app.core import batch_eligibility

    today = business_today()
    near_cutoff = today + timedelta(days=settings.near_expiry_days)
    batches = db.query(ProductBatch).filter(
        ProductBatch.quantity > 0
    ).order_by(
        ProductBatch.expiry_date.asc().nulls_last(), ProductBatch.id.asc()
    ).limit(limit).all()

    def series(b):
        if b.expiry_date is None:
            return "no_expiry"
        if b.expiry_date < today:
            return "expired"
        if b.expiry_date <= near_cutoff:
            return "near_expiry"
        return "eligible"

    return encode_quantities([
        {
            "batch_id": b.id,
            "product_id": b.product_id,
            "lot_no": b.lot_no,
            "quantity": b.quantity,
            "expiry_date": str(b.expiry_date),
            "series": series(b),
        }
        for b in batches
    ])


@router.get("/sales")
def sales_report(
    db: Session = Depends(get_db),
    params: ListParams = Depends(list_params),
    filters: SalesFilters = Depends(sales_filters),
):
    from app.services.sales_order_service import get_sales_orders_service

    return get_sales_orders_service(SalesOrderRepository(db), params,
                                    date_from=filters.date_from, date_to=filters.date_to)


@router.get("/purchase-orders")
def purchase_orders_report(
    db: Session = Depends(get_db),
    params: ListParams = Depends(list_params),
):
    from app.repositories.purchase_order_repository import PurchaseOrderRepository
    from app.services.purchase_order_service import get_purchase_orders_service

    return get_purchase_orders_service(PurchaseOrderRepository(db), params)


@router.get("/transfers")
def transfers_report(
    db: Session = Depends(get_db),
    params: ListParams = Depends(list_params),
):
    from app.repositories.inventory_transfer_repository import InventoryTransferRepository
    from app.services.inventory_transfer_service import get_inventory_transfers_service

    return get_inventory_transfers_service(InventoryTransferRepository(db), params)

# --------------------------------------------------------------------------
# Spreadsheet exports
#
# Phase 9: every export writes to a per-request unique file (no shared
# ``exports/stock_report.xlsx`` that concurrent callers can corrupt or read
# across users), streams it back, then deletes it via a BackgroundTask. Row
# counts are bounded.
# --------------------------------------------------------------------------

@router.get("/export/stock")
def export_stock_report(
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db)
):
    base = db.query(Product).filter(Product.is_active == True)
    _export_guard(base.count())
    products = base.all()

    file_path = _unique_export_path("stock_report")
    wb = Workbook()
    ws = wb.active
    ws.title = "Stock Report"
    ws.append(_headers("stock", lang))
    for p in products:
        ws.append([
            p.id,
            p.sku,
            p.product_name,
            _qty_cell(p.stock_qty),
            float(p.price),
            float(p.price * p.stock_qty),
        ])
    _format_columns(ws, {4: _QTY_FORMAT, 5: _MONEY_FORMAT, 6: _MONEY_FORMAT})
    wb.save(file_path)
    return _xlsx_response(file_path, "stock_report.xlsx")


@router.get("/export/sales")
def export_sales_report(
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db),
    filters: SalesFilters = Depends(sales_filters),
):
    """The orders the report lists with the same filters, every status."""
    repo = SalesOrderRepository(db)
    base = repo.list_query(**vars(filters))
    _export_guard(base.count())
    orders = base.order_by(SalesOrder.created_at, SalesOrder.id).all()
    names = repo.customer_names(list({so.customer_id for so in orders if so.customer_id}))
    zone = business_timezone()

    file_path = _unique_export_path("sales_report")
    wb = Workbook()
    ws = wb.active
    ws.title = "Sales Report"
    ws.append(_headers("sales", lang))
    for so in orders:
        ws.append([
            so.so_number,
            names.get(so.customer_id),
            so.status,
            float(so.total_amount),
            so.created_at.replace(tzinfo=timezone.utc).astimezone(zone).replace(tzinfo=None),  # local time, as a real date
        ])
    _format_columns(ws, {4: _MONEY_FORMAT, 5: "yyyy-mm-dd hh:mm"})
    wb.save(file_path)
    return _xlsx_response(file_path, "sales_report.xlsx")


@router.get("/export/low-stock")
def export_low_stock_report(
    threshold: Decimal = Decimal("10.000"),
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db)
):
    base = db.query(Product).filter(
        Product.is_active == True,
        Product.stock_qty <= threshold,
    )
    _export_guard(base.count())
    products = base.all()

    file_path = _unique_export_path("low_stock_report")
    wb = Workbook()
    ws = wb.active
    ws.title = "Low Stock Report"
    ws.append(_headers("low-stock", lang))
    for p in products:
        ws.append([
            p.id,
            p.sku,
            p.product_name,
            _qty_cell(p.stock_qty),
            float(threshold),
        ])
    _format_columns(ws, {4: _QTY_FORMAT, 5: _QTY_FORMAT})
    wb.save(file_path)
    return _xlsx_response(file_path, "low_stock_report.xlsx")


@router.get("/export/expiring")
def export_expiring_report(
    days: int = 90,
    lang: str = Query("en", pattern="^(en|th)$"),
    db: Session = Depends(get_db)
):
    today = business_today()
    target_date = today + timedelta(days=days)

    base = db.query(ProductBatch).filter(
        ProductBatch.quantity > 0,
        ProductBatch.expiry_date >= today,
        ProductBatch.expiry_date <= target_date,
    )
    _export_guard(base.count())
    batches = base.order_by(ProductBatch.expiry_date.asc()).all()

    file_path = _unique_export_path("expiring_report")
    wb = Workbook()
    ws = wb.active
    ws.title = "Expiring Report"
    ws.append(_headers("expiring", lang))
    for b in batches:
        ws.append([
            b.id,
            b.product_id,
            b.lot_no,
            _qty_cell(b.quantity),
            str(b.mfg_date),
            str(b.expiry_date),
            (b.expiry_date - today).days,
        ])
    _format_columns(ws, {4: _QTY_FORMAT})
    wb.save(file_path)
    return _xlsx_response(file_path, "expiring_report.xlsx")
