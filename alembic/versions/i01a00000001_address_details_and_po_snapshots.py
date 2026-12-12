"""UI pack 3c: address detail parts, and purchase order snapshots.

Additive only.

* customers (address, billing_address), suppliers (address) and
  company_profile (address_th, address_en) each get seven nullable detail
  columns: ``<address>_house_no``, ``_building``, ``_floor``, ``_room``,
  ``_moo``, ``_soi`` and ``_road``. Existing rows keep everything they have:
  the 3b street line (``<address>_line``) still holds the old text and is
  shown as "more details" until someone moves it into the new fields. No
  value is split automatically, so no address can be broken by a guess.
* purchase_orders gets ``seller_snapshot`` and ``supplier_snapshot`` (JSONB),
  written when an order is confirmed, so the purchase order PDF reprints
  exactly as sent. Orders confirmed earlier keep NULL and print live data.

Downgrade drops the new columns. The printed address text columns are not
touched by either direction, so every address prints the same afterwards;
only the split into the new detail parts is lost.

Revision ID: i01a00000001
Revises: h01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "i01a00000001"
down_revision = "h01a00000001"
branch_labels = None
depends_on = None

DETAIL_PARTS = (
    ("house_no", 30),
    ("building", 150),
    ("floor", 20),
    ("room", 20),
    ("moo", 10),
    ("soi", 100),
    ("road", 100),
)
ADDRESSES = (
    ("customers", "address"),
    ("customers", "billing_address"),
    ("suppliers", "address"),
    ("company_profile", "address_th"),
    ("company_profile", "address_en"),
)


def upgrade() -> None:
    for table, text_column in ADDRESSES:
        for part, length in DETAIL_PARTS:
            op.add_column(table, sa.Column(f"{text_column}_{part}", sa.String(length), nullable=True))
    op.add_column("purchase_orders", sa.Column("seller_snapshot", postgresql.JSONB(), nullable=True))
    op.add_column("purchase_orders", sa.Column("supplier_snapshot", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("purchase_orders", "supplier_snapshot")
    op.drop_column("purchase_orders", "seller_snapshot")
    for table, text_column in reversed(ADDRESSES):
        for part, _length in reversed(DETAIL_PARTS):
            op.drop_column(table, f"{text_column}_{part}")
