"""F4a: cost capture, cost of goods sold (COGS) and the gross-profit report.

Where a unit cost comes from:

- Batch-tracked product: the lot's ``unit_cost``. A PO receipt sets it to the
  PO line price (a lot is received exactly once, so one lot = one PO line).
- Product without batches: ``products.average_cost``, a moving weighted
  average of PO receipt prices, updated in the receiving transaction.
- Otherwise the product's ``standard_cost`` when it is above 0, else the
  cost is UNKNOWN. An unknown cost is reported as missing, never as 0.

The not-VAT-registered business pays supplier VAT as part of cost, so the PO
price is the full unit cost.

When an order ships, each allocation freezes its unit cost and source
(``PO``, ``AVERAGE``, ``STANDARD`` or ``UNKNOWN``). Later price changes
never change past profit.

Gross profit (invoice basis): every ISSUED invoice with ``issue_date`` in the
range, with all of its ISSUED adjustment notes.

- Revenue of a line = its total minus its issued adjustments, without VAT
  (scaled by vat_base / net when VAT applies; factor 1 when not registered).
- COGS of a line = the frozen cost of what was shipped for that order line
  and not returned. Delivery and service lines have no goods, so no cost and
  no quantity: what the business pays a carrier is an expense, not COGS. Returns take quantity from the allocations in id order,
  exactly as the sales-return service restores stock.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.money import round_money
from app.core.pagination import phase8_json
from app.models import (
    AdjustmentNote,
    AdjustmentNoteItem,
    Customer,
    Invoice,
    InvoiceItem,
    Product,
    ProductBatch,
    SalesOrder,
    SalesOrderBatchAllocation,
    SalesOrderItem,
    StockTransaction,
)

COST_STEP = Decimal("0.0001")
QTY_STEP = Decimal("0.001")
ZERO = Decimal("0.00")
GROUPS = ("month", "customer", "product", "invoice")
MAX_RANGE_DAYS = 366 * 5


def _cost(value: Decimal) -> Decimal:
    return value.quantize(COST_STEP, rounding=ROUND_HALF_UP)


# ------------------------------------------------------------------ capture


def record_receipt_cost(product: Product, batch: ProductBatch | None, quantity: Decimal, unit_price: Decimal,
                        on_hand_before: Decimal) -> None:
    """Called by the PO receipt, inside its transaction, before stock is added.

    ``on_hand_before`` is the product's on-hand quantity before this line.
    The caller holds the product row lock, so the average is serialised.
    """
    price = Decimal(unit_price)
    if batch is not None:
        batch.unit_cost = _cost(price)
        return
    previous = product.average_cost
    if previous is None and product.standard_cost and Decimal(product.standard_cost) > 0:
        previous = Decimal(product.standard_cost)
    before = Decimal(on_hand_before or 0)
    if previous is None or before <= 0:
        product.average_cost = _cost(price)
    else:
        product.average_cost = _cost((before * Decimal(previous) + quantity * price) / (before + quantity))


def unit_cost_for(product: Product, batch: ProductBatch | None) -> tuple[Decimal | None, str]:
    """The cost one unit would take if it shipped now, and where it came from."""
    if batch is not None and batch.unit_cost is not None:
        return Decimal(batch.unit_cost), "PO"
    if batch is None and product.average_cost is not None:
        return Decimal(product.average_cost), "AVERAGE"
    if product.standard_cost is not None and Decimal(product.standard_cost) > 0:
        return _cost(Decimal(product.standard_cost)), "STANDARD"
    return None, "UNKNOWN"


def snapshot_shipment_costs(db: Session, allocations: list[SalesOrderBatchAllocation]) -> None:
    """Freeze the unit cost of every allocation of an order that is shipping now."""
    products = {p.id: p for p in db.execute(
        select(Product).where(Product.id.in_({a.product_id for a in allocations}))).scalars()}
    batch_ids = {a.batch_id for a in allocations if a.batch_id is not None}
    batches = {b.id: b for b in db.execute(
        select(ProductBatch).where(ProductBatch.id.in_(batch_ids))).scalars()} if batch_ids else {}
    for allocation in allocations:
        cost, source = unit_cost_for(products[allocation.product_id], batches.get(allocation.batch_id))
        allocation.unit_cost = cost
        allocation.cost_source = source


# ------------------------------------------------------------------ COGS


@dataclass
class LineCost:
    cogs: Decimal = Decimal("0")
    sold_quantity: Decimal = Decimal("0")       # shipped minus returned
    missing_quantity: Decimal = Decimal("0")    # part of sold_quantity with no known cost
    sources: set[str] = field(default_factory=set)


def _returned_quantities(db: Session, so_numbers: dict[int, str], product_ids: set[int]) -> dict[tuple[int, int], Decimal]:
    """Returned quantity per (sales order id, product id), from SALE_RETURN transactions.

    Same source as the sales-return service (remark ``Return from <SO>. ...``).
    """
    if not so_numbers or not product_ids:
        return {}
    by_number = {number: order_id for order_id, number in so_numbers.items() if number}
    rows = db.execute(
        select(StockTransaction.product_id, StockTransaction.quantity, StockTransaction.remark)
        .where(StockTransaction.transaction_type == "SALE_RETURN", StockTransaction.product_id.in_(product_ids))
    ).all()
    out: dict[tuple[int, int], Decimal] = defaultdict(Decimal)
    for product_id, quantity, remark in rows:
        if not remark or not remark.startswith("Return from "):
            continue
        number = remark[len("Return from "):].split(".", 1)[0]
        order_id = by_number.get(number)
        if order_id is not None:
            out[(order_id, product_id)] += Decimal(quantity)
    return out


def line_costs(db: Session, invoices: list[Invoice]) -> dict[int, LineCost]:
    """COGS per invoice item id for the given invoices (bulk, no per-line queries)."""
    order_ids = {inv.sales_order_id for inv in invoices if inv.sales_order_id is not None}
    if not order_ids:
        return {}
    so_numbers = dict(db.execute(select(SalesOrder.id, SalesOrder.so_number)
                                 .where(SalesOrder.id.in_(order_ids))).all())
    so_items = {(row.sales_order_id, row.product_id, row.unit_factor): row for row in db.execute(
        select(SalesOrderItem).where(SalesOrderItem.sales_order_id.in_(order_ids))).scalars()}
    allocations: dict[int, list[SalesOrderBatchAllocation]] = defaultdict(list)
    for allocation in db.execute(
        select(SalesOrderBatchAllocation).where(SalesOrderBatchAllocation.sales_order_id.in_(order_ids))
        .order_by(SalesOrderBatchAllocation.id)
    ).scalars():
        allocations[allocation.sales_order_item_id].append(allocation)
    product_ids = {item.product_id for inv in invoices for item in inv.items if item.product_id is not None}
    returned = _returned_quantities(db, so_numbers, product_ids)

    out: dict[int, LineCost] = {}
    for invoice in invoices:
        left: dict[int, Decimal] = {}  # returned and not taken off a line yet: a product may be on two lines
        for item in invoice.items:
            if item.product_id is None:
                continue
            cost = LineCost()
            so_item = so_items.get((invoice.sales_order_id, item.product_id, item.unit_factor))
            back = left.get(item.product_id, returned.get((invoice.sales_order_id, item.product_id), Decimal("0")))
            rows = allocations.get(so_item.id, []) if so_item is not None else []
            if not rows:
                # Legacy order shipped without allocation evidence: cost unknown.
                taken = min(back, Decimal(item.quantity))
                back -= taken
                sold = Decimal(item.quantity) - taken
                cost.sold_quantity = sold
                cost.missing_quantity = sold
                if sold:
                    cost.sources.add("UNKNOWN")
            for allocation in rows:
                quantity = Decimal(allocation.quantity)
                taken = min(back, quantity)
                back -= taken
                sold = quantity - taken
                if sold <= 0:
                    continue
                cost.sold_quantity += sold
                source = allocation.cost_source or "UNKNOWN"
                cost.sources.add(source)
                if allocation.unit_cost is None:
                    cost.missing_quantity += sold
                else:
                    cost.cogs += sold * Decimal(allocation.unit_cost)
            left[item.product_id] = back
            cost.cogs = round_money(cost.cogs)
            out[item.id] = cost
    return out


def _vat_factor(vat_base: Decimal, net: Decimal) -> Decimal:
    """Share of a document amount that is revenue without VAT (1 when not VAT-registered)."""
    return Decimal(vat_base) / Decimal(net) if net and Decimal(net) > 0 else Decimal("1")


def line_revenues(db: Session, invoices: list[Invoice]) -> dict[int, Decimal]:
    """Revenue without VAT per invoice item id, after ISSUED adjustment notes."""
    invoice_ids = [inv.id for inv in invoices]
    adjusted: dict[int, Decimal] = defaultdict(Decimal)
    if invoice_ids:
        for item_id, line_total, vat_base, subtotal in db.execute(
            select(AdjustmentNoteItem.invoice_item_id, AdjustmentNoteItem.line_total,
                   AdjustmentNote.vat_base, AdjustmentNote.subtotal)
            .join(AdjustmentNote, AdjustmentNote.id == AdjustmentNoteItem.adjustment_note_id)
            .where(AdjustmentNote.invoice_id.in_(invoice_ids), AdjustmentNote.status == "ISSUED")
        ).all():
            adjusted[item_id] += Decimal(line_total) * _vat_factor(vat_base, subtotal)
    out: dict[int, Decimal] = {}
    for invoice in invoices:
        factor = _vat_factor(invoice.vat_base, Decimal(invoice.subtotal) - Decimal(invoice.discount_total))
        for item in invoice.items:
            out[item.id] = round_money(Decimal(item.line_total) * factor - adjusted[item.id])
    return out


def _margin(revenue: Decimal, profit: Decimal) -> Decimal | None:
    if revenue <= 0:
        return None
    return (profit * 100 / revenue).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def invoice_cost_summary(db: Session, invoice: Invoice) -> dict:
    """Per-line and total cost/profit of one invoice (for the invoice detail)."""
    costs, revenues = line_costs(db, [invoice]), line_revenues(db, [invoice])
    lines = {}
    revenue = cogs = Decimal("0.00")
    missing = Decimal("0")
    for item in invoice.items:
        cost = costs.get(item.id, LineCost())
        lines[item.id] = {"cost_total": cost.cogs,
                          "cost_missing_quantity": cost.missing_quantity.quantize(QTY_STEP)}
        revenue += revenues.get(item.id, ZERO)
        cogs += cost.cogs
        missing += cost.missing_quantity
    profit = revenue - cogs
    return {
        "lines": lines,
        "summary": {"revenue": revenue, "cogs": cogs, "gross_profit": profit,
                    "margin_percent": _margin(revenue, profit),
                    "cost_missing_quantity": missing.quantize(QTY_STEP), "cost_complete": missing == 0},
    }


# ------------------------------------------------------------------ report


def _range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    today = batch_eligibility.business_today()
    date_to = date_to or today
    date_from = date_from or date(date_to.year, 1, 1)
    if date_from > date_to:
        raise AppException(message="date_from must not be after date_to", status_code=422)
    if (date_to - date_from).days > MAX_RANGE_DAYS:
        raise AppException(message="The date range can be at most 5 years", status_code=422)
    return date_from, date_to


def gross_profit_service(db: Session, date_from: date | None = None, date_to: date | None = None,
                         group_by: str = "month") -> dict:
    if group_by not in GROUPS:
        raise AppException(message="group_by must be month, customer, product or invoice", status_code=422)
    date_from, date_to = _range(date_from, date_to)
    invoices = list(db.execute(
        select(Invoice).where(Invoice.status == "ISSUED", Invoice.issue_date >= date_from,
                              Invoice.issue_date <= date_to)
        .order_by(Invoice.issue_date, Invoice.id)
    ).scalars())
    costs = line_costs(db, invoices)
    revenues = line_revenues(db, invoices)
    customer_names = dict(db.execute(select(Customer.id, Customer.customer_name).where(
        Customer.id.in_({inv.customer_id for inv in invoices}))).all()) if invoices else {}
    product_rows = {p.id: p for p in db.execute(select(Product).where(
        Product.id.in_({i.product_id for inv in invoices for i in inv.items if i.product_id is not None}))
    ).scalars()} if invoices else {}

    groups: dict = {}
    for invoice in invoices:
        if group_by == "month":
            key = invoice.issue_date.strftime("%Y-%m")
            label = key
        elif group_by == "customer":
            key = invoice.customer_id
            label = (invoice.customer_snapshot or {}).get("name") or customer_names.get(invoice.customer_id)
        elif group_by == "invoice":
            key = invoice.id
            label = invoice.invoice_number
        for item in invoice.items:
            if group_by == "product":
                # Delivery and services are one row each; the page and the sheet name them.
                key = item.product_id if item.product_id is not None else item.item_type
                product = product_rows.get(item.product_id)
                label = product.product_name if product else item.description if item.product_id else None
            entry = groups.setdefault(key, {
                "key": str(key), "label": label, "invoices": set(), "quantity": Decimal("0"),
                "revenue": Decimal("0.00"), "cogs": Decimal("0.00"), "missing": Decimal("0"),
                "sku": None, "issue_date": None, "customer_name": None,
            })
            if group_by == "product" and product_rows.get(item.product_id) is not None:
                entry["sku"] = product_rows[item.product_id].sku
            if group_by == "invoice":
                entry["issue_date"] = invoice.issue_date
                entry["customer_name"] = ((invoice.customer_snapshot or {}).get("name")
                                          or customer_names.get(invoice.customer_id))
            cost = costs.get(item.id, LineCost())
            entry["invoices"].add(invoice.id)
            entry["quantity"] += cost.sold_quantity
            entry["revenue"] += revenues.get(item.id, ZERO)
            entry["cogs"] += cost.cogs
            entry["missing"] += cost.missing_quantity

    def _row(entry: dict) -> dict:
        profit = entry["revenue"] - entry["cogs"]
        row = {
            "key": entry["key"], "label": entry["label"], "invoice_count": len(entry["invoices"]),
            "quantity": entry["quantity"].quantize(QTY_STEP), "revenue": entry["revenue"], "cogs": entry["cogs"],
            "gross_profit": profit, "margin_percent": _margin(entry["revenue"], profit),
            "cost_missing_quantity": entry["missing"].quantize(QTY_STEP),
        }
        if group_by == "product":
            row["sku"] = entry["sku"]
        if group_by == "invoice":
            row["issue_date"] = entry["issue_date"]
            row["customer_name"] = entry["customer_name"]
        return row

    rows = [_row(e) for e in groups.values()]
    if group_by == "month":
        rows.sort(key=lambda r: r["key"])
    elif group_by == "invoice":
        rows.sort(key=lambda r: (r["issue_date"], r["label"] or ""))
    else:
        rows.sort(key=lambda r: (-r["revenue"], r["label"] or ""))
    revenue = sum((r["revenue"] for r in rows), ZERO)
    cogs = sum((r["cogs"] for r in rows), ZERO)
    missing = sum((r["cost_missing_quantity"] for r in rows), Decimal("0.000"))
    totals = {"invoice_count": len(invoices), "revenue": revenue, "cogs": cogs, "gross_profit": revenue - cogs,
              "margin_percent": _margin(revenue, revenue - cogs), "cost_missing_quantity": missing}
    return phase8_json({"date_from": date_from, "date_to": date_to, "group_by": group_by,
                        "rows": rows, "totals": totals})


_HEADERS = {
    "en": {"month": "Month", "customer": "Customer", "product": "Product", "invoice": "Invoice",
           "cols": ["Invoices", "Quantity sold", "Revenue", "Cost of goods sold", "Gross profit", "Margin %",
                    "Quantity without cost"],
           "SHIPPING": "Delivery charges", "SERVICE": "Services",
           "title": "Gross profit", "total": "Total", "sku": "SKU", "date": "Issue date", "cust": "Customer",
           "note": "Revenue excludes VAT and includes issued adjustment notes. Quantity without cost has no known "
                   "cost, so profit on it is overstated."},
    "th": {"month": "เดือน", "customer": "ลูกค้า", "product": "สินค้า", "invoice": "ใบแจ้งหนี้",
           "cols": ["จำนวนใบ", "จำนวนที่ขาย", "รายได้", "ต้นทุนขาย", "กำไรขั้นต้น", "อัตรากำไร %",
                    "จำนวนที่ไม่ทราบต้นทุน"],
           "SHIPPING": "ค่าจัดส่ง", "SERVICE": "ค่าบริการ",
           "title": "กำไรขั้นต้น", "total": "รวม", "sku": "รหัสสินค้า", "date": "วันที่ออก", "cust": "ลูกค้า",
           "note": "รายได้ไม่รวม VAT และหักใบปรับลดที่ออกแล้ว จำนวนที่ไม่ทราบต้นทุนทำให้กำไรสูงกว่าจริง"},
}


def gross_profit_xlsx(db: Session, date_from: date | None, date_to: date | None, group_by: str, lang: str) -> bytes:
    report = gross_profit_service(db, date_from, date_to, group_by)
    h = _HEADERS[lang]
    wb = Workbook()
    ws = wb.active
    ws.title = "Gross profit"
    ws.append([h["title"], f"{report['date_from']} - {report['date_to']}"])
    extra = [h["sku"]] if group_by == "product" else [h["date"], h["cust"]] if group_by == "invoice" else []
    ws.append([h[group_by], *extra, *h["cols"]])
    for cell in ws[2]:
        cell.font = Font(bold=True)

    def _num(value):
        return float(Decimal(value)) if value is not None else None

    for row in report["rows"]:
        extra_values = ([row.get("sku")] if group_by == "product"
                        else [row.get("issue_date"), row.get("customer_name")] if group_by == "invoice" else [])
        ws.append([row["label"] or h.get(row["key"]), *extra_values, row["invoice_count"], _num(row["quantity"]), _num(row["revenue"]),
                   _num(row["cogs"]), _num(row["gross_profit"]), _num(row["margin_percent"]),
                   _num(row["cost_missing_quantity"])])
    t = report["totals"]
    ws.append([h["total"], *[None] * len(extra), t["invoice_count"], None, _num(t["revenue"]), _num(t["cogs"]),
               _num(t["gross_profit"]), _num(t["margin_percent"]), _num(t["cost_missing_quantity"])])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
    ws.append([])
    ws.append([h["note"]])
    first = 2 + len(extra)  # 1-based column of "Invoices"
    for col in range(first + 1, first + 8):
        letter = ws.cell(row=2, column=col).column_letter
        fmt = "#,##0.000" if col in (first + 1, first + 6) else "#,##0.00"
        for cell in ws[letter][2:ws.max_row - 2]:
            cell.number_format = fmt
        ws.column_dimensions[letter].width = 16
    ws.column_dimensions["A"].width = 36
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
