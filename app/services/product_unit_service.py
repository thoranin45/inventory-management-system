"""The bigger units a product is bought and sold in: a pack of 6, a carton of 12.

- Stock is always counted in the product's own (base) unit. A bigger unit is a
  number of them, with its own price and bar code if it has any.
- A document line keeps the unit it was written in (``LineUnitMixin``), so
  changing or removing a unit here changes no document.
- A bar code means one thing: a product, or one unit of one product.
"""
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException, ProductNotFoundException
from app.core.money import round_money
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, Product, ProductUnitConversion, User
from app.repositories.product_repository import ProductRepository
from app.schemas.product_schema import ProductUnitsInput
from app.services import unit_brand_service

BARCODE_LOCK_KEY = 0x4241_5243  # "BARC"
LINE_UNIT = ("unit_id", "unit_name", "unit_factor", "base_unit_name")
ONE = Decimal("1.000")
NO_UNITS = "none"


def lock_barcodes(db: Session) -> None:
    """Bar codes live in two tables, so one lock keeps two people from giving out the same one."""
    db.execute(select(func.pg_advisory_xact_lock(BARCODE_LOCK_KEY)))


def line_unit(product: Product, unit_id: int | None, unit_factor: Decimal | None) -> dict[str, Any]:
    """The unit columns of a new document line.

    The client worked out the quantity with the factor it saw; if the product's
    factor is another one by now, 2 cartons would mean something else, so the
    line is refused.
    """
    base = product.unit_name
    if unit_id is None:
        return {"unit_id": None, "unit_name": base, "unit_factor": ONE, "base_unit_name": base}
    unit = next((c for c in product.unit_conversions if c.from_unit_id == unit_id), None)
    if unit is None or unit.conversion_factor != unit_factor:
        raise AppException(f"The units of {product.product_name} have changed. Choose the unit again", 409)
    return {"unit_id": unit_id, "unit_name": unit.from_unit.name, "unit_factor": unit_factor, "base_unit_name": base}


def list_price(product: Product, unit: dict[str, Any] | None) -> Decimal | None:
    """The price of one of ``unit`` (None: the product's own unit), or None when it has no price."""
    price = (unit and unit["sale_price"]) or round_money((product.price or Decimal(0)) * (unit["factor"] if unit else ONE))
    return price if price > 0 else None


def unit_of(line) -> dict[str, Any]:
    """The unit columns of a line, to copy to another document or to show."""
    return {name: getattr(line, name) for name in LINE_UNIT}


def _describe(units: list[dict[str, Any]], base: str | None) -> str:
    return ", ".join(
        f"1 {u['unit_name']} = {u['factor'].normalize():f} {base or ''}".rstrip()
        + (f" at {u['sale_price']}" if u["sale_price"] else "")
        + (f" [{u['barcode']}]" if u["barcode"] else "") for u in units) or NO_UNITS


def write_history(db: Session, product: Product, before: str, user: User) -> None:
    after = _describe(product.units, product.unit_name)
    if after != before:
        db.add(AuditLog(username=user.username, action="UPDATE_PRODUCT_UNITS", table_name="products",
                        record_id=product.id, description=f"Units of {product.sku}: {before} -> {after}"[:500]))


def set_units_service(db: Session, product_id: int, data: ProductUnitsInput, user: User) -> Product:
    """Replace the product's bigger units with this list."""
    repo = ProductRepository(db)
    with UnitOfWork(db):
        product = repo.get_by_id_for_update(product_id)
        if product is None:
            raise ProductNotFoundException()
        lock_barcodes(db)
        if data.units and product.base_unit_id is None:
            raise AppException("Choose the unit the stock is counted in first", 409)
        before = _describe(product.units, product.unit_name)
        current = {c.from_unit_id: c for c in product.unit_conversions}
        for unit_id in set(current) - {u.unit_id for u in data.units}:
            product.unit_conversions.remove(current.pop(unit_id))
        for unit in current.values():
            unit.barcode = None  # so two units can swap their bar codes
        db.flush()
        for unit in data.units:
            if unit.unit_id == product.base_unit_id:
                raise AppException("A bigger unit can't be the unit the stock is counted in", 409)
            unit_brand_service.require(db, unit_brand_service.UNITS, unit.unit_id)
            if unit.barcode and (repo.get_by_barcode(unit.barcode) or repo.unit_with_barcode(unit.barcode)):
                raise AppException("Barcode already exists", 409)
            row = current.get(unit.unit_id)
            if row is None:
                row = ProductUnitConversion(from_unit_id=unit.unit_id, to_unit_id=product.base_unit_id)
                product.unit_conversions.append(row)
            row.conversion_factor = unit.factor
            row.sale_price = unit.sale_price
            row.barcode = unit.barcode
            db.flush()
        db.refresh(product, ["unit_conversions"])
        write_history(db, product, before, user)
    return product


def base_unit_changed(product: Product, unit_id: int | None) -> None:
    """The unit the stock is counted in gets another name: the bigger units now count that one."""
    if product.unit_conversions and (unit_id is None or unit_id in {c.from_unit_id for c in product.unit_conversions}):
        raise AppException("The product has bigger units that count this one. Change those first", 409)
    for unit in product.unit_conversions:
        unit.to_unit_id = unit_id
