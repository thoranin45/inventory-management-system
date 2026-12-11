"""UI pack 3b: addresses as separate parts, and the company logo.

Additive only.

* customers (address, billing_address), suppliers (address) and
  company_profile (address_th, address_en) each get five nullable part
  columns: ``<address>_line``, ``_subdistrict``, ``_district``, ``_province``
  and ``_postal_code`` (5 digits). The existing text column stays the printed
  address and is not changed here. Every existing address is copied into its
  ``_line`` part, so nothing is lost and the screen shows it in the house
  number / street field until someone splits it.
* ``company_logo``: one row (id = 1) holding the logo as PNG bytes, so the
  nightly database backup covers it.

Downgrade drops the new columns and the table. The printed text columns are
untouched, so every address still prints the same; only the split into parts
and the logo are lost.

Revision ID: h01a00000001
Revises: g01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "h01a00000001"
down_revision = "g01a00000001"
branch_labels = None
depends_on = None

# The street line is TEXT so an old free-text address (up to 1,000 characters
# on billing and company addresses) moves into it whole; the API limits new
# input to 300 characters.
PARTS = (
    ("line", None),
    ("subdistrict", 100),
    ("district", 100),
    ("province", 100),
    ("postal_code", 5),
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
        for part, length in PARTS:
            column_type = sa.Text() if length is None else sa.String(length)
            op.add_column(table, sa.Column(f"{text_column}_{part}", column_type, nullable=True))
        op.create_check_constraint(
            f"ck_{table}_{text_column}_postal_code_format",
            table,
            f"{text_column}_postal_code ~ '^[0-9]{{5}}$'",
        )
        # Keep every existing address: it becomes the house number / street part.
        op.execute(
            f"UPDATE {table} SET {text_column}_line = {text_column} "
            f"WHERE {text_column} IS NOT NULL AND btrim({text_column}) <> ''"
        )

    op.create_table(
        "company_logo",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("content_type", sa.String(32), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column(
            "updated_by_user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_company_logo_updated_by_user"),
            nullable=True,
        ),
        sa.CheckConstraint("id = 1", name="ck_company_logo_singleton"),
        sa.CheckConstraint("content_type = 'image/png'", name="ck_company_logo_content_type"),
        sa.CheckConstraint("byte_size > 0 AND byte_size <= 2097152", name="ck_company_logo_byte_size_range"),
        sa.CheckConstraint("width > 0 AND height > 0", name="ck_company_logo_dimensions_positive"),
    )


def downgrade() -> None:
    op.drop_table("company_logo")
    for table, text_column in reversed(ADDRESSES):
        op.drop_constraint(f"ck_{table}_{text_column}_postal_code_format", table, type_="check")
        for part, _length in reversed(PARTS):
            op.drop_column(table, f"{text_column}_{part}")
