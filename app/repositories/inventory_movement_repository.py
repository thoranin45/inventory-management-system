from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Date, and_, case, cast, func, or_
from sqlalchemy.orm import Session, joinedload

from app.core.batch_eligibility import business_timezone
from app.core.timestamps import business_day_range
from app.models import InventoryMovement, User, Warehouse
from app.schemas.inventory_movement_schema import MOVEMENT_GROUPS

STOCK_TRANSACTION_REFERENCE = "STOCK_TRANSACTION"


class InventoryMovementRepository:
    def __init__(
        self,
        db: Session,
    ) -> None:
        self.db = db

    def create(
        self,
        movement: InventoryMovement,
    ) -> InventoryMovement:
        self.db.add(movement)
        self.db.flush()

        return movement

    def get_all(
        self,
    ) -> list[InventoryMovement]:
        return (
            self.db.query(InventoryMovement)
            .order_by(
                InventoryMovement.created_at.desc(),
                InventoryMovement.id.desc(),
            )
            .all()
        )

    def get_by_product(
        self,
        product_id: int,
    ) -> list[InventoryMovement]:
        return (
            self.db.query(InventoryMovement)
            .filter(
                InventoryMovement.product_id
                == product_id
            )
            .order_by(
                InventoryMovement.created_at.desc(),
                InventoryMovement.id.desc(),
            )
            .all()
        )

    def daily_in_out(self, first: date, last: date, product_id: int | None = None) -> dict[date, tuple[int, int, Decimal, Decimal]]:
        """Business day -> (lines in, lines out, quantity in, quantity out), days without any left out.

        In or out is what the line did to the balance, so a correction counts
        on its own side. Transfers are left out: the goods stay ours. A row
        recorded before ``recorded_at_utc`` existed counts by ``created_at``
        read as UTC, which is how the servers have always run.
        """
        bounds = business_day_range(first, last)
        moment = func.coalesce(InventoryMovement.recorded_at_utc, func.timezone("UTC", InventoryMovement.created_at))
        day = cast(func.timezone(business_timezone().key, moment), Date)
        change = InventoryMovement.balance_after - InventoryMovement.balance_before
        query = self.db.query(
            day,
            func.count().filter(change > 0),
            func.count().filter(change < 0),
            func.coalesce(func.sum(change).filter(change > 0), 0),
            func.coalesce(-func.sum(change).filter(change < 0), 0),
        ).filter(
            InventoryMovement.created_at >= bounds.possible_start,  # indexed; the exact test follows
            moment >= bounds.exact_start,
            moment < bounds.exact_end,
            InventoryMovement.movement_type.not_in(MOVEMENT_GROUPS["TRANSFER"]),
        )
        if product_id is not None:
            query = query.filter(InventoryMovement.product_id == product_id)
        return {row[0]: tuple(row[1:]) for row in query.group_by(day)}

    @staticmethod
    def _reference_predicate(reference_type: str, reference_id: int):
        """``(reference_type, reference_id)`` match.

        Phase 14C: an approved adjustment's movement now references its
        request (STOCK_ADJUSTMENT_REQUEST) and keeps the transaction in the
        ``stock_transaction_id`` FK, so a STOCK_TRANSACTION lookup must also
        match that FK -- otherwise every post-14C adjustment would vanish
        from transaction-based lookups. One OR predicate, so a row matching
        both ways is still returned once. Every other reference type keeps
        its exact pre-14C semantics.
        """
        legacy = and_(
            InventoryMovement.reference_type == reference_type,
            InventoryMovement.reference_id == reference_id,
        )
        if reference_type == STOCK_TRANSACTION_REFERENCE:
            return or_(legacy, InventoryMovement.stock_transaction_id == reference_id)
        return legacy

    def get_by_reference(
        self,
        reference_type: str,
        reference_id: int,
    ) -> list[InventoryMovement]:
        return (
            self.db.query(InventoryMovement)
            .filter(
                self._reference_predicate(reference_type, reference_id)
            )
            .order_by(
                InventoryMovement.id.asc()
            )
            .all()
        )

    def search(
        self,
        *,
        page: int = 1,
        size: int = 50,
        product_id: int | None = None,
        warehouse_id: int | None = None,
        location_id: int | None = None,
        batch_id: int | None = None,
        movement_type: str | None = None,
        reference_type: str | None = None,
        reference_id: int | None = None,
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        business_days=None,
        movement_types: tuple[str, ...] | None = None,
        reference_number: str | None = None,
        actor_username: str | None = None,
        include_transit: bool = True,
        ascending: bool = False,
        chronological: bool = False,
    ) -> tuple[
        list[InventoryMovement],
        int,
    ]:
        """Legacy filters keep their exact pre-14C semantics (including raw
        naive ``date_from``/``date_to`` comparison). Phase 14C adds:

        - ``business_days`` (``app.core.timestamps.BusinessDayBounds``):
          a verified row (``recorded_at_utc`` set) matches the exact aware
          range; an unverified row (``recorded_at_utc`` NULL) matches its
          naive ``created_at`` against the conservative "possible" range, so
          a row whose zone is unproven is never silently dropped. Count and
          page use this same predicate.
        - ``movement_types`` (from ``movement_group``), ``reference_number``
          (exact), ``actor_username`` (exact, current username of
          ``created_by``), ``include_transit``, ``ascending`` and
          ``chronological`` (the ledger ordering contract, see below).

        Product/batch/warehouse/location/actor are eager-loaded in the page
        query itself (all many-to-one), so a page costs one count + one
        select regardless of size. No ``is_active`` predicate is applied to
        any related entity: inactive history stays visible.
        """
        query = self.db.query(
            InventoryMovement
        )

        if not include_transit:
            transit_ids = (
                self.db.query(Warehouse.id)
                .filter(or_(
                    Warehouse.warehouse_code == "__TRANSIT__",
                    Warehouse.warehouse_type == "TRANSIT",
                ))
            )
            query = query.filter(
                InventoryMovement.warehouse_id.not_in(transit_ids.scalar_subquery())
            )

        if movement_types is not None:
            query = query.filter(
                InventoryMovement.movement_type.in_(movement_types)
            )

        if reference_number is not None:
            query = query.filter(
                InventoryMovement.reference_number == reference_number
            )

        if actor_username is not None:
            actor_ids = self.db.query(User.id).filter(User.username == actor_username)
            query = query.filter(
                InventoryMovement.created_by_user_id.in_(actor_ids.scalar_subquery())
            )

        if business_days is not None:
            recorded = InventoryMovement.recorded_at_utc
            created = InventoryMovement.created_at
            query = query.filter(or_(
                and_(
                    recorded.is_not(None),
                    recorded >= business_days.exact_start,
                    recorded < business_days.exact_end,
                ),
                and_(
                    recorded.is_(None),
                    created >= business_days.possible_start,
                    created < business_days.possible_end,
                ),
            ))

        if product_id is not None:
            query = query.filter(
                InventoryMovement.product_id
                == product_id
            )

        if warehouse_id is not None:
            query = query.filter(
                InventoryMovement.warehouse_id
                == warehouse_id
            )

        if location_id is not None:
            query = query.filter(
                InventoryMovement.location_id
                == location_id
            )

        if batch_id is not None:
            query = query.filter(
                InventoryMovement.batch_id
                == batch_id
            )

        if movement_type is not None:
            query = query.filter(
                InventoryMovement.movement_type
                == movement_type
            )

        if reference_type is not None and reference_id is not None:
            query = query.filter(
                self._reference_predicate(reference_type, reference_id)
            )

        elif reference_type is not None:
            query = query.filter(
                InventoryMovement.reference_type
                == reference_type
            )

        elif reference_id is not None:
            query = query.filter(
                InventoryMovement.reference_id
                == reference_id
            )

        if date_from is not None:
            query = query.filter(
                InventoryMovement.created_at
                >= date_from
            )

        if date_to is not None:
            query = query.filter(
                InventoryMovement.created_at
                <= date_to
            )

        total = query.count()

        direction = (lambda column: column.asc()) if ascending else (lambda column: column.desc())
        if chronological:
            # Phase 14C ledger ordering contract (order_mode=chronological),
            # applied in SQL before LIMIT/OFFSET, same policy for asc and desc:
            #   1. verified rows (recorded_at_utc set) before unverified history,
            #      in BOTH directions -- the two groups are never interleaved,
            #      because unverified naive times cannot be compared with
            #      true instants;
            #   2. verified rows by recorded_at_utc (true chronology) -- the
            #      naive created_at never orders them;
            #   3. unverified rows by created_at (stored wall clock: a
            #      deterministic order, NOT a claim of true chronology);
            #   4. id as the stable final tie-breaker.
            recorded = InventoryMovement.recorded_at_utc
            ordering = (
                case((recorded.is_(None), 1), else_=0).asc(),
                direction(recorded),
                direction(case((recorded.is_(None), InventoryMovement.created_at), else_=None)),
                direction(InventoryMovement.id),
            )
        else:
            # Legacy ordering (default, unchanged): stored created_at, then id.
            ordering = (direction(InventoryMovement.created_at), direction(InventoryMovement.id))

        items = (
            query
            .options(
                joinedload(InventoryMovement.product),
                joinedload(InventoryMovement.batch),
                joinedload(InventoryMovement.warehouse),
                joinedload(InventoryMovement.location),
                joinedload(InventoryMovement.created_by),
            )
            .order_by(*ordering)
            .offset(
                (page - 1) * size
            )
            .limit(size)
            .all()
        )

        return items, total