from datetime import date, timedelta
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import case, func, or_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    AuditLog,
    Product,
    ProductBatch,
    StockBalance,
    Warehouse,
    WarehouseLocation,
)


class StockBalanceRepository:
    def __init__(
        self,
        db: Session,
    ) -> None:
        self.db = db

    def lock_inventory(self, product_ids: list[int]) -> None:
        """All inventory writers acquire product, batch, then balance locks.

        Product locks also serialize creation of previously absent balance keys.
        Call once with the complete product set, before taking inventory locks.
        """
        ids = sorted(set(product_ids))
        products = self.db.query(Product).filter(Product.id.in_(ids)).order_by(
            Product.id
        ).populate_existing().with_for_update().all()
        batches = self.db.query(ProductBatch).filter(ProductBatch.product_id.in_(ids)).order_by(
            ProductBatch.product_id, ProductBatch.id
        ).populate_existing().with_for_update().all()
        balances = self.db.query(StockBalance).filter(StockBalance.product_id.in_(ids)).order_by(
            StockBalance.product_id, StockBalance.warehouse_id, StockBalance.location_id,
            StockBalance.batch_id.nullsfirst(), StockBalance.id,
        ).populate_existing().with_for_update().all()
        for product in products:
            if product.stock_qty and not any(b.product_id == product.id for b in balances):
                raise HTTPException(409, "Inventory has stock without balance evidence; run the read-only diagnostic")
        for batch in batches:
            if batch.quantity and not any(b.batch_id == batch.id for b in balances):
                raise HTTPException(409, "Batch has stock without balance evidence; run the read-only diagnostic")

    def resolve_storage(self, warehouse_id: int | None = None, location_id: int | None = None):
        if warehouse_id is None and location_id is None:
            storage = self.get_default_storage()
            if storage is None:
                raise HTTPException(409, "Default warehouse/location not configured")
            return storage
        if warehouse_id is None or location_id is None:
            raise HTTPException(422, "warehouse_id and location_id must be supplied together")
        warehouse = self.db.query(Warehouse).filter(
            Warehouse.id == warehouse_id, Warehouse.is_active.is_(True),
        ).first()
        if warehouse is None:
            raise HTTPException(404, "Warehouse not found")
        location = self.db.query(WarehouseLocation).filter(
            WarehouseLocation.id == location_id, WarehouseLocation.warehouse_id == warehouse_id,
            WarehouseLocation.is_active.is_(True),
        ).first()
        if location is None:
            raise HTTPException(404, "Warehouse location not found")
        self.require_operational_storage(warehouse.id, location.id)
        return warehouse, location

    def list_warehouses(self, *, active_only: bool = True) -> list[Warehouse]:
        """Phase 14B: GET /warehouses. Excludes __TRANSIT__ -- mirrors the
        same exclusion every operational-availability query already uses,
        not a new filter invented for this endpoint."""
        query = self.db.query(Warehouse).filter(
            Warehouse.warehouse_type.is_distinct_from("TRANSIT"),
            Warehouse.warehouse_code != "__TRANSIT__",
        )
        if active_only:
            query = query.filter(Warehouse.is_active.is_(True))
        return query.order_by(Warehouse.warehouse_code).all()

    def product_quantity(self, product_id: int) -> Decimal:
        self.db.flush()
        return self.db.query(func.coalesce(func.sum(StockBalance.on_hand_qty), 0)).filter(
            StockBalance.product_id == product_id,
        ).scalar()

    def batch_quantity(self, batch_id: int) -> Decimal:
        self.db.flush()
        return self.db.query(func.coalesce(func.sum(StockBalance.on_hand_qty), 0)).filter(
            StockBalance.batch_id == batch_id,
        ).scalar()

    def sync_aggregates(self, product_id: int, actor: str) -> None:
        """Derive compatibility fields, retaining evidence of every changed value.

        This never changes balances, reservations, or historical ledger entries.
        The caller must hold lock_inventory's locks until its UnitOfWork ends.
        """
        product = self.db.get(Product, product_id)
        rows = [(product, "stock_qty", self.product_quantity(product_id), "products")]
        for batch in self.db.query(ProductBatch).filter_by(product_id=product_id).all():
            rows.append((batch, "quantity", self.batch_quantity(batch.id), "product_batches"))
        for row, field, derived, table in rows:
            previous = getattr(row, field)
            if previous != derived:
                self.db.add(AuditLog(
                    username=actor, action="DERIVE_INVENTORY_TOTAL", table_name=table,
                    record_id=row.id,
                    description=f"{field}: before={previous}; derived={derived}; source=StockBalance; no balance reconciliation",
                ))
                setattr(row, field, derived)

    def get_by_id(
        self,
        balance_id: int,
    ) -> StockBalance | None:
        return (
            self.db.query(StockBalance)
            .filter(
                StockBalance.id == balance_id
            )
            .first()
        )

    def get_all(
        self,
    ) -> list[StockBalance]:
        return (
            self.db.query(StockBalance)
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .filter(Warehouse.warehouse_type.is_distinct_from("TRANSIT"), Warehouse.warehouse_code != "__TRANSIT__")
            .order_by(
                StockBalance.product_id,
                StockBalance.warehouse_id,
                StockBalance.location_id,
                StockBalance.batch_id,
            )
            .all()
        )

    def get_by_product(
        self,
        product_id: int,
    ) -> list[StockBalance]:
        return (
            self.db.query(StockBalance)
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .filter(Warehouse.warehouse_type.is_distinct_from("TRANSIT"), Warehouse.warehouse_code != "__TRANSIT__", StockBalance.product_id == product_id)
            .order_by(
                StockBalance.warehouse_id,
                StockBalance.location_id,
                StockBalance.batch_id,
            )
            .all()
        )

    def _operational_filter(self, query):
        return query.join(
            Warehouse, Warehouse.id == StockBalance.warehouse_id
        ).filter(
            Warehouse.warehouse_type.is_distinct_from("TRANSIT"),
            Warehouse.warehouse_code != "__TRANSIT__",
        )

    def list_query(self, *, product_id: int | None = None):
        """Operational (non-transit) balances only."""
        query = self._operational_filter(self.db.query(StockBalance))
        if product_id is not None:
            query = query.filter(StockBalance.product_id == product_id)
        return query

    def in_transit_query(self, *, product_id: int | None = None):
        query = self.db.query(StockBalance).join(
            Warehouse, Warehouse.id == StockBalance.warehouse_id
        ).filter(
            or_(
                Warehouse.warehouse_type == "TRANSIT",
                Warehouse.warehouse_code == "__TRANSIT__",
            )
        )
        if product_id is not None:
            query = query.filter(StockBalance.product_id == product_id)
        return query

    def get_exact(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance | None:

        query = (
            self.db.query(StockBalance)
            .filter(
                StockBalance.product_id
                == product_id,
                StockBalance.warehouse_id
                == warehouse_id,
                StockBalance.location_id
                == location_id,
            )
        )

        if batch_id is None:
            query = query.filter(
                StockBalance.batch_id.is_(None)
            )
        else:
            query = query.filter(
                StockBalance.batch_id
                == batch_id
            )

        return query.first()

    def add(
        self,
        balance: StockBalance,
    ) -> StockBalance:
        self.db.add(balance)

        return balance

    def get_default_storage(
        self,
    ) -> tuple[Warehouse, WarehouseLocation] | None:
        warehouse = (
            self.db.query(Warehouse)
            .filter(
                Warehouse.warehouse_code == "MAIN",
                Warehouse.is_active.is_(True),
            )
            .first()
        )

        if warehouse is None:
            return None

        location = (
            self.db.query(WarehouseLocation)
            .filter(
                WarehouseLocation.warehouse_id
                == warehouse.id,
                WarehouseLocation.location_code
                == "DEFAULT",
                WarehouseLocation.is_active.is_(True),
            )
            .first()
        )

        if location is None:
            return None

        self.require_operational_storage(warehouse.id, location.id)
        return warehouse, location

    def get_default_product_balance(
        self,
        product_id: int,
    ) -> StockBalance | None:
        storage = self.get_default_storage()

        if storage is None:
            return None

        warehouse, location = storage

        return self.get_exact(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=None,
        )

    def create_default_product_balance(
        self,
        product_id: int,
    ) -> StockBalance:
        storage = self.get_default_storage()

        if storage is None:
            raise RuntimeError(
                "Default warehouse/location not configured"
            )

        warehouse, location = storage

        balance = StockBalance(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=None,
            on_hand_qty=0,
            reserved_qty=0,
        )

        self.db.add(balance)
        self.db.flush()

        return balance

    def get_default_batch_balance(
        self,
        product_id: int,
        batch_id: int,
    ) -> StockBalance | None:
        storage = self.get_default_storage()

        if storage is None:
            return None

        warehouse, location = storage

        return self.get_exact(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=batch_id,
        )


    def create_default_batch_balance(
        self,
        product_id: int,
        batch_id: int,
        on_hand_qty,
    ) -> StockBalance:
        storage = self.get_default_storage()

        if storage is None:
            raise RuntimeError(
                "Default warehouse/location not configured"
            )

        warehouse, location = storage

        balance = StockBalance(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=batch_id,
            on_hand_qty=on_hand_qty,
            reserved_qty=0,
        )

        self.db.add(balance)
        self.db.flush()

        return balance

    def get_balance(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance | None:
        return self.get_exact(
            product_id=product_id,
            warehouse_id=warehouse_id,
            location_id=location_id,
            batch_id=batch_id,
        )

    def get_balance_for_update(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance | None:
        return self.get_exact_for_update(
            product_id=product_id,
            warehouse_id=warehouse_id,
            location_id=location_id,
            batch_id=batch_id,
        )

    def get_exact_for_update(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance | None:

        query = (
            self.db.query(StockBalance)
            .filter(
                StockBalance.product_id
                == product_id,
                StockBalance.warehouse_id
                == warehouse_id,
                StockBalance.location_id
                == location_id,
            )
            .with_for_update()
        )

        if batch_id is None:
            query = query.filter(
                StockBalance.batch_id.is_(None)
            )
        else:
            query = query.filter(
                StockBalance.batch_id
                == batch_id
            )

        return query.first()

    def get_default_batch_balance_for_update(
        self,
        product_id: int,
        batch_id: int,
    ) -> StockBalance | None:
        storage = self.get_default_storage()

        if storage is None:
            return None

        warehouse, location = storage

        return self.get_exact_for_update(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=batch_id,
        )

    def get_default_product_balance_for_update(
        self,
        product_id: int,
    ) -> StockBalance | None:
        storage = self.get_default_storage()

        if storage is None:
            return None

        warehouse, location = storage

        return self.get_exact_for_update(
            product_id=product_id,
            warehouse_id=warehouse.id,
            location_id=location.id,
            batch_id=None,
        )

    def create_balance(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance:
        balance = StockBalance(
            product_id=product_id,
            warehouse_id=warehouse_id,
            location_id=location_id,
            batch_id=batch_id,
            on_hand_qty=Decimal("0"),
            reserved_qty=Decimal("0"),
        )

        self.db.add(balance)
        self.db.flush()

        return balance

    def get_or_create_balance(
        self,
        *,
        product_id: int,
        warehouse_id: int,
        location_id: int,
        batch_id: int | None,
    ) -> StockBalance:
        values = {
            "product_id": product_id,
            "warehouse_id": warehouse_id,
            "location_id": location_id,
            "batch_id": batch_id,
            "on_hand_qty": Decimal("0"),
            "reserved_qty": Decimal("0"),
        }

        statement = insert(
            StockBalance
        ).values(
            **values
        )

        if batch_id is None:
            statement = statement.on_conflict_do_nothing(
                index_elements=[
                    StockBalance.product_id,
                    StockBalance.warehouse_id,
                    StockBalance.location_id,
                ],
                index_where=(
                    StockBalance.batch_id.is_(None)
                ),
            )
        else:
            statement = statement.on_conflict_do_nothing(
                index_elements=[
                    StockBalance.product_id,
                    StockBalance.warehouse_id,
                    StockBalance.location_id,
                    StockBalance.batch_id,
                ],
                index_where=(
                    StockBalance.batch_id.is_not(None)
                ),
            )

        self.db.execute(
            statement
        )

        self.db.flush()

        balance = self.get_balance_for_update(
            product_id=product_id,
            warehouse_id=warehouse_id,
            location_id=location_id,
            batch_id=batch_id,
        )

        if balance is None:
            raise RuntimeError(
                "Failed to get or create stock balance"
            )

        return balance

    def require_operational_storage(self, warehouse_id, location_id):
        warehouse = self.db.get(Warehouse, warehouse_id)
        location = self.db.get(WarehouseLocation, location_id)
        if warehouse is None or location is None or location.warehouse_id != warehouse_id:
            raise HTTPException(404, "Warehouse/location not found")
        if (warehouse.warehouse_type == "TRANSIT" or warehouse.warehouse_code == "__TRANSIT__" or
                location.location_type == "TRANSIT" or location.location_code == "__TRANSIT__"):
            raise HTTPException(409, "System transit storage is not operationally selectable")

    def get_transit_storage(self):
        rows = self.db.query(Warehouse, WarehouseLocation).join(
            WarehouseLocation, WarehouseLocation.warehouse_id == Warehouse.id).filter(
            Warehouse.warehouse_code == "__TRANSIT__", Warehouse.warehouse_type == "TRANSIT",
            WarehouseLocation.location_code == "__TRANSIT__", WarehouseLocation.location_type == "TRANSIT",
            Warehouse.is_active.is_(True), WarehouseLocation.is_active.is_(True)).all()
        if len(rows) != 1:
            raise HTTPException(409, "System transit configuration is missing or incompatible")
        return rows[0]

    # ------------------------------------------------------------------ #
    # Phase 7: derived operational availability. Never persisted, never a
    # replacement for Product.stock_qty (which stays total owned inventory).
    # ------------------------------------------------------------------ #
    def _operational_available_query(self, today: date):
        return (
            self.db.query(
                StockBalance.product_id.label("product_id"),
                func.coalesce(
                    func.sum(StockBalance.on_hand_qty - StockBalance.reserved_qty), 0
                ).label("available"),
            )
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .outerjoin(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .filter(
                Warehouse.warehouse_type.is_distinct_from("TRANSIT"),
                Warehouse.warehouse_code != "__TRANSIT__",
                or_(
                    StockBalance.batch_id.is_(None),
                    ProductBatch.expiry_date.is_(None),
                    ProductBatch.expiry_date >= today,
                ),
            )
            .group_by(StockBalance.product_id)
        )

    def operational_available_quantity(self, product_id: int, today: date) -> Decimal:
        """SUM(on_hand - reserved) over operational (non-transit), non-expired balances."""
        row = (
            self._operational_available_query(today)
            .filter(StockBalance.product_id == product_id)
            .first()
        )
        return Decimal(str(row.available)) if row is not None else Decimal("0")

    def sellable_by_product(self, product_ids: list[int], today: date) -> dict[int, Decimal]:
        """What confirming a sales order can reserve now, per product.

        Sales take from MAIN/DEFAULT only and never from an expired lot, so this
        can be less than the operational availability above.
        """
        storage = self.get_default_storage()
        if storage is None or not product_ids:
            return {}
        warehouse, location = storage
        rows = (
            self.db.query(StockBalance.product_id,
                          func.sum(func.greatest(StockBalance.on_hand_qty - StockBalance.reserved_qty, 0)))
            .join(Product, Product.id == StockBalance.product_id)
            .outerjoin(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .filter(
                StockBalance.product_id.in_(product_ids),
                StockBalance.warehouse_id == warehouse.id,
                StockBalance.location_id == location.id,
                func.coalesce(Product.track_batch, False) == StockBalance.batch_id.isnot(None),
                or_(ProductBatch.expiry_date.is_(None), ProductBatch.expiry_date >= today),
            )
            .group_by(StockBalance.product_id)
        )
        return {product_id: Decimal(available) for product_id, available in rows}

    def operational_available_by_product(self, today: date) -> dict[int, Decimal]:
        return {
            row.product_id: Decimal(str(row.available))
            for row in self._operational_available_query(today).all()
        }

    # ------------------------------------------------------------------ #
    # Phase 8: batched derived inventory categories for list/dashboard views.
    # One grouped query per call. Never persisted; never a Product.stock_qty
    # replacement.
    # ------------------------------------------------------------------ #
    def _category_query(self, today: date, near_expiry_days: int, group_col):
        near_cutoff = today + timedelta(days=near_expiry_days)
        is_transit = or_(
            Warehouse.warehouse_type == "TRANSIT",
            Warehouse.warehouse_code == "__TRANSIT__",
        )
        expired = (
            ProductBatch.expiry_date.isnot(None) & (ProductBatch.expiry_date < today)
        )
        near = (
            ProductBatch.expiry_date.isnot(None)
            & (ProductBatch.expiry_date >= today)
            & (ProductBatch.expiry_date <= near_cutoff)
        )
        eligible = or_(
            StockBalance.batch_id.is_(None),
            ProductBatch.expiry_date.is_(None),
            ProductBatch.expiry_date >= today,
        )

        def s(predicate, col):
            return func.coalesce(
                func.sum(case((predicate, col), else_=0)), 0
            )

        return (
            self.db.query(
                group_col.label("key"),
                s(~is_transit, StockBalance.on_hand_qty).label("operational_on_hand"),
                s(~is_transit, StockBalance.reserved_qty).label("operational_reserved"),
                s(~is_transit & expired, StockBalance.on_hand_qty).label("expired"),
                s(~is_transit & near, StockBalance.on_hand_qty).label("near_expiry"),
                s(~is_transit & eligible, StockBalance.on_hand_qty).label("eligible_on_hand"),
                s(~is_transit & eligible, StockBalance.reserved_qty).label("eligible_reserved"),
                s(is_transit, StockBalance.on_hand_qty).label("in_transit"),
            )
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .outerjoin(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .group_by(group_col)
        )

    @staticmethod
    def _category_row(row) -> dict:
        eligible_on_hand = Decimal(str(row.eligible_on_hand))
        eligible_reserved = Decimal(str(row.eligible_reserved))
        return {
            "operational_available_quantity": eligible_on_hand - eligible_reserved,
            "reserved_quantity": Decimal(str(row.operational_reserved)),
            "expired_quantity": Decimal(str(row.expired)),
            "near_expiry_quantity": Decimal(str(row.near_expiry)),
            "transit_quantity": Decimal(str(row.in_transit)),
        }

    def inventory_categories_by_product(
        self, today: date, near_expiry_days: int, product_ids: list[int] | None = None
    ) -> dict[int, dict]:
        query = self._category_query(today, near_expiry_days, StockBalance.product_id)
        if product_ids is not None:
            if not product_ids:
                return {}
            query = query.filter(StockBalance.product_id.in_(product_ids))
        return {row.key: self._category_row(row) for row in query.all()}

    def inventory_categories_by_batch(
        self, today: date, near_expiry_days: int, batch_ids: list[int] | None = None
    ) -> dict[int, dict]:
        query = self._category_query(today, near_expiry_days, StockBalance.batch_id).filter(
            StockBalance.batch_id.isnot(None)
        )
        if batch_ids is not None:
            if not batch_ids:
                return {}
            query = query.filter(StockBalance.batch_id.in_(batch_ids))
        return {row.key: self._category_row(row) for row in query.all()}

    def lot_and_location_summary_by_product(
        self, today: date, product_ids: list[int]
    ) -> dict[int, dict]:
        """Phase 12D: display-only lot/location summary for the Stock page list.

        Two bulk queries (never one per row): balances joined to Warehouse +
        WarehouseLocation for location codes, and balances joined to
        ProductBatch for lot numbers / expiry. Both are grouped in Python
        per product_id — bounded by the callers's page of product_ids, so
        this never scans the whole table and never issues N+1 queries.

        This is a convenience rollup for the table row (which lot/location to
        show when there is exactly one, or how many when there are several);
        it is NOT the authoritative stock-status source — that stays
        `inventory_categories_by_product` (expired/near-expiry/available).
        """
        if not product_ids:
            return {}

        loc_rows = (
            self.db.query(
                StockBalance.product_id,
                Warehouse.warehouse_code,
                WarehouseLocation.location_code,
            )
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .join(WarehouseLocation, WarehouseLocation.id == StockBalance.location_id)
            .filter(
                StockBalance.product_id.in_(product_ids),
                StockBalance.on_hand_qty > 0,
            )
            .group_by(StockBalance.product_id, Warehouse.warehouse_code, WarehouseLocation.location_code)
            .all()
        )
        locations_by_product: dict[int, list[tuple[str, str]]] = {}
        for pid, wh_code, loc_code in loc_rows:
            locations_by_product.setdefault(pid, []).append((wh_code, loc_code))

        lot_rows = (
            self.db.query(
                StockBalance.product_id,
                ProductBatch.lot_no,
                ProductBatch.expiry_date,
            )
            .join(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .filter(
                StockBalance.product_id.in_(product_ids),
                StockBalance.batch_id.isnot(None),
                StockBalance.on_hand_qty > 0,
            )
            .group_by(StockBalance.product_id, ProductBatch.lot_no, ProductBatch.expiry_date)
            .all()
        )
        lots_by_product: dict[int, list[tuple[str | None, object]]] = {}
        for pid, lot_no, expiry_date in lot_rows:
            lots_by_product.setdefault(pid, []).append((lot_no, expiry_date))

        out: dict[int, dict] = {}
        for pid in product_ids:
            locs = locations_by_product.get(pid, [])
            lots = lots_by_product.get(pid, [])

            # Nearest-relevant lot: soonest not-yet-expired first (FEFO), else
            # the most recently expired one — never a lot chosen at random.
            nearest_lot_no = None
            nearest_expiry_date = None
            not_expired = sorted((l for l in lots if l[1] is not None and l[1] >= today), key=lambda l: l[1])
            if not_expired:
                nearest_lot_no, nearest_expiry_date = not_expired[0]
            else:
                expired = sorted((l for l in lots if l[1] is not None and l[1] < today), key=lambda l: l[1], reverse=True)
                if expired:
                    nearest_lot_no, nearest_expiry_date = expired[0]
                elif lots:
                    nearest_lot_no, nearest_expiry_date = lots[0]

            out[pid] = {
                "lot_count": len(lots),
                "nearest_lot_no": nearest_lot_no,
                "nearest_expiry_date": nearest_expiry_date,
                "location_count": len(locs),
                "primary_warehouse_code": locs[0][0] if len(locs) == 1 else None,
                "primary_location_code": locs[0][1] if len(locs) == 1 else None,
            }
        return out

    def inventory_category_totals(self, today: date, near_expiry_days: int) -> dict:
        """System-wide operational rollup for the dashboard summary. One query."""
        near_cutoff = today + timedelta(days=near_expiry_days)
        is_transit = or_(
            Warehouse.warehouse_type == "TRANSIT",
            Warehouse.warehouse_code == "__TRANSIT__",
        )
        expired = ProductBatch.expiry_date.isnot(None) & (ProductBatch.expiry_date < today)
        near = (
            ProductBatch.expiry_date.isnot(None)
            & (ProductBatch.expiry_date >= today)
            & (ProductBatch.expiry_date <= near_cutoff)
        )
        eligible = or_(
            StockBalance.batch_id.is_(None),
            ProductBatch.expiry_date.is_(None),
            ProductBatch.expiry_date >= today,
        )

        def s(predicate, col):
            return func.coalesce(func.sum(case((predicate, col), else_=0)), 0)

        row = (
            self.db.query(
                s(~is_transit & eligible, StockBalance.on_hand_qty).label("eligible_on_hand"),
                s(~is_transit & eligible, StockBalance.reserved_qty).label("eligible_reserved"),
                s(~is_transit, StockBalance.reserved_qty).label("operational_reserved"),
                s(~is_transit & expired, StockBalance.on_hand_qty).label("expired"),
                s(~is_transit & near, StockBalance.on_hand_qty).label("near_expiry"),
                s(is_transit, StockBalance.on_hand_qty).label("in_transit"),
            )
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .outerjoin(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .one()
        )
        eligible_on_hand = Decimal(str(row.eligible_on_hand))
        eligible_reserved = Decimal(str(row.eligible_reserved))
        return {
            "operational_available_quantity": eligible_on_hand - eligible_reserved,
            "reserved_quantity": Decimal(str(row.operational_reserved)),
            "expired_quantity": Decimal(str(row.expired)),
            "near_expiry_quantity": Decimal(str(row.near_expiry)),
            "in_transit_quantity": Decimal(str(row.in_transit)),
        }

    def inventory_category_product_counts(self, today: date, near_expiry_days: int) -> dict:
        """UI pack 3c: how many products have stock in each category.

        Quantities of different products are in different units (kg, bags,
        sacks), so the dashboard counts products instead of adding them up.
        Same categories as ``inventory_category_totals``; one query.
        """
        near_cutoff = today + timedelta(days=near_expiry_days)
        is_transit = or_(
            Warehouse.warehouse_type == "TRANSIT",
            Warehouse.warehouse_code == "__TRANSIT__",
        )
        expired = ProductBatch.expiry_date.isnot(None) & (ProductBatch.expiry_date < today)
        near = (
            ProductBatch.expiry_date.isnot(None)
            & (ProductBatch.expiry_date >= today)
            & (ProductBatch.expiry_date <= near_cutoff)
        )
        eligible = or_(
            StockBalance.batch_id.is_(None),
            ProductBatch.expiry_date.is_(None),
            ProductBatch.expiry_date >= today,
        )

        def s(predicate, col):
            return func.coalesce(func.sum(case((predicate, col), else_=0)), 0)

        per_product = (
            self.db.query(
                StockBalance.product_id.label("product_id"),
                func.coalesce(func.sum(StockBalance.on_hand_qty), 0).label("on_hand"),
                (s(~is_transit & eligible, StockBalance.on_hand_qty)
                 - s(~is_transit & eligible, StockBalance.reserved_qty)).label("available"),
                s(~is_transit, StockBalance.reserved_qty).label("reserved"),
                s(~is_transit & expired, StockBalance.on_hand_qty).label("expired"),
                s(~is_transit & near, StockBalance.on_hand_qty).label("near_expiry"),
                s(is_transit, StockBalance.on_hand_qty).label("in_transit"),
            )
            .join(Warehouse, Warehouse.id == StockBalance.warehouse_id)
            .outerjoin(ProductBatch, ProductBatch.id == StockBalance.batch_id)
            .group_by(StockBalance.product_id)
            .subquery()
        )

        def n(column):
            return func.count().filter(column > 0)

        row = self.db.query(
            n(per_product.c.on_hand).label("with_stock"),
            n(per_product.c.available).label("available"),
            n(per_product.c.reserved).label("reserved"),
            n(per_product.c.in_transit).label("in_transit"),
            n(per_product.c.expired).label("expired"),
            n(per_product.c.near_expiry).label("near_expiry"),
        ).one()
        return {key: int(getattr(row, key)) for key in
                ("with_stock", "available", "reserved", "in_transit", "expired", "near_expiry")}
