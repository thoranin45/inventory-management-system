"""Excel import, part 2: check every row against the database, then save all or nothing.

``preview`` reads the file and reports every problem without writing anything.
``commit`` runs the very same checks again inside one transaction and saves
only when no row has a problem, so a file is imported whole or not at all.

Rules (Owner plan, 2026-12-10):
- create only: an existing SKU, barcode, customer name or supplier name is refused;
- opening stock only for products with no stock history, in file order (FIFO);
- missing categories, units and brands are created;
- a retry with the same Idempotency-Key and file replays the stored result.

Stock is written the way PO receiving writes it (balance, lot, cost, stock
transaction, ledger movement, aggregates), reusing the STOCK_IN / BATCH_IN
movement types with the import reference ``IMP-…`` so the ledger and the
audit log show where every quantity came from.
"""
from __future__ import annotations

import hashlib
import re
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.exceptions import AppException, IdempotencyKeyConflictException
from app.core.thai_address import AddressParts, address_values, legacy_address_values, part_columns
from app.core.unit_of_work import UnitOfWork
from app.models import (
    AuditLog,
    Brand,
    Category,
    Customer,
    InventoryMovement,
    Product,
    ProductBatch,
    ProductUnitConversion,
    StockBalance,
    StockOperationReceipt,
    StockTransaction,
    Supplier,
    Unit,
    Warehouse,
    WarehouseLocation,
)
from app.repositories.batch_repository import BatchRepository
from app.repositories.inventory_movement_repository import InventoryMovementRepository
from app.repositories.stock_balance_repository import StockBalanceRepository
from app.repositories.stock_repository import StockRepository
from app.schemas.customer_schema import CustomerCreate
from app.schemas.product_schema import ProductCreate
from app.schemas.supplier_schema import SupplierCreate
from app.services import cost_service, gl_document_posting, product_unit_service, unit_brand_service
from app.services.import_sheets import (
    BIGGER_UNITS,
    LAYOUTS,
    Problem,
    SheetError,
    SheetRow,
    display,
    english_message,
    fold,
    parse_cells,
    read_rows,
    read_text,
)

OPERATION_TYPE = "DATA_IMPORT"
# One import at a time: two files that both create SKU-1 (or both open stock
# for the same product) are serialised, and the second sees the first's rows.
IMPORT_LOCK_KEY = 0x494D5031  # "IMP1"
PREVIEW_OK_SAMPLE = 100
PREVIEW_ERROR_LIMIT = 500
_LOOKUP_CHUNK = 1000

TABLES = {
    "products": "products",
    "customers": "customers",
    "suppliers": "suppliers",
    "opening_stock": "stock_balances",
}


@dataclass
class CheckedRow:
    number: int
    values: dict[str, Any]
    problems: list[Problem]
    # What the cells held before conversion, to show beside a problem.
    raw: dict[str, Any] = field(default_factory=dict)
    # Database objects the checks resolved (product, storage, category, unit, brand); never serialised.
    refs: dict[str, Any] = field(default_factory=dict)


@dataclass
class Checked:
    kind: str
    rows: list[CheckedRow]
    summary: dict[str, Any]
    # Names a product file uses that don't exist yet: "category" | "unit" | "brand" -> folded name -> name.
    new_names: dict[str, "OrderedDict[str, str]"] = field(default_factory=dict)

    @property
    def error_rows(self) -> int:
        return sum(1 for r in self.rows if r.problems)


# ---------------------------------------------------------------- helpers


def _chunks(items: list[Any]):
    for start in range(0, len(items), _LOOKUP_CHUNK):
        yield items[start:start + _LOOKUP_CHUNK]


def _code_key(text: str | None) -> str:
    """SKU, barcode, lot and storage codes: trimmed and case-insensitive."""
    return (text or "").strip().lower()


def _is_transit(warehouse: Warehouse, location: WarehouseLocation | None = None) -> bool:
    if warehouse.warehouse_type == "TRANSIT" or warehouse.warehouse_code == "__TRANSIT__":
        return True
    return location is not None and (
        location.location_type == "TRANSIT" or location.location_code == "__TRANSIT__")


_SCHEMA_CODES = {"email": "invalid_email", "tax_id": "invalid_tax_id", "branch_code": "invalid_branch_code"}


def _schema_problems(exc: ValidationError, columns: set[str]) -> list[Problem]:
    out: list[Problem] = []
    for error in exc.errors():
        loc = error.get("loc") or ()
        column = str(loc[0]) if loc and str(loc[0]) in columns else None
        out.append(Problem(_SCHEMA_CODES.get(column or "", "invalid"), column))
    return out or [Problem("invalid")]


def _parse(kind: str, rows: list[SheetRow]) -> list[CheckedRow]:
    out = []
    for row in rows:
        values, problems = parse_cells(kind, row.raw)
        out.append(CheckedRow(number=row.number, values=values, problems=problems, raw=row.raw))
    return out


def _mark_duplicate(seen: dict, key: Any, row: CheckedRow, column: str) -> bool:
    first = seen.get(key)
    if first is not None:
        row.problems.append(Problem("duplicate_in_file", column, {"row": first}))
        return True
    seen[key] = row.number
    return False


# ---------------------------------------------------------------- products


def _existing_codes(db: Session, column, keys: list[str]) -> set[str]:
    found: set[str] = set()
    for chunk in _chunks(sorted(set(keys))):
        found.update(v for (v,) in db.execute(
            select(func.lower(column)).where(func.lower(column).in_(chunk))))
    return found


# The three kinds of name a product row can give: how to list the existing ones and make a new one.
_PRODUCT_NAMES = {
    "category": (Category, "category_name", lambda name: Category(category_name=name)),
    "unit": (Unit, "name", lambda name: unit_brand_service.new_record(unit_brand_service.UNITS, name)),
    "brand": (Brand, "brand_name", lambda name: unit_brand_service.new_record(unit_brand_service.BRANDS, name)),
}
# Column -> kind of name: a row can name three units.
_NAME_COLUMNS = {**{kind: kind for kind in _PRODUCT_NAMES}, **{column: "unit" for column in BIGGER_UNITS}}


def _check_bigger_units(row: CheckedRow) -> None:
    v = row.values
    bad = {p.column for p in row.problems}
    names = [fold(v["unit"])] if v.get("unit") else []
    for unit in BIGGER_UNITS:
        details = [f"{unit}_{part}" for part in ("factor", "price", "barcode")]
        if not v.get(unit):
            if unit not in bad and any(v.get(column) is not None for column in details):
                row.problems.append(Problem("required", unit))
            continue
        if not v.get("unit") and "unit" not in bad:
            row.problems.append(Problem("base_unit_required", "unit"))
            bad.add("unit")
        if fold(v[unit]) in names:
            row.problems.append(Problem("unit_twice", unit))
        names.append(fold(v[unit]))
        factor = f"{unit}_factor"
        if v.get(factor) is None:
            if factor not in bad:
                row.problems.append(Problem("required", factor))
        elif v[factor] == 1:
            row.problems.append(Problem("factor_one", factor))
        elif v[factor] >= 1_000_000:
            row.problems.append(Problem("too_big", factor))


def _check_products(db: Session, rows: list[CheckedRow]) -> Checked:
    skus = [_code_key(r.values["sku"]) for r in rows if r.values.get("sku")]
    barcode_columns = ("barcode", *(f"{unit}_barcode" for unit in BIGGER_UNITS))
    barcodes = [_code_key(r.values[column]) for r in rows for column in barcode_columns if r.values.get(column)]
    taken_skus = _existing_codes(db, Product.sku, skus)
    taken_barcodes = _existing_codes(db, Product.barcode, barcodes) | _existing_codes(
        db, ProductUnitConversion.barcode, barcodes)
    known = {key: {fold(getattr(record, attr)): record for record in db.query(model).order_by(model.id.desc())}
             for key, (model, attr, _) in _PRODUCT_NAMES.items()}
    new_names: dict[str, OrderedDict[str, str]] = {key: OrderedDict() for key in _PRODUCT_NAMES}
    seen_sku: dict[str, int] = {}
    seen_barcode: dict[str, int] = {}
    columns = {c.key for c in LAYOUTS["products"]}
    for row in rows:
        v = row.values
        if v.get("track_expiry") and not v.get("track_batch"):
            row.problems.append(Problem("expiry_requires_batch", "track_expiry"))
        if v.get("sku"):
            key = _code_key(v["sku"])
            if not _mark_duplicate(seen_sku, key, row, "sku") and key in taken_skus:
                row.problems.append(Problem("exists", "sku"))
        for column in barcode_columns:
            if v.get(column):
                key = _code_key(v[column])
                if not _mark_duplicate(seen_barcode, key, row, column) and key in taken_barcodes:
                    row.problems.append(Problem("exists", column))
        _check_bigger_units(row)
        for column, kind in _NAME_COLUMNS.items():
            if v.get(column):
                key = fold(v[column])
                if key in known[kind]:
                    row.refs[column] = known[kind][key]
                else:
                    new_names[kind].setdefault(key, re.sub(r"\s+", " ", v[column].strip()))
                    row.refs[f"new_{column}"] = key
        if not row.problems:
            # Safety net: the API's own create rules (price digits, tracking).
            try:
                ProductCreate(sku=v["sku"], barcode=v.get("barcode"), product_name=v["product_name"],
                              price=v["price"], track_batch=bool(v.get("track_batch")),
                              track_expiry=bool(v.get("track_expiry")))
            except ValidationError as exc:
                row.problems.extend(_schema_problems(exc, columns))
    summary = {
        "new_categories": list(new_names["category"].values()),
        "new_units": list(new_names["unit"].values()),
        "new_brands": list(new_names["brand"].values()),
        "lot_tracked": sum(1 for r in rows if r.values.get("track_batch")),
        "expiry_tracked": sum(1 for r in rows if r.values.get("track_expiry")),
        "with_bigger_units": sum(1 for r in rows if any(r.values.get(unit) for unit in BIGGER_UNITS)),
    }
    return Checked("products", rows, summary, new_names)


# ---------------------------------------------------------------- customers / suppliers


# How long one address may be when printed, as the customer and supplier forms allow.
_ADDRESS_LIMITS = {"address": 500, "billing_address": 1000}


def _check_addresses(kind: str, row: CheckedRow) -> None:
    """Turn each address of a row into the values the record stores.

    An address comes as one text or as separate columns. Separate columns are saved
    like the address form on screen saves them (the printed text is composed from
    them); one text becomes the street line, as a file always did before.
    """
    for text_attr, limit in _ADDRESS_LIMITS.items():
        keys = part_columns(text_attr)
        if not any(c.key == text_attr for c in LAYOUTS[kind]):
            continue
        cells = {name: row.values.pop(key, None) for name, key in keys.items()}
        bad = {p.column for p in row.problems}
        filled = any(v is not None for v in cells.values()) or not bad.isdisjoint(keys.values())
        text = row.values.get(text_attr)
        if filled and text is not None:
            row.problems.append(Problem("address_twice", text_attr))
        elif filled:
            values = address_values(text_attr, AddressParts(**cells))
            if len(values[text_attr] or "") > limit:
                row.problems.append(Problem("too_long", text_attr, {"max": limit}))
            row.values.update(values)
        else:
            row.values.update(legacy_address_values(text_attr, text))


def _check_parties(db: Session, kind: str, rows: list[CheckedRow]) -> Checked:
    model, name_col, schema = (
        (Customer, "customer_name", CustomerCreate) if kind == "customers"
        else (Supplier, "supplier_name", SupplierCreate)
    )
    taken = {fold(name) for (name,) in db.execute(select(getattr(model, name_col))) if name}
    seen: dict[str, int] = {}
    columns = {c.key for c in LAYOUTS[kind]}
    # The address is checked on its own (_check_addresses), so the form's rules get the rest.
    record_fields = columns - set(_ADDRESS_LIMITS) - {c.key for c in LAYOUTS[kind] if c.part_of}
    for row in rows:
        name = row.values.get(name_col)
        if name:
            key = fold(name)
            if not _mark_duplicate(seen, key, row, name_col) and key in taken:
                row.problems.append(Problem("exists", name_col))
        _check_addresses(kind, row)
        if row.values.get("customer_type") == "INDIVIDUAL" and row.values.get("branch_code"):
            row.problems.append(Problem("branch_for_company", "branch_code"))
        bad_cells = {p.column for p in row.problems}
        payload = {k: v for k, v in row.values.items() if k not in bad_cells and k in record_fields}
        try:
            validated = schema(**payload)
        except ValidationError as exc:
            for problem in _schema_problems(exc, columns):
                if problem.column not in bad_cells:
                    row.problems.append(problem)
        else:
            # Stored the way the single-record API stores it (tax ID digits only).
            # A refused cell stays empty, not the field's default, so the preview shows what was typed.
            row.values.update(validated.model_dump(include=record_fields - bad_cells))
    summary = {
        "with_tax_id": sum(1 for r in rows if r.values.get("tax_id")),
        "with_credit_term": sum(1 for r in rows if r.values.get("credit_term_days") is not None),
    }
    if kind == "customers":
        for customer_type, key in (("JURISTIC", "companies"), ("INDIVIDUAL", "individuals")):
            summary[key] = sum(1 for r in rows if r.values.get("customer_type") == customer_type)
    return Checked(kind, rows, summary)


# ---------------------------------------------------------------- opening stock


def _products_by_sku(db: Session, skus: list[str]) -> dict[str, list[Product]]:
    out: dict[str, list[Product]] = {}
    for chunk in _chunks(sorted({_code_key(s) for s in skus if s})):
        for product in db.query(Product).filter(func.lower(Product.sku).in_(chunk)).all():
            out.setdefault(_code_key(product.sku), []).append(product)
    return out


def _find_product(index: dict[str, list[Product]], sku: str) -> Product | None:
    candidates = index.get(_code_key(sku), [])
    exact = [p for p in candidates if p.sku == sku]
    if exact:
        return exact[0]
    return candidates[0] if len(candidates) == 1 else None


def opening_stock_product_ids(db: Session, rows: list[SheetRow]) -> list[int]:
    """Products named in the file, so commit can lock them before checking."""
    # read_text with no length limit never raises; it reads 1001.0 as "1001" like the checks do.
    skus = [read_text(row.raw.get("sku"), None) for row in rows]
    index = _products_by_sku(db, [s for s in skus if s])
    return sorted({p.id for products in index.values() for p in products})


def _products_with_history(db: Session, products: list[Product]) -> set[int]:
    ids = [p.id for p in products]
    history = {p.id for p in products if p.stock_qty}
    for chunk in _chunks(ids):
        history.update(db.execute(select(InventoryMovement.product_id).where(
            InventoryMovement.product_id.in_(chunk)).distinct()).scalars())
        history.update(db.execute(select(StockTransaction.product_id).where(
            StockTransaction.product_id.in_(chunk)).distinct()).scalars())
        history.update(db.execute(select(ProductBatch.product_id).where(
            ProductBatch.product_id.in_(chunk)).distinct()).scalars())
        history.update(db.execute(select(StockBalance.product_id).where(
            StockBalance.product_id.in_(chunk),
            or_(StockBalance.on_hand_qty != 0, StockBalance.reserved_qty != 0)).distinct()).scalars())
    return history


def _check_opening_stock(db: Session, rows: list[CheckedRow]) -> Checked:
    index = _products_by_sku(db, [r.values["sku"] for r in rows if r.values.get("sku")])
    named = {p.id: p for products in index.values() for p in products}
    history = _products_with_history(db, list(named.values()))

    warehouses = {_code_key(w.warehouse_code): w for w in
                  db.query(Warehouse).filter(Warehouse.is_active.is_(True)).all()}
    locations = {(loc.warehouse_id, _code_key(loc.location_code)): loc for loc in
                 db.query(WarehouseLocation).filter(WarehouseLocation.is_active.is_(True)).all()}
    default_wh = warehouses.get("main")
    default_loc = locations.get((default_wh.id, "default")) if default_wh else None

    seen_lot: dict[tuple[int, str], int] = {}
    seen_place: dict[tuple[int, int, int], int] = {}
    for row in rows:
        v = row.values
        product = None
        if v.get("sku"):
            product = _find_product(index, v["sku"])
            if product is None:
                row.problems.append(Problem("product_not_found", "sku"))
            elif not product.is_active:
                row.problems.append(Problem("product_inactive", "sku"))
                product = None
            elif product.id in history:
                row.problems.append(Problem("product_has_stock", "sku"))
                product = None
        if product is not None:
            row.refs["product"] = product
            if product.track_expiry and not product.track_batch:
                row.problems.append(Problem("expiry_requires_batch", "sku"))
            elif product.track_batch:
                if not v.get("lot_no") and not any(p.column == "lot_no" for p in row.problems):
                    row.problems.append(Problem("lot_required", "lot_no"))
                mfg, exp = v.get("mfg_date"), v.get("expiry_date")
                date_cells_ok = not any(p.column in ("mfg_date", "expiry_date") for p in row.problems)
                if date_cells_ok:
                    if product.track_expiry and (mfg is None or exp is None):
                        row.problems.append(Problem("dates_required", "mfg_date" if mfg is None else "expiry_date"))
                    elif not product.track_expiry and (mfg is None) != (exp is None):
                        row.problems.append(Problem("dates_pair", "mfg_date" if mfg is None else "expiry_date"))
                    elif mfg is not None and exp is not None and exp <= mfg:
                        row.problems.append(Problem("expiry_before_mfg", "expiry_date"))
            else:
                for column in ("lot_no", "mfg_date", "expiry_date"):
                    if v.get(column) is not None:
                        row.problems.append(Problem("lot_not_allowed", column))

        storage = None
        wh_code, loc_code = v.get("warehouse_code"), v.get("location_code")
        if (wh_code is None) != (loc_code is None):
            row.problems.append(Problem("location_pair", "location_code" if loc_code is None else "warehouse_code"))
        elif wh_code is None:
            if default_wh is None or default_loc is None:
                row.problems.append(Problem("warehouse_not_found", "warehouse_code"))
            else:
                storage = (default_wh, default_loc)
        else:
            warehouse = warehouses.get(_code_key(wh_code))
            if warehouse is None:
                row.problems.append(Problem("warehouse_not_found", "warehouse_code"))
            elif _is_transit(warehouse):
                row.problems.append(Problem("storage_not_usable", "warehouse_code"))
            else:
                location = locations.get((warehouse.id, _code_key(loc_code)))
                if location is None:
                    row.problems.append(Problem("location_not_found", "location_code"))
                elif _is_transit(warehouse, location):
                    row.problems.append(Problem("storage_not_usable", "location_code"))
                else:
                    storage = (warehouse, location)
        if storage is not None:
            row.refs["storage"] = storage

        if product is not None and storage is not None:
            if product.track_batch and v.get("lot_no"):
                _mark_duplicate(seen_lot, (product.id, _code_key(v["lot_no"])), row, "lot_no")
            elif not product.track_batch:
                _mark_duplicate(seen_place, (product.id, storage[0].id, storage[1].id), row, "sku")

    costed = [r for r in rows if r.values.get("unit_cost") is not None and r.values.get("quantity") is not None]
    total_value = sum((r.values["quantity"] * r.values["unit_cost"] for r in costed), Decimal("0"))
    summary = {
        "products": len({r.refs["product"].id for r in rows if "product" in r.refs}),
        "lots": sum(1 for r in rows if r.values.get("lot_no")),
        "rows_with_cost": len(costed),
        "total_value": format(total_value.quantize(Decimal("0.01")), "f"),
    }
    return Checked("opening_stock", rows, summary)


# ---------------------------------------------------------------- check / preview


def check_rows(db: Session, kind: str, rows: list[SheetRow]) -> Checked:
    parsed = _parse(kind, rows)
    if kind == "products":
        return _check_products(db, parsed)
    if kind in ("customers", "suppliers"):
        return _check_parties(db, kind, parsed)
    return _check_opening_stock(db, parsed)


def _row_out(row: CheckedRow) -> dict[str, Any]:
    typed = {}
    for problem in row.problems:
        if problem.column and row.values.get(problem.column) is None:
            text = read_text(row.raw.get(problem.column), None)  # as typed; never raises without a limit
            if text is not None:
                typed[problem.column] = text[:100]
    return {"row": row.number, "ok": not row.problems, "values": display(row.values),
            "typed": typed, "problems": [p.as_dict() for p in row.problems]}


def _columns(kind: str) -> list[dict[str, Any]]:
    return [{"key": c.key, "th": c.th, "en": c.en, "kind": c.kind, "required": c.required, "part_of": c.part_of}
            for c in LAYOUTS[kind]]


def preview(db: Session, kind: str, content: bytes, max_bytes: int) -> dict[str, Any]:
    """Check the file without saving anything."""
    base: dict[str, Any] = {"kind": kind, "columns": _columns(kind), "file_problem": None,
                            "total_rows": 0, "ok_rows": 0, "error_rows": 0, "rows": [],
                            "rows_truncated": False, "summary": {}, "can_import": False}
    try:
        rows = read_rows(kind, content, max_bytes)
    except SheetError as exc:
        return {**base, "file_problem": exc.problem.as_dict()}
    checked = check_rows(db, kind, rows)
    errors = [r for r in checked.rows if r.problems]
    oks = [r for r in checked.rows if not r.problems]
    shown = errors[:PREVIEW_ERROR_LIMIT] + oks[:PREVIEW_OK_SAMPLE]
    shown.sort(key=lambda r: r.number)
    return {**base, "total_rows": len(checked.rows), "ok_rows": len(oks), "error_rows": len(errors),
            "rows": [_row_out(r) for r in shown],
            "rows_truncated": len(errors) > PREVIEW_ERROR_LIMIT or len(oks) > PREVIEW_OK_SAMPLE,
            "summary": checked.summary, "can_import": not errors}


# ---------------------------------------------------------------- commit


def fingerprint(kind: str, content: bytes) -> str:
    return hashlib.sha256(kind.encode() + b"\n" + content).hexdigest()


def _new_reference() -> str:
    return f"IMP-{datetime.now(timezone.utc):%Y%m%d}-{uuid4().hex[:6].upper()}"


def _write_products(db: Session, checked: Checked, user: Any, ref: str) -> int:
    created = {kind: {key: make(name) for key, name in checked.new_names[kind].items()}
               for kind, (_, _, make) in _PRODUCT_NAMES.items()}
    for records in created.values():
        db.add_all(records.values())
    db.flush()

    def named(row: CheckedRow, column: str) -> int | None:
        record = row.refs.get(column) or created[_NAME_COLUMNS[column]].get(row.refs.get(f"new_{column}"))
        return record.id if record else None

    products = []
    for row in checked.rows:
        v = row.values
        product = Product(sku=v["sku"], barcode=v.get("barcode"), product_name=v["product_name"],
                          price=v["price"], stock_qty=Decimal("0"),
                          category_id=named(row, "category"), base_unit_id=named(row, "unit"),
                          brand_id=named(row, "brand"),
                          track_batch=bool(v.get("track_batch")), track_expiry=bool(v.get("track_expiry")),
                          is_active=True)
        for unit in BIGGER_UNITS:
            if v.get(unit):
                product.unit_conversions.append(ProductUnitConversion(
                    from_unit_id=named(row, unit), to_unit_id=product.base_unit_id,
                    conversion_factor=v[f"{unit}_factor"], sale_price=v.get(f"{unit}_price"),
                    barcode=v.get(f"{unit}_barcode")))
        db.add(product)
        products.append(product)
    db.flush()
    for product in products:
        db.add(AuditLog(username=user.username, action="CREATE_PRODUCT", table_name="products",
                        record_id=product.id,
                        description=f"Create Product: {product.sku} - {product.product_name} ({ref})"[:500]))
        product_unit_service.write_history(db, product, product_unit_service.NO_UNITS, user)
    for column, (model, attr, _) in _PRODUCT_NAMES.items():
        for record in created[column].values():
            db.add(AuditLog(username=user.username, action=f"CREATE_{column.upper()}", table_name=model.__tablename__,
                            record_id=record.id,
                            description=f"Create {column.capitalize()}: {getattr(record, attr)} ({ref})"[:500]))
    return len(products)


def _write_parties(db: Session, checked: Checked) -> int:
    model = Customer if checked.kind == "customers" else Supplier
    allowed = {c.key for c in LAYOUTS[checked.kind]}
    for row in checked.rows:
        db.add(model(**{k: v for k, v in row.values.items() if k in allowed}))
    db.flush()
    return len(checked.rows)


def _write_opening_stock(db: Session, checked: Checked, user: Any, ref: str) -> int:
    stock_repo = StockRepository(db)
    batch_repo = BatchRepository(db)
    balance_repo = StockBalanceRepository(db)
    movement_repo = InventoryMovementRepository(db)
    order: OrderedDict[int, Product] = OrderedDict()
    for row in checked.rows:
        product = row.refs["product"]
        order.setdefault(product.id, product)
        warehouse, location = row.refs["storage"]
        v = row.values
        quantity: Decimal = v["quantity"]
        batch = None
        remark = f"Opening balance {ref}"
        if product.track_batch:
            # Lots are created in file order; FIFO issues by (created_at, id),
            # and every lot of one import shares created_at, so id decides.
            batch = batch_repo.create_if_lot_not_exists(ProductBatch(
                product_id=product.id, lot_no=v["lot_no"], mfg_date=v.get("mfg_date"),
                expiry_date=v.get("expiry_date"), quantity=quantity))
            if batch is None:
                raise AppException("A lot in the file was created by someone else; check the file again", 409)
            remark = f"{remark}; Lot: {batch.lot_no}"
        if v.get("unit_cost") is not None:
            cost_service.record_receipt_cost(product, batch, quantity, v["unit_cost"],
                                             balance_repo.product_quantity(product.id))
        balance = balance_repo.get_or_create_balance(product_id=product.id, warehouse_id=warehouse.id,
                                                     location_id=location.id,
                                                     batch_id=batch.id if batch else None)
        before = balance.on_hand_qty
        balance.on_hand_qty += quantity
        transaction = stock_repo.create_transaction(StockTransaction(
            product_id=product.id, transaction_type="IN_BATCH" if batch else "IN",
            quantity=quantity, remark=remark))
        movement_repo.create(InventoryMovement(
            product_id=product.id, batch_id=batch.id if batch else None,
            warehouse_id=balance.warehouse_id, location_id=balance.location_id,
            movement_type="BATCH_IN" if batch else "STOCK_IN", quantity=quantity,
            balance_before=before, balance_after=balance.on_hand_qty,
            reference_type="STOCK_TRANSACTION", reference_id=transaction.id, reference_number=ref,
            remark=remark[:500], created_by_user_id=user.id))
        cost_text = f"; unit cost {v['unit_cost']}" if v.get("unit_cost") is not None else ""
        lot_text = f"; lot {batch.lot_no}" if batch else ""
        db.add(AuditLog(
            username=user.username, action="OPENING_STOCK",
            table_name="product_batches" if batch else "stock_transactions",
            record_id=batch.id if batch else transaction.id,
            description=(f"{ref} row {row.number}: Product {product.id} {product.sku}; +{quantity} into "
                         f"{warehouse.warehouse_code}/{location.location_code}{lot_text}{cost_text}")[:500]))
    for product in order.values():
        balance_repo.sync_aggregates(product.id, user.username)
    return len(checked.rows)


def commit(db: Session, kind: str, content: bytes, max_bytes: int, user: Any,
           operation_key: str) -> dict[str, Any]:
    """Save the whole file in one transaction, or nothing.

    Same key + same file replays the stored result; same key + another file is 409.
    """
    request_fingerprint = fingerprint(kind, content)
    stock_repo = StockRepository(db)
    try:
        with UnitOfWork(db):
            db.execute(select(func.pg_advisory_xact_lock(IMPORT_LOCK_KEY)))
            existing = stock_repo.get_operation_receipt(operation_key)
            if existing is not None:
                if (existing.operation_type != OPERATION_TYPE
                        or existing.request_fingerprint != request_fingerprint):
                    raise IdempotencyKeyConflictException()
                return {**existing.response_snapshot, "replayed": True}
            try:
                rows = read_rows(kind, content, max_bytes)
            except SheetError as exc:
                raise AppException(english_message(exc.problem.code, exc.problem.params), 422) from None
            if kind == "opening_stock":
                StockBalanceRepository(db).lock_inventory(opening_stock_product_ids(db, rows))
            elif kind == "products":
                product_unit_service.lock_barcodes(db)
            checked = check_rows(db, kind, rows)
            if checked.error_rows:
                raise AppException(
                    f"{checked.error_rows} row(s) have problems; nothing was saved. Check the file again.", 409)
            ref = _new_reference()
            if kind == "products":
                created = _write_products(db, checked, user, ref)
            elif kind in ("customers", "suppliers"):
                created = _write_parties(db, checked)
            else:
                created = _write_opening_stock(db, checked, user, ref)
            result = {"kind": kind, "import_ref": ref, "created": created, "summary": checked.summary}
            receipt = stock_repo.create_operation_receipt(StockOperationReceipt(
                operation_type=OPERATION_TYPE, operation_key=operation_key,
                request_fingerprint=request_fingerprint, response_snapshot=result,
                created_by_user_id=user.id))
            db.add(AuditLog(
                username=user.username, action=OPERATION_TYPE, table_name=TABLES[kind], record_id=None,
                description=(f"{ref}: imported {created} {kind.replace('_', ' ')} row(s) from Excel; "
                             f"file sha256 {request_fingerprint[:16]}")[:500]))
            if kind == "opening_stock":
                gl_document_posting.document_recorded(db, "OPENING_STOCK", receipt.id, user)
    except IntegrityError:
        db.rollback()
        raise AppException("The data changed while importing; nothing was saved. Check the file again.",
                           409) from None
    return {**result, "replayed": False}
