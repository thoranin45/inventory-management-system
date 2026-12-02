"""F4a cost capture and cost-of-goods-sold snapshot.

Additive only: three nullable columns on existing tables plus checks.

- ``product_batches.unit_cost``: cost of one unit of the lot (PO price).
- ``products.average_cost``: moving average PO price for products that are
  not batch-tracked.
- ``sales_order_batch_allocations.unit_cost`` + ``cost_source``: the unit
  cost frozen when the order ships.

The upgrade back-fills from existing data, in this order:
1. Lot cost from the PO line that received the lot (a lot is received
   exactly once; a weighted average is used defensively if not).
2. Average cost of non-batch products: weighted average of all their PO
   receipts so far (an approximation: it ignores when stock was sold).
3. Cost snapshot of every allocation of an order that has already shipped:
   lot cost, else product average (non-batch), else standard cost when it is
   above 0, else UNKNOWN.

Downgrade drops the columns. It is allowed because nothing else depends on
them, but frozen cost snapshots are lost; upgrading again re-runs the
back-fill from current data.

Revision ID: f04a00000001
Revises: f03a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "f04a00000001"
down_revision = "f03a00000001"
branch_labels = None
depends_on = None

_SNAPSHOT_CHECK = (
    "(cost_source IS NULL AND unit_cost IS NULL) OR (cost_source ~ '^UNKNOWN$' AND unit_cost IS NULL) "
    "OR (cost_source ~ '^(PO|AVERAGE|STANDARD)$' AND unit_cost IS NOT NULL AND unit_cost >= 0)"
)


def upgrade() -> None:
    op.add_column("products", sa.Column("average_cost", sa.Numeric(18, 4), nullable=True))
    op.add_column("product_batches", sa.Column("unit_cost", sa.Numeric(18, 4), nullable=True))
    op.create_check_constraint("ck_product_batches_unit_cost_nonnegative", "product_batches",
                               "unit_cost IS NULL OR unit_cost >= 0")
    op.add_column("sales_order_batch_allocations", sa.Column("unit_cost", sa.Numeric(18, 4), nullable=True))
    op.add_column("sales_order_batch_allocations", sa.Column("cost_source", sa.String(16), nullable=True))
    op.create_check_constraint("ck_sales_allocations_cost_snapshot", "sales_order_batch_allocations",
                               _SNAPSHOT_CHECK)

    op.execute("""
        UPDATE product_batches b SET unit_cost = c.cost
        FROM (
            SELECT m.batch_id, ROUND(SUM(m.quantity * i.unit_price) / SUM(m.quantity), 4) AS cost
            FROM inventory_movements m
            JOIN purchase_order_items i ON i.id = m.purchase_order_item_id
            WHERE m.movement_type = 'PURCHASE_RECEIPT' AND m.batch_id IS NOT NULL AND m.quantity > 0
            GROUP BY m.batch_id
        ) c
        WHERE b.id = c.batch_id
    """)
    op.execute("""
        UPDATE products p SET average_cost = c.cost
        FROM (
            SELECT m.product_id, ROUND(SUM(m.quantity * i.unit_price) / SUM(m.quantity), 4) AS cost
            FROM inventory_movements m
            JOIN purchase_order_items i ON i.id = m.purchase_order_item_id
            WHERE m.movement_type = 'PURCHASE_RECEIPT' AND m.batch_id IS NULL AND m.quantity > 0
            GROUP BY m.product_id
        ) c
        WHERE p.id = c.product_id AND NOT COALESCE(p.track_batch, false)
    """)
    op.execute("""
        UPDATE sales_order_batch_allocations a SET
            unit_cost = CASE
                WHEN a.batch_id IS NOT NULL AND b.unit_cost IS NOT NULL THEN b.unit_cost
                WHEN a.batch_id IS NULL AND p.average_cost IS NOT NULL THEN p.average_cost
                WHEN p.standard_cost > 0 THEN p.standard_cost
            END,
            cost_source = CASE
                WHEN a.batch_id IS NOT NULL AND b.unit_cost IS NOT NULL THEN 'PO'
                WHEN a.batch_id IS NULL AND p.average_cost IS NOT NULL THEN 'AVERAGE'
                WHEN p.standard_cost > 0 THEN 'STANDARD'
                ELSE 'UNKNOWN'
            END
        FROM sales_orders o, products p, sales_order_batch_allocations a2
        LEFT JOIN product_batches b ON b.id = a2.batch_id
        WHERE a2.id = a.id AND o.id = a.sales_order_id AND p.id = a.product_id
          AND (o.shipment_number IS NOT NULL OR o.status IN ('SHIPPED', 'COMPLETED'))
    """)


def downgrade() -> None:
    op.drop_constraint("ck_sales_allocations_cost_snapshot", "sales_order_batch_allocations", type_="check")
    op.drop_column("sales_order_batch_allocations", "cost_source")
    op.drop_column("sales_order_batch_allocations", "unit_cost")
    op.drop_constraint("ck_product_batches_unit_cost_nonnegative", "product_batches", type_="check")
    op.drop_column("product_batches", "unit_cost")
    op.drop_column("products", "average_cost")
