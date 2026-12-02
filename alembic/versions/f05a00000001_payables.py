"""F4b payables: supplier tax fields, supplier bills, payment vouchers.

Additive only: three nullable columns on ``suppliers`` and four new tables.
Numbers come from ``document_sequences`` (doc types ``BL`` and ``PV``).

Downgrade is guarded: it refuses once any supplier bill or payment voucher
exists, because dropping the tables would destroy business documents.

Revision ID: f05a00000001
Revises: f04a00000001
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f05a00000001"
down_revision = "f04a00000001"
branch_labels = None
depends_on = None


def _user_fk(column: str, name: str):
    return sa.ForeignKeyConstraint([column], ["users.id"], name=name)


def _money(name: str):
    return sa.Column(name, sa.Numeric(14, 2), nullable=False)


def upgrade() -> None:
    op.add_column("suppliers", sa.Column("tax_id", sa.String(13), nullable=True))
    op.add_column("suppliers", sa.Column("branch_code", sa.String(5), nullable=True))
    op.add_column("suppliers", sa.Column("credit_term_days", sa.Integer(), nullable=True))
    op.create_check_constraint("ck_suppliers_tax_id_format", "suppliers", "tax_id ~ '^[0-9]{13}$'")
    op.create_check_constraint("ck_suppliers_branch_code_format", "suppliers", "branch_code ~ '^[0-9]{5}$'")
    op.create_check_constraint("ck_suppliers_credit_term_days_range", "suppliers",
                               "credit_term_days >= 0 AND credit_term_days <= 365")

    op.create_table(
        "supplier_bills",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("bill_number", sa.String(20), nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("supplier_id", sa.Integer(), nullable=False),
        sa.Column("purchase_order_id", sa.Integer(), nullable=True),
        sa.Column("supplier_invoice_no", sa.String(50), nullable=True),
        sa.Column("supplier_invoice_date", sa.Date(), nullable=True),
        sa.Column("bill_date", sa.Date(), nullable=True),
        sa.Column("credit_days", sa.SmallInteger(), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("supplier_snapshot", postgresql.JSONB(), nullable=True),
        _money("subtotal"), _money("discount_amount"), _money("vat_amount"), _money("grand_total"),
        sa.Column("void_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("issued_by_user_id", sa.Integer(), nullable=True),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("voided_by_user_id", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("bill_number"),
        sa.ForeignKeyConstraint(["supplier_id"], ["suppliers.id"], name="fk_supplier_bills_supplier"),
        sa.ForeignKeyConstraint(["purchase_order_id"], ["purchase_orders.id"],
                                name="fk_supplier_bills_purchase_order"),
        _user_fk("created_by_user_id", "fk_supplier_bills_created_by"),
        _user_fk("issued_by_user_id", "fk_supplier_bills_issued_by"),
        _user_fk("voided_by_user_id", "fk_supplier_bills_voided_by"),
        sa.CheckConstraint("status ~ '^(DRAFT|ISSUED|VOID)$'", name="ck_supplier_bills_status"),
        sa.CheckConstraint("(status = 'DRAFT') = (bill_number IS NULL)", name="ck_supplier_bills_number_iff_issued"),
        sa.CheckConstraint("credit_days >= 0 AND credit_days <= 365", name="ck_supplier_bills_credit_days_range"),
        sa.CheckConstraint("due_date IS NULL OR bill_date IS NULL OR due_date >= bill_date",
                           name="ck_supplier_bills_due_after_bill"),
        sa.CheckConstraint("subtotal >= 0 AND discount_amount >= 0 AND vat_amount >= 0 AND grand_total >= 0",
                           name="ck_supplier_bills_totals_nonnegative"),
    )
    op.create_index("uq_supplier_bills_active_supplier_invoice", "supplier_bills",
                    ["supplier_id", "supplier_invoice_no"], unique=True,
                    postgresql_where=sa.text("status <> 'VOID' AND supplier_invoice_no IS NOT NULL"))
    op.create_index("ix_supplier_bills_supplier_id", "supplier_bills", ["supplier_id"])
    op.create_index("ix_supplier_bills_purchase_order_id", "supplier_bills", ["purchase_order_id"])
    op.create_index("ix_supplier_bills_status_created_at", "supplier_bills", ["status", "created_at"])

    op.create_table(
        "supplier_bill_items",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("supplier_bill_id", sa.Integer(), nullable=False),
        sa.Column("line_no", sa.SmallInteger(), nullable=False),
        sa.Column("purchase_order_item_id", sa.Integer(), nullable=True),
        sa.Column("product_id", sa.Integer(), nullable=True),
        sa.Column("description", sa.String(300), nullable=False),
        sa.Column("quantity", sa.Numeric(18, 3), nullable=False),
        _money("unit_price"), _money("line_total"),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["supplier_bill_id"], ["supplier_bills.id"], name="fk_supplier_bill_items_bill",
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["purchase_order_item_id"], ["purchase_order_items.id"],
                                name="fk_supplier_bill_items_po_item"),
        sa.ForeignKeyConstraint(["product_id"], ["products.id"], name="fk_supplier_bill_items_product"),
        sa.UniqueConstraint("supplier_bill_id", "line_no", name="uq_supplier_bill_items_bill_line"),
        sa.CheckConstraint("line_no >= 1", name="ck_supplier_bill_items_line_no_positive"),
        sa.CheckConstraint("quantity > 0", name="ck_supplier_bill_items_quantity_positive"),
        sa.CheckConstraint("unit_price >= 0", name="ck_supplier_bill_items_unit_price_nonnegative"),
        sa.CheckConstraint("line_total >= 0", name="ck_supplier_bill_items_line_total_nonnegative"),
    )
    op.create_index("ix_supplier_bill_items_po_item", "supplier_bill_items", ["purchase_order_item_id"])

    op.create_table(
        "payment_vouchers",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("voucher_number", sa.String(20), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("supplier_id", sa.Integer(), nullable=False),
        sa.Column("paid_date", sa.Date(), nullable=False),
        sa.Column("method", sa.String(16), nullable=False),
        sa.Column("reference", sa.String(100), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        _money("amount_total"), _money("wht_total"), _money("settled_total"),
        sa.Column("client_request_id", sa.String(64), nullable=True),
        sa.Column("supplier_snapshot", postgresql.JSONB(), nullable=True),
        sa.Column("seller_snapshot", postgresql.JSONB(), nullable=True),
        sa.Column("void_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("voided_by_user_id", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("voucher_number"),
        sa.UniqueConstraint("client_request_id"),
        sa.ForeignKeyConstraint(["supplier_id"], ["suppliers.id"], name="fk_payment_vouchers_supplier"),
        _user_fk("created_by_user_id", "fk_payment_vouchers_created_by"),
        _user_fk("voided_by_user_id", "fk_payment_vouchers_voided_by"),
        sa.CheckConstraint("status ~ '^(ISSUED|VOID)$'", name="ck_payment_vouchers_status"),
        sa.CheckConstraint("method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_payment_vouchers_method"),
        sa.CheckConstraint("amount_total >= 0 AND wht_total >= 0", name="ck_payment_vouchers_totals_nonnegative"),
        sa.CheckConstraint("settled_total = amount_total + wht_total AND settled_total > 0",
                           name="ck_payment_vouchers_settled_total"),
    )
    op.create_index("ix_payment_vouchers_supplier_id", "payment_vouchers", ["supplier_id"])
    op.create_index("ix_payment_vouchers_status_paid_date", "payment_vouchers", ["status", "paid_date"])

    op.create_table(
        "payment_voucher_allocations",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("payment_voucher_id", sa.Integer(), nullable=False),
        sa.Column("line_no", sa.SmallInteger(), nullable=False),
        sa.Column("supplier_bill_id", sa.Integer(), nullable=False),
        _money("amount"), _money("wht_amount"),
        sa.Column("wht_certificate_no", sa.String(50), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["payment_voucher_id"], ["payment_vouchers.id"],
                                name="fk_payment_voucher_allocations_voucher", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["supplier_bill_id"], ["supplier_bills.id"],
                                name="fk_payment_voucher_allocations_bill"),
        sa.UniqueConstraint("payment_voucher_id", "supplier_bill_id",
                            name="uq_payment_voucher_allocations_voucher_bill"),
        sa.UniqueConstraint("payment_voucher_id", "line_no", name="uq_payment_voucher_allocations_voucher_line"),
        sa.CheckConstraint("line_no >= 1", name="ck_payment_voucher_allocations_line_no_positive"),
        sa.CheckConstraint("amount >= 0 AND wht_amount >= 0", name="ck_payment_voucher_allocations_nonnegative"),
        sa.CheckConstraint("amount + wht_amount > 0", name="ck_payment_voucher_allocations_positive"),
    )
    op.create_index("ix_payment_voucher_allocations_bill_id", "payment_voucher_allocations", ["supplier_bill_id"])


def downgrade() -> None:
    bind = op.get_bind()
    bills = bind.execute(sa.text("SELECT count(*) FROM supplier_bills")).scalar()
    vouchers = bind.execute(sa.text("SELECT count(*) FROM payment_vouchers")).scalar()
    if bills or vouchers:
        raise RuntimeError(
            f"Refusing to downgrade f05a00000001: {bills} supplier bills and {vouchers} payment vouchers "
            "would be destroyed"
        )
    op.drop_index("ix_payment_voucher_allocations_bill_id", table_name="payment_voucher_allocations")
    op.drop_table("payment_voucher_allocations")
    op.drop_index("ix_payment_vouchers_status_paid_date", table_name="payment_vouchers")
    op.drop_index("ix_payment_vouchers_supplier_id", table_name="payment_vouchers")
    op.drop_table("payment_vouchers")
    op.drop_index("ix_supplier_bill_items_po_item", table_name="supplier_bill_items")
    op.drop_table("supplier_bill_items")
    op.drop_index("ix_supplier_bills_status_created_at", table_name="supplier_bills")
    op.drop_index("ix_supplier_bills_purchase_order_id", table_name="supplier_bills")
    op.drop_index("ix_supplier_bills_supplier_id", table_name="supplier_bills")
    op.drop_index("uq_supplier_bills_active_supplier_invoice", table_name="supplier_bills")
    op.drop_table("supplier_bills")
    op.drop_constraint("ck_suppliers_credit_term_days_range", "suppliers", type_="check")
    op.drop_constraint("ck_suppliers_branch_code_format", "suppliers", type_="check")
    op.drop_constraint("ck_suppliers_tax_id_format", "suppliers", type_="check")
    op.drop_column("suppliers", "credit_term_days")
    op.drop_column("suppliers", "branch_code")
    op.drop_column("suppliers", "tax_id")
