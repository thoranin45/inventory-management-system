"""The till: shifts with a cash count, discounts, and money given back for goods that come back.

Additive: four new tables, and columns that are empty or 0 on what is there already. The way back
refuses while a shift, a refund or a discount is kept.

Revision ID: ze1a00000001
Revises: zd1a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "ze1a00000001"
down_revision = "zd1a00000001"
branch_labels = None
depends_on = None

DISCOUNTED = (("sales_order_items", "ck_sales_order_items_discount_nonnegative"),
              ("adjustment_note_items", "ck_adjustment_note_items_discount_nonnegative"))


def _id() -> sa.Column:
    return sa.Column("id", sa.Integer(), primary_key=True)


def _money(name: str, **more) -> sa.Column:
    return sa.Column(name, sa.Numeric(14, 2), **{"nullable": False, **more})


def _to(name: str, target: str, constraint: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.Integer(), sa.ForeignKey(f"{target}.id", name=constraint), nullable=nullable)


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    for table, constraint in DISCOUNTED:
        op.add_column(table, _money("discount_amount", server_default=sa.text("0")))
        op.create_check_constraint(constraint, table, "discount_amount >= 0")

    op.create_table(
        "counter_settings",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("cashier_discount_percent", sa.Numeric(5, 2), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_counter_settings_single_row"),
        sa.CheckConstraint("cashier_discount_percent >= 0 AND cashier_discount_percent <= 100",
                           name="ck_counter_settings_discount_range"),
    )
    op.create_table(
        "counter_shifts",
        _id(),
        _to("user_id", "users", "fk_counter_shifts_user"),
        _now("opened_at"),
        _money("opening_cash"),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        _to("closed_by_user_id", "users", "fk_counter_shifts_closed_by", nullable=True),
        _money("counted_cash", nullable=True),
        _money("expected_cash", nullable=True),
        sa.Column("figures", JSONB(), nullable=True),
        sa.Column("note", sa.String(300), nullable=True),
        sa.CheckConstraint("opening_cash >= 0", name="ck_counter_shifts_opening_nonnegative"),
        sa.CheckConstraint("counted_cash IS NULL OR counted_cash >= 0", name="ck_counter_shifts_counted_nonnegative"),
        sa.CheckConstraint(
            "(closed_at IS NULL) = (closed_by_user_id IS NULL) AND (closed_at IS NULL) = (counted_cash IS NULL) "
            "AND (closed_at IS NULL) = (expected_cash IS NULL) AND (closed_at IS NULL) = (figures IS NULL)",
            name="ck_counter_shifts_closed_whole"),
    )
    op.create_index("uq_counter_shifts_open", "counter_shifts", ["user_id"], unique=True,
                    postgresql_where=sa.text("closed_at IS NULL"))
    op.create_index("ix_counter_shifts_opened_at", "counter_shifts", ["opened_at"])
    op.create_table(
        "counter_cash_moves",
        _id(),
        sa.Column("client_request_id", sa.String(64), nullable=False),
        _to("shift_id", "counter_shifts", "fk_counter_cash_moves_shift"),
        _money("amount"),
        sa.Column("reason", sa.String(200), nullable=False),
        _now("created_at"),
        sa.UniqueConstraint("client_request_id", name="uq_counter_cash_moves_client_request_id"),
        sa.CheckConstraint("amount <> 0", name="ck_counter_cash_moves_amount_not_zero"),
    )
    op.create_index("ix_counter_cash_moves_shift_id", "counter_cash_moves", ["shift_id"])

    op.add_column("counter_sales", _to("shift_id", "counter_shifts", "fk_counter_sales_shift", nullable=True))
    op.add_column("counter_sales", _money("bill_discount", server_default=sa.text("0")))
    op.add_column("counter_sales", sa.Column("bill_discount_shares", JSONB(), nullable=True))
    op.add_column("counter_sales", _to("discount_approved_by_user_id", "users",
                                       "fk_counter_sales_discount_approved_by", nullable=True))
    op.create_check_constraint("ck_counter_sales_bill_discount_nonnegative", "counter_sales", "bill_discount >= 0")
    op.create_index("ix_counter_sales_shift_id", "counter_sales", ["shift_id"])

    op.create_table(
        "counter_refunds",
        _id(),
        sa.Column("client_request_id", sa.String(64), nullable=False),
        sa.Column("request_fingerprint", sa.String(64), nullable=False),
        _to("counter_sale_id", "counter_sales", "fk_counter_refunds_sale"),
        _to("sales_return_receipt_id", "sales_return_receipts", "fk_counter_refunds_return_receipt"),
        _to("adjustment_note_id", "adjustment_notes", "fk_counter_refunds_adjustment_note"),
        _to("shift_id", "counter_shifts", "fk_counter_refunds_shift"),
        sa.Column("method", sa.String(16), nullable=False),
        _money("amount"),
        _now("refunded_at"),
        _to("refunded_by_user_id", "users", "fk_counter_refunds_refunded_by"),
        _to("approved_by_user_id", "users", "fk_counter_refunds_approved_by"),
        sa.UniqueConstraint("client_request_id", name="uq_counter_refunds_client_request_id"),
        sa.UniqueConstraint("adjustment_note_id", name="uq_counter_refunds_adjustment_note"),
        sa.UniqueConstraint("sales_return_receipt_id", name="uq_counter_refunds_return_receipt"),
        sa.CheckConstraint("amount > 0", name="ck_counter_refunds_amount_positive"),
        sa.CheckConstraint("method ~ '^(CASH|TRANSFER)$'", name="ck_counter_refunds_method"),
    )
    op.create_index("ix_counter_refunds_counter_sale_id", "counter_refunds", ["counter_sale_id"])
    op.create_index("ix_counter_refunds_shift_id", "counter_refunds", ["shift_id"])


def downgrade() -> None:
    kept = " UNION ALL ".join((
        "(SELECT 1 FROM counter_shifts LIMIT 1)",  # a refund and a cash move belong to one
        *(f"(SELECT 1 FROM {table} WHERE discount_amount > 0 LIMIT 1)" for table, _ in DISCOUNTED)))
    if op.get_bind().execute(sa.text(kept)).first():
        raise RuntimeError("shifts, refunds or discounts are kept here; restore a backup instead")
    op.drop_table("counter_refunds")
    op.drop_index("ix_counter_sales_shift_id", table_name="counter_sales")
    op.drop_constraint("ck_counter_sales_bill_discount_nonnegative", "counter_sales", type_="check")
    for column in ("discount_approved_by_user_id", "bill_discount_shares", "bill_discount", "shift_id"):
        op.drop_column("counter_sales", column)
    op.drop_table("counter_cash_moves")
    op.drop_table("counter_shifts")
    op.drop_table("counter_settings")
    for table, constraint in DISCOUNTED:
        op.drop_constraint(constraint, table, type_="check")
        op.drop_column(table, "discount_amount")
