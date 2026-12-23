"""Units (piece, box, kilogram) and brands: names a product can carry.

- A name is unique, ignoring case and extra spaces. Checked under one advisory
  lock, so two people can't add the same name at once.
- One that a product uses can't be deleted. A deactivated product counts,
  because it can come back.
- A unit is a word next to a quantity. It changes no quantity and no rule:
  every quantity still has three decimals. How many bottles a carton holds is
  up to each product (``product_unit_service``).
"""
from collections import Counter
from dataclasses import dataclass, replace
from typing import Any
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import ListParams, paginate, paginated_body, resolve_ordering
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, Brand, Product, ProductUnitConversion, Unit, User

NAME_LOCK_KEY = 0x554E_4954  # "UNIT"


@dataclass(frozen=True)
class Kind:
    model: Any
    column: Any
    used_by: Any
    label: str
    plural: str

    @property
    def attr(self) -> str:
        return self.column.key


UNITS = Kind(Unit, Unit.name, Product.base_unit_id, "Unit", "Units")
BRANDS = Kind(Brand, Brand.brand_name, Product.brand_id, "Brand", "Brands")


def clean_name(name: str) -> str:
    return " ".join(name.split())


def new_record(kind: Kind, name: str) -> Unit | Brand:
    """An unsaved unit or brand. A unit's code is internal: people only see the name."""
    if kind is UNITS:
        return Unit(code=f"U-{uuid4().hex[:12].upper()}", name=clean_name(name), unit_type="GENERAL")
    return Brand(brand_name=clean_name(name))


def _get(db: Session, kind: Kind, record_id: int):
    record = db.get(kind.model, record_id)
    if record is None:
        raise AppException(message=f"{kind.label} not found", status_code=404)
    return record


def require(db: Session, kind: Kind, record_id: int | None) -> None:
    """Refuse a product that names a unit or brand that does not exist."""
    if record_id is not None:
        _get(db, kind, record_id)


def _refuse_taken(db: Session, kind: Kind, name: str, own_id: int | None = None) -> None:
    db.execute(select(func.pg_advisory_xact_lock(NAME_LOCK_KEY)))
    query = select(kind.model.id).where(func.lower(kind.column) == func.lower(name))
    if own_id is not None:
        query = query.where(kind.model.id != own_id)
    if db.execute(query.limit(1)).first() is not None:
        raise AppException(message=f"{kind.label} already exists", status_code=409)


def _row(kind: Kind, record, count: int) -> dict[str, Any]:
    return {"id": record.id, "name": getattr(record, kind.attr), "product_count": count}


def _counts(db: Session, kind: Kind, ids: list[int]) -> Counter:
    """How many products use each: a unit also as a bigger one, such as a carton (never both for one product)."""
    used = [kind.used_by] + ([ProductUnitConversion.from_unit_id] if kind is UNITS else [])
    return sum((Counter(dict(db.execute(select(column, func.count()).where(column.in_(ids)).group_by(column)).all()))
                for column in used), Counter())


def _count(db: Session, kind: Kind, record_id: int) -> int:
    return _counts(db, kind, [record_id])[record_id]


def _audit(db: Session, kind: Kind, user: User, action: str, record_id: int, text: str) -> None:
    db.add(AuditLog(username=user.username, action=f"{action}_{kind.label.upper()}", table_name=kind.model.__tablename__,
                    record_id=record_id, description=text[:500]))


def list_service(db: Session, kind: Kind, params: ListParams) -> dict[str, Any]:
    if params.sort_by is None:
        params = replace(params, sort_by="name", sort_order="asc")
    ordering = resolve_ordering(params, {"id": kind.model.id, "name": kind.column}, "name", kind.model.id)
    query = db.query(kind.model)
    if params.search:
        query = query.filter(kind.column.ilike(f"%{params.search}%"))
    records, total = paginate(query, params, ordering)
    counts = _counts(db, kind, [r.id for r in records])
    return paginated_body([_row(kind, r, counts[r.id]) for r in records], total, params,
                          f"{kind.plural} retrieved successfully")


def create_service(db: Session, kind: Kind, name: str, user: User) -> dict[str, Any]:
    name = clean_name(name)
    with UnitOfWork(db):
        _refuse_taken(db, kind, name)
        record = new_record(kind, name)
        db.add(record)
        db.flush()
        _audit(db, kind, user, "CREATE", record.id, f"Create {kind.label}: {name}")
    return _row(kind, record, 0)


def rename_service(db: Session, kind: Kind, record_id: int, name: str, user: User) -> dict[str, Any]:
    name = clean_name(name)
    with UnitOfWork(db):
        record = _get(db, kind, record_id)
        _refuse_taken(db, kind, name, own_id=record.id)
        old = getattr(record, kind.attr)
        if name != old:
            setattr(record, kind.attr, name)
            _audit(db, kind, user, "UPDATE", record.id, f"Update {kind.label}: {old} -> {name}")
    return _row(kind, record, _count(db, kind, record.id))


def delete_service(db: Session, kind: Kind, record_id: int, user: User) -> dict[str, Any]:
    with UnitOfWork(db):
        record = _get(db, kind, record_id)
        if _count(db, kind, record.id):
            raise AppException(message=f"Products use this {kind.label.lower()}", status_code=409)
        row = _row(kind, record, 0)
        db.delete(record)
        _audit(db, kind, user, "DELETE", record.id, f"Delete {kind.label}: {row['name']}")
    return row
