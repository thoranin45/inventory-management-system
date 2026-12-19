"""C1: individual (retail) customers, sales channels and a ship-to per order.

Additive only.

* customers.customer_type: ``JURISTIC`` (a company; every existing row) or
  ``INDIVIDUAL`` (a person buying for themselves, e.g. through LINE OA or
  Facebook). customers.line_id and customers.facebook: optional contact
  handles typed by staff. They are NOT the LINE Messaging API user id; that
  arrives with I2, through a link code the customer sends.
* sales_orders.sales_channel: where the order came from (``DIRECT``, the
  default and every existing row, ``STORE``, ``PHONE``, ``LINE``,
  ``FACEBOOK``, ``OTHER``).
* sales_orders.ship_to (JSONB): who and where this order ships to, copied
  from the customer when the order is created and editable until it ships.
  Orders created before this revision keep NULL and keep printing the
  customer's current name, phone and address on the packing slip and label.

Downgrade drops the new columns.

Revision ID: k01a00000001
Revises: j01a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "k01a00000001"
down_revision = "j01a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "customers",
        sa.Column("customer_type", sa.String(16), nullable=False, server_default=sa.text("'JURISTIC'")),
    )
    op.add_column("customers", sa.Column("line_id", sa.String(100), nullable=True))
    op.add_column("customers", sa.Column("facebook", sa.String(150), nullable=True))
    op.create_check_constraint(
        "ck_customers_customer_type",
        "customers",
        "customer_type = 'JURISTIC' OR customer_type = 'INDIVIDUAL'",
    )
    # A branch code is a company's; a person has none.
    op.create_check_constraint(
        "ck_customers_individual_no_branch",
        "customers",
        "customer_type = 'JURISTIC' OR branch_code IS NULL",
    )

    op.add_column(
        "sales_orders",
        sa.Column("sales_channel", sa.String(16), nullable=False, server_default=sa.text("'DIRECT'")),
    )
    op.add_column("sales_orders", sa.Column("ship_to", postgresql.JSONB(), nullable=True))
    op.create_check_constraint(
        "ck_sales_orders_sales_channel",
        "sales_orders",
        "sales_channel = 'DIRECT' OR sales_channel = 'STORE' OR sales_channel = 'PHONE' "
        "OR sales_channel = 'LINE' OR sales_channel = 'FACEBOOK' OR sales_channel = 'OTHER'",
    )
    op.create_check_constraint(
        "ck_sales_orders_ship_to_object",
        "sales_orders",
        "ship_to IS NULL OR jsonb_typeof(ship_to) = 'object'",
    )
    op.create_index("ix_sales_orders_sales_channel", "sales_orders", ["sales_channel"])


def downgrade() -> None:
    op.drop_index("ix_sales_orders_sales_channel", table_name="sales_orders")
    op.drop_constraint("ck_sales_orders_ship_to_object", "sales_orders", type_="check")
    op.drop_constraint("ck_sales_orders_sales_channel", "sales_orders", type_="check")
    op.drop_column("sales_orders", "ship_to")
    op.drop_column("sales_orders", "sales_channel")
    op.drop_constraint("ck_customers_individual_no_branch", "customers", type_="check")
    op.drop_constraint("ck_customers_customer_type", "customers", type_="check")
    op.drop_column("customers", "facebook")
    op.drop_column("customers", "line_id")
    op.drop_column("customers", "customer_type")
