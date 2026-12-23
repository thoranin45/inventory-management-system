from datetime import date
from decimal import Decimal

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.batch_eligibility import stored_day_bounds
from app.models import (
    Customer,
    FulfillmentAttemptReceipt,
    Product,
    ProductBatch,
    SalesOrder,
    SalesOrderBatchAllocation,
    SalesOrderItem,
    SalesReturnReceipt,
    StockTransaction,
    User,
)


class SalesOrderRepository:
    def __init__(
        self,
        db: Session,
    ):
        self.db = db

    # =========================================================
    # Customer
    # =========================================================

    def get_customer_by_id(
        self,
        customer_id: int,
    ) -> Customer | None:
        return (
            self.db.query(Customer)
            .filter(
                Customer.id == customer_id
            )
            .first()
        )

    # =========================================================
    # Product
    # =========================================================

    def get_active_product_by_id(
        self,
        product_id: int,
    ) -> Product | None:
        return (
            self.db.query(Product)
            .filter(
                Product.id == product_id,
                Product.is_active.is_(True),
            )
            .first()
        )

    def get_product_by_id(
        self,
        product_id: int,
    ) -> Product | None:
        return (
            self.db.query(Product)
            .filter(
                Product.id == product_id
            )
            .first()
        )

    def get_product_by_id_for_update(
        self,
        product_id: int,
    ) -> Product | None:
        return (
            self.db.query(Product)
            .filter(
                Product.id == product_id
            )
            .populate_existing().with_for_update()
            .first()
        )
    # =========================================================
    # Sales Order
    # =========================================================

    def create_sales_order(
        self,
        sales_order: SalesOrder,
    ) -> SalesOrder:
        self.db.add(sales_order)
        self.db.flush()

        return sales_order

    def update_sales_order(
        self,
        sales_order: SalesOrder,
    ) -> SalesOrder:
        self.db.add(sales_order)

        return sales_order

    def get_sales_order_by_id(
        self,
        sales_order_id: int,
    ) -> SalesOrder | None:
        return (
            self.db.query(SalesOrder)
            .filter(
                SalesOrder.id == sales_order_id
            )
            .first()
        )

    def get_sales_order_by_id_for_update(
        self,
        sales_order_id: int,
    ) -> SalesOrder | None:
        return (
            self.db.query(SalesOrder)
            .filter(
                SalesOrder.id == sales_order_id
            )
            .populate_existing().with_for_update()
            .first()
        )
    
    def get_all_sales_orders(
        self,
    ) -> list[SalesOrder]:
        return (
            self.db.query(SalesOrder)
            .order_by(
                SalesOrder.created_at.desc(),
                SalesOrder.id.desc(),
            )
            .all()
        )

    # =========================================================
    # Sales Order Item
    # =========================================================

    def create_sales_order_item(
        self,
        sales_order_item: SalesOrderItem,
    ) -> SalesOrderItem:
        self.db.add(sales_order_item)
        self.db.flush()

        return sales_order_item

    def delete_order_items(self, sales_order_id: int) -> None:
        self.db.query(SalesOrderItem).filter(SalesOrderItem.sales_order_id == sales_order_id).delete()

    def get_order_items(
        self,
        sales_order_id: int,
    ) -> list[SalesOrderItem]:
        return (
            self.db.query(SalesOrderItem)
            .filter(
                SalesOrderItem.sales_order_id
                == sales_order_id
            )
            .order_by(
                SalesOrderItem.id.asc()
            )
            .all()
        )

    def get_order_items_of_product(
        self,
        sales_order_id: int,
        product_id: int,
    ) -> list[SalesOrderItem]:
        """The lines of one product: more than one when it was sold in two units."""
        return (
            self.db.query(SalesOrderItem)
            .filter(
                SalesOrderItem.sales_order_id
                == sales_order_id,
                SalesOrderItem.product_id
                == product_id,
            )
            .order_by(
                SalesOrderItem.id.asc()
            )
            .all()
        )

    # =========================================================
    # Batch
    # =========================================================

    def get_available_batches_fefo(
        self,
        product_id: int,
    ) -> list[ProductBatch]:
        # Deterministic FEFO order: dated lots first (earliest expiry), NULL last.
        return (
            self.db.query(ProductBatch)
            .filter(
                ProductBatch.product_id
                == product_id,
            )
            .order_by(
                ProductBatch.expiry_date.asc().nulls_last(),
                ProductBatch.created_at.asc(),
                ProductBatch.id.asc(),
            )
            .all()
        )

    def get_batch_by_id(
        self,
        batch_id: int,
    ) -> ProductBatch | None:
        return (
            self.db.query(ProductBatch)
            .filter(
                ProductBatch.id == batch_id
            )
            .first()
        )

    def get_batch_by_id_for_update(
        self,
        batch_id: int,
    ) -> ProductBatch | None:
        return (
            self.db.query(ProductBatch)
            .filter(
                ProductBatch.id == batch_id
            )
            .populate_existing().with_for_update()
            .first()
        )
    
    # =========================================================
    # Batch Allocation
    # =========================================================

    def create_batch_allocation(
        self,
        allocation: SalesOrderBatchAllocation,
    ) -> SalesOrderBatchAllocation:
        self.db.add(allocation)

        return allocation

    def get_item_allocations(
        self,
        sales_order_id: int,
        sales_order_item_id: int,
    ) -> list[SalesOrderBatchAllocation]:
        return (
            self.db.query(
                SalesOrderBatchAllocation
            )
            .filter(
                SalesOrderBatchAllocation.sales_order_id
                == sales_order_id,
                SalesOrderBatchAllocation.sales_order_item_id
                == sales_order_item_id,
            )
            .order_by(
                SalesOrderBatchAllocation.id.asc()
            )
            .all()
        )

    # =========================================================
    # Stock Transaction
    # =========================================================

    def create_stock_transaction(
        self,
        transaction: StockTransaction,
    ) -> StockTransaction:
        self.db.add(transaction)

        return transaction

    # V1-H1: sales-return idempotency receipts (parent-scoped, like PO receipts)
    def get_return_receipt(self, sales_order_id: int, operation_key: str) -> SalesReturnReceipt | None:
        return (self.db.query(SalesReturnReceipt)
                .filter_by(sales_order_id=sales_order_id, operation_key=operation_key).first())

    def create_return_receipt(self, receipt: SalesReturnReceipt) -> SalesReturnReceipt:
        self.db.add(receipt)
        self.db.flush()  # the unique constraint is checked here, before any stock moves
        return receipt

    # Results of keyed pick and pack scans. Callers hold the sales-order row lock,
    # which serialises every reader/writer of these rows.
    def get_fulfillment_receipt(self, sales_order_id: int, operation_key: str) -> FulfillmentAttemptReceipt | None:
        return (self.db.query(FulfillmentAttemptReceipt)
                .filter_by(sales_order_id=sales_order_id, operation_key=operation_key).first())

    def create_fulfillment_receipt(self, receipt: FulfillmentAttemptReceipt) -> FulfillmentAttemptReceipt:
        self.db.add(receipt)
        self.db.flush()  # constraint violations surface here, inside the caller's transaction
        return receipt

    def get_returned_quantity(
        self,
        so_number: str,
        product_id: int,
    ) -> Decimal:
        returned_quantity = (
            self.db.query(
                func.coalesce(
                    func.sum(
                        StockTransaction.quantity
                    ),
                    0,
                )
            )
            .filter(
                StockTransaction.product_id
                == product_id,
                StockTransaction.transaction_type
                == "SALE_RETURN",
                StockTransaction.remark.startswith(
                    f"Return from {so_number}."
                ),
            )
            .scalar()
        )

        return Decimal(
            returned_quantity or 0
        )

    def has_return_transaction(
        self,
        so_number: str,
    ) -> bool:
        transaction = (
            self.db.query(StockTransaction)
            .filter(
                StockTransaction.transaction_type
                == "SALE_RETURN",
                StockTransaction.remark.startswith(
                    f"Return from {so_number}."
                ),
            )
            .first()
        )

        return transaction is not None

    def get_order_allocations(self, sales_order_id):
        return (self.db.query(SalesOrderBatchAllocation)
                .filter(SalesOrderBatchAllocation.sales_order_id == sales_order_id)
                .order_by(SalesOrderBatchAllocation.id).all())

    # ---------------- Phase 8 work-queue support (grouped, no N+1) --------- #
    def list_query(self, *, search: str | None = None, status: str | None = None, channel: str | None = None,
                   date_from: date | None = None, date_to: date | None = None):
        """``date_from`` and ``date_to`` are business days, both included."""
        query = self.db.query(SalesOrder)
        if date_from:
            query = query.filter(SalesOrder.created_at >= stored_day_bounds(date_from)[0])
        if date_to:
            query = query.filter(SalesOrder.created_at < stored_day_bounds(date_to)[1])
        if channel:
            wanted = [c.strip().upper() for c in channel.split(",") if c.strip()]
            query = query.filter(SalesOrder.sales_channel.in_(wanted))
        if status:
            wanted = [s.strip().upper() for s in status.split(",") if s.strip()]
            query = query.filter(SalesOrder.status.in_(wanted))
        if search:
            like = f"%{search}%"
            query = query.outerjoin(
                Customer, Customer.id == SalesOrder.customer_id
            ).filter(
                or_(
                    SalesOrder.so_number.ilike(like),
                    SalesOrder.customer_reference.ilike(like),
                    SalesOrder.tracking_number.ilike(like),
                    Customer.customer_name.ilike(like),
                )
            )
        return query

    def status_counts(self) -> dict[str, int]:
        return {
            row[0]: row[1]
            for row in self.db.query(SalesOrder.status, func.count(SalesOrder.id))
            .group_by(SalesOrder.status)
            .all()
        }

    def item_aggregates(self, order_ids: list[int]) -> dict[int, tuple]:
        if not order_ids:
            return {}
        rows = (
            self.db.query(
                SalesOrderItem.sales_order_id,
                func.count(SalesOrderItem.id),
                func.coalesce(func.sum(SalesOrderItem.quantity), 0),
            )
            .filter(SalesOrderItem.sales_order_id.in_(order_ids))
            .group_by(SalesOrderItem.sales_order_id)
            .all()
        )
        return {r[0]: (int(r[1]), Decimal(str(r[2]))) for r in rows}

    def fulfillment_aggregates(self, order_ids: list[int]) -> dict[int, tuple]:
        if not order_ids:
            return {}
        rows = (
            self.db.query(
                SalesOrderBatchAllocation.sales_order_id,
                func.coalesce(func.sum(SalesOrderBatchAllocation.quantity), 0),
                func.coalesce(func.sum(SalesOrderBatchAllocation.picked_quantity), 0),
                func.coalesce(func.sum(SalesOrderBatchAllocation.packed_quantity), 0),
            )
            .filter(SalesOrderBatchAllocation.sales_order_id.in_(order_ids))
            .group_by(SalesOrderBatchAllocation.sales_order_id)
            .all()
        )
        return {
            r[0]: (Decimal(str(r[1])), Decimal(str(r[2])), Decimal(str(r[3])))
            for r in rows
        }

    def blocked_by_expiry_ids(self, order_ids: list[int], today) -> set[int]:
        if not order_ids:
            return set()
        return {
            row[0]
            for row in self.db.query(SalesOrderBatchAllocation.sales_order_id)
            .join(ProductBatch, ProductBatch.id == SalesOrderBatchAllocation.batch_id)
            .filter(
                SalesOrderBatchAllocation.sales_order_id.in_(order_ids),
                ProductBatch.expiry_date.isnot(None),
                ProductBatch.expiry_date < today,
            )
            .distinct()
        }

    def all_blocked_by_expiry_ids(self, today, statuses: list[str]) -> set[int]:
        return {
            row[0]
            for row in self.db.query(SalesOrderBatchAllocation.sales_order_id)
            .join(SalesOrder, SalesOrder.id == SalesOrderBatchAllocation.sales_order_id)
            .join(ProductBatch, ProductBatch.id == SalesOrderBatchAllocation.batch_id)
            .filter(
                SalesOrder.status.in_(statuses),
                ProductBatch.expiry_date.isnot(None),
                ProductBatch.expiry_date < today,
            )
            .distinct()
        }

    def customer_names(self, customer_ids: list[int]) -> dict[int, str]:
        if not customer_ids:
            return {}
        return {
            row[0]: row[1]
            for row in self.db.query(Customer.id, Customer.customer_name)
            .filter(Customer.id.in_(customer_ids))
            .all()
        }

    def lot_numbers(self, sales_order_id: int) -> dict[int, str]:
        """Lot number of every batch this order takes stock from, by batch id."""
        return dict(
            self.db.query(ProductBatch.id, ProductBatch.lot_no)
            .join(SalesOrderBatchAllocation, SalesOrderBatchAllocation.batch_id == ProductBatch.id)
            .filter(SalesOrderBatchAllocation.sales_order_id == sales_order_id)
            .all()
        )

    def usernames(self, user_ids: list[int]) -> dict[int, str]:
        if not user_ids:
            return {}
        return dict(self.db.query(User.id, User.username).filter(User.id.in_(user_ids)).all())

    def shipped_today_count(self, day_start, day_end) -> int:
        return (
            self.db.query(func.count(SalesOrder.id))
            .filter(
                SalesOrder.shipped_at.isnot(None),
                SalesOrder.shipped_at >= day_start,
                SalesOrder.shipped_at < day_end,
            )
            .scalar()
        )
