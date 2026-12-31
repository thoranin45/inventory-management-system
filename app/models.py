from decimal import Decimal

from sqlalchemy.orm import declarative_base, declared_attr, deferred, relationship
from sqlalchemy import (
    Column,
    Integer,
    String,
    Numeric,
    DateTime,
    Date,
    DateTime,
    Boolean,
    ForeignKey,
    SmallInteger,
    CheckConstraint,
    UniqueConstraint,
    PrimaryKeyConstraint,
    Index,
    LargeBinary,
    Text,
    Time,
    BigInteger,
    text,
)
from sqlalchemy.sql import func
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID

from app.core.thai_address import address_parts_of

Base = declarative_base()


class Product(Base):
    __tablename__ = "products"

    __table_args__ = (
        CheckConstraint(
            "stock_qty >= 0",
            name="ck_products_stock_qty_non_negative",
        ),

        Index(
            "ix_products_category_id",
            "category_id",
        ),
        Index(
            "ix_products_brand_id",
            "brand_id",
        ),
        Index(
            "ix_products_base_unit_id",
            "base_unit_id",
        ),
        Index(
            "ix_products_product_type",
            "product_type",
        ),
        Index(
            "ix_products_is_active",
            "is_active",
        ),
        Index("ix_products_product_name", "product_name"),
    )

    id = Column(Integer, primary_key=True)

    sku = Column(String(50), unique=True)

    barcode = Column(String(100), unique=True)

    product_name = Column(String(255))

    price = Column(Numeric(10, 2))

    stock_qty = Column(
         Numeric(18, 3),
        nullable=False,
        default=0,
    )

    image_url = Column(String(500))

    is_active = Column(Boolean, default=True)

    category_id = Column(
        Integer,
        ForeignKey("categories.id")
    )

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    product_type = Column(
        String(30),
        nullable=False,
        default="MERCHANDISE",
        server_default="MERCHANDISE",
    )

    brand_id = Column(
        Integer,
        ForeignKey("brands.id", name="fk_products_brand_id"),
        nullable=True,
    )

    base_unit_id = Column(
        Integer,
        ForeignKey("units.id", name="fk_products_base_unit_id"),
        nullable=True,
    )

    standard_cost = Column(
        Numeric(18, 4),
        nullable=False,
        default=0,
        server_default="0",
    )

    # F4a: moving weighted average of PO receipt prices, kept for products
    # that are not batch-tracked (their stock has no lot to carry a cost).
    # NULL until the first PO receipt after F4a.
    average_cost = Column(Numeric(18, 4), nullable=True)

    minimum_stock = Column(
        Numeric(18, 3),
        nullable=False,
        default=0,
        server_default="0",
    )

    maximum_stock = Column(
        Numeric(18, 3),
        nullable=True,
    )

    safety_stock = Column(
        Numeric(18, 3),
        nullable=False,
        default=0,
        server_default="0",
    )

    shelf_life_days = Column(
        Integer,
        nullable=True,
    )

    track_batch = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )

    track_expiry = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )

    track_weight = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )

    # zf1a00000001: customers can order it on the LINE order page
    sell_in_line = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    transactions = relationship(
        "StockTransaction",
        back_populates="product"
    )

    batches = relationship(
        "ProductBatch",
        back_populates="product"
    )

    category = relationship(
        "Category",
        back_populates="products"
    )

    brand = relationship(
        "Brand",
        back_populates="products",
    )

    base_unit = relationship(
        "Unit",
        back_populates="products",
    )

    unit_conversions = relationship(
        "ProductUnitConversion",
        back_populates="product",
        cascade="all, delete-orphan",
    )

    @property
    def unit_name(self) -> str | None:
        return self.base_unit.name if self.base_unit is not None else None

    def unit_with_barcode(self, barcode: str) -> "ProductUnitConversion | None":
        """The bigger unit this bar code is on; None when it is the product's own."""
        return next((c for c in self.unit_conversions if c.barcode == barcode), None)

    @property
    def units(self) -> list[dict]:
        """The bigger units it is bought and sold in, smallest first."""
        return [{"unit_id": c.from_unit_id, "unit_name": c.from_unit.name,
                 "factor": Decimal(c.conversion_factor).quantize(Decimal("0.001")),
                 "sale_price": c.sale_price, "barcode": c.barcode}
                for c in sorted(self.unit_conversions, key=lambda c: (c.conversion_factor, c.id))]

    @property
    def brand_name(self) -> str | None:
        return self.brand.brand_name if self.brand is not None else None


class Category(Base):
    __tablename__ = "categories"

    id = Column(Integer, primary_key=True)

    category_name = Column(
        String(255),
        unique=True
    )

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    products = relationship(
        "Product",
        back_populates="category"
    )

class Brand(Base):
    __tablename__ = "brands"

    __table_args__ = (
        UniqueConstraint("brand_code", name="uq_brands_brand_code"),
        UniqueConstraint("brand_name", name="uq_brands_brand_name"),
        PrimaryKeyConstraint("id", name="pk_brands"),
        Index(
            "ix_brands_is_active",
            "is_active",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    brand_code = Column(
        String(50),

        nullable=True,
    )

    brand_name = Column(
        String(255),

        nullable=False,
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    products = relationship(
        "Product",
        back_populates="brand",
    )


class LineUnitMixin:
    """The unit a document line was written in, such as a carton.

    ``quantity`` stays in the product's base unit, the one stock is counted in.
    ``unit_price`` is the price of one ``unit_name``, which holds ``unit_factor``
    base units, so a line is worth quantity x unit_price / unit_factor. 24 bottles
    at 100.00 a carton of 12 are 200.00.

    The names and the factor are what they were when the line was written; a later
    change to the product changes no document. Lines from before units existed
    have no names and a factor of 1.
    """

    @declared_attr
    def unit_id(cls):  # NULL: the base unit
        return Column(Integer, ForeignKey("units.id", name=f"fk_{cls.__tablename__}_unit", ondelete="SET NULL"),
                      nullable=True)

    unit_name = Column(String(100), nullable=True)
    unit_factor = Column(Numeric(12, 3), nullable=False, default=Decimal("1"), server_default=text("1"))
    base_unit_name = Column(String(100), nullable=True)


class Unit(Base):
    __tablename__ = "units"

    __table_args__ = (
        UniqueConstraint("code", name="uq_units_code"),
        PrimaryKeyConstraint("id", name="pk_units"),
        Index(
            "ix_units_unit_type",
            "unit_type",
        ),
        Index(
            "ix_units_is_active",
            "is_active",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    code = Column(
        String(20),

        nullable=False,
    )

    name = Column(
        String(100),
        nullable=False,
    )

    unit_type = Column(
        String(30),
        nullable=False,
    )

    decimal_places = Column(
        SmallInteger,
        nullable=False,
        default=3,
        server_default="3",
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    products = relationship(
        "Product",
        back_populates="base_unit",
    )

    conversions_from = relationship(
        "ProductUnitConversion",
        foreign_keys="ProductUnitConversion.from_unit_id",
        back_populates="from_unit",
    )

    conversions_to = relationship(
        "ProductUnitConversion",
        foreign_keys="ProductUnitConversion.to_unit_id",
        back_populates="to_unit",
    )


class Warehouse(Base):
    __tablename__ = "warehouses"

    __table_args__ = (
        UniqueConstraint("warehouse_code", name="uq_warehouses_warehouse_code"),
        PrimaryKeyConstraint("id", name="pk_warehouses"),
        Index(
            "ix_warehouses_warehouse_type",
            "warehouse_type",
        ),
        Index(
            "ix_warehouses_is_active",
            "is_active",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    warehouse_code = Column(
        String(50),

        nullable=False,
    )

    warehouse_name = Column(
        String(255),
        nullable=False,
    )

    warehouse_type = Column(
        String(50),
        nullable=True,
    )

    address = Column(
        String(500),
        nullable=True,
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    locations = relationship(
        "WarehouseLocation",
        back_populates="warehouse",
    )


class WarehouseLocation(Base):
    __tablename__ = "warehouse_locations"

    __table_args__ = (
        PrimaryKeyConstraint("id", name="pk_warehouse_locations"),
        UniqueConstraint(
            "warehouse_id",
            "location_code",
            name="uq_warehouse_location_code",
        ),
        Index(
            "ix_warehouse_locations_warehouse_id",
            "warehouse_id",
        ),
        Index(
            "ix_warehouse_locations_location_type",
            "location_type",
        ),
        Index(
            "ix_warehouse_locations_is_active",
            "is_active",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    warehouse_id = Column(
        Integer,
        ForeignKey("warehouses.id", name="fk_warehouse_locations_warehouse_id"),
        nullable=False,
    )

    location_code = Column(
        String(50),
        nullable=False,
    )

    location_name = Column(
        String(255),
        nullable=True,
    )

    location_type = Column(
        String(50),
        nullable=True,
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    warehouse = relationship(
        "Warehouse",
        back_populates="locations",
    )

class StockTransaction(Base):
    __tablename__ = "stock_transactions"

    __table_args__ = (
        Index("ix_stock_transactions_product_type", "product_id", "transaction_type"),
        Index("ix_stock_transactions_created_at", "created_at"),
    )

    id = Column(Integer, primary_key=True)

    product_id = Column(
        Integer,
        ForeignKey("products.id")
    )

    transaction_type = Column(String(20))

    quantity = Column(
        Numeric(18, 3),
        nullable=False,
    )

    # V1-H3: TEXT (was VARCHAR(255)). A sales return writes
    # "Return from {so_number}. Reason: {reason}" -- up to 100 + 255 characters of
    # input plus the prefix -- which overflowed 255 and failed the whole return.
    remark = Column(Text)

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    product = relationship(
        "Product",
        back_populates="transactions"
    )


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)

    username = Column(String(100), unique=True)

    password_hash = Column(String(255))

    role = Column(String(50))

    # Phase 9: allow a compromised or departed account to be disabled.
    # Authorization reloads the DB user on every request, so flipping this to
    # False makes existing JWTs unusable immediately (no blocklist needed).
    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    # Go-live G2 (g01a00000001): password management.
    # token_version is copied into every JWT ("tv"); bumping it on a password
    # change or reset, or a change of role or status, ends every session
    # issued before.
    token_version = Column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    # Set when an admin creates a user or resets a password: until the user
    # picks their own, only /auth/me and /auth/change-password are allowed.
    must_change_password = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    password_changed_at = Column(DateTime(timezone=True), nullable=True)
    # zk1a00000001: may open the employee register and pay runs. Only an admin can hold it, and only
    # someone who holds it can give it (app/services/user_admin_service.py).
    can_see_pay = Column(Boolean, nullable=False, default=False, server_default=text("false"))


class ProductBatch(Base):
    __tablename__ = "product_batches"

    __table_args__ = (
        CheckConstraint("unit_cost IS NULL OR unit_cost >= 0", name="ck_product_batches_unit_cost_nonnegative"),
        UniqueConstraint("product_id", "lot_no", name="uq_product_batches_product_lot"),
        Index("ix_product_batches_product_expiry", "product_id", "expiry_date", "created_at", "id"),
        Index("ix_product_batches_lot_no", "lot_no"),
        CheckConstraint(
            "quantity >= 0",
            name="ck_product_batches_quantity_non_negative",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id"),
        nullable=False,
    )

    lot_no = Column(
        String(100),

    )

    mfg_date = Column(Date)

    expiry_date = Column(Date)

    quantity = Column(
        Numeric(18, 3),
        nullable=False,
    )

    # F4a: what one unit of this lot cost. A PO receipt sets it from the PO
    # line price (a lot is received exactly once). NULL for lots made by hand.
    unit_cost = Column(Numeric(18, 4), nullable=True)

    created_at = Column(
        DateTime,
        server_default=func.now(),
    )

    product = relationship(
        "Product",
        back_populates="batches",
    )


class Supplier(Base):
    __tablename__ = "suppliers"

    __table_args__ = (
        Index("ix_suppliers_supplier_name", "supplier_name"),
        # F4b (f05a00000001): optional tax data and credit term for supplier bills.
        CheckConstraint("tax_id ~ '^[0-9]{13}$'", name="ck_suppliers_tax_id_format"),
        CheckConstraint("branch_code ~ '^[0-9]{5}$'", name="ck_suppliers_branch_code_format"),
        CheckConstraint("credit_term_days >= 0 AND credit_term_days <= 365",
                        name="ck_suppliers_credit_term_days_range"),
        # UI pack 3b (h01a00000001): the address as separate parts.
        CheckConstraint("address_postal_code ~ '^[0-9]{5}$'", name="ck_suppliers_address_postal_code_format"),
    )

    id = Column(Integer, primary_key=True)

    supplier_name = Column(String(255))

    contact_name = Column(String(255))

    phone = Column(String(50))

    email = Column(String(255))

    address = Column(String(500))

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    tax_id = Column(String(13), nullable=True)
    branch_code = Column(String(5), nullable=True)
    credit_term_days = Column(Integer, nullable=True)

    # UI pack 3b (h01a00000001) + 3c (i01a00000001): ``address`` stays the
    # printed text, written from these parts on every save (app/core/thai_address.py).
    address_line = Column(Text, nullable=True)
    address_subdistrict = Column(String(100), nullable=True)
    address_district = Column(String(100), nullable=True)
    address_province = Column(String(100), nullable=True)
    address_postal_code = Column(String(5), nullable=True)
    address_house_no = Column(String(30), nullable=True)
    address_building = Column(String(150), nullable=True)
    address_floor = Column(String(20), nullable=True)
    address_room = Column(String(20), nullable=True)
    address_moo = Column(String(10), nullable=True)
    address_soi = Column(String(100), nullable=True)
    address_road = Column(String(100), nullable=True)

    @property
    def address_parts(self):
        return address_parts_of(self, "address")


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    __table_args__ = (
        Index("ix_purchase_orders_status_created_at", "status", "created_at"),
        Index("ix_purchase_orders_supplier_id", "supplier_id"),
    )

    id = Column(Integer, primary_key=True)

    po_number = Column(String(100), unique=True)

    supplier_id = Column(
        Integer,
        ForeignKey("suppliers.id")
    )

    status = Column(String(50))

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    # UI pack 3c (i01a00000001): who the order came from and went to, frozen
    # when it is confirmed, so a reprinted PDF matches the one sent. NULL on
    # drafts and on orders confirmed before 3c (the PDF then reads live data).
    seller_snapshot = Column(JSONB, nullable=True)
    supplier_snapshot = Column(JSONB, nullable=True)


class PurchaseOrderItem(LineUnitMixin, Base):
    __tablename__ = "purchase_order_items"

    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_purchase_order_items_unit_factor_positive"),
        UniqueConstraint("po_id", "product_id", name="uq_purchase_order_items_po_product"),
        CheckConstraint(
            "quantity > 0",
            name="ck_purchase_order_items_quantity_positive",
        ),
        CheckConstraint(
            "received_quantity >= 0",
            name=(
                "ck_purchase_order_items_"
                "received_quantity_non_negative"
            ),
        ),
        CheckConstraint(
            "received_quantity <= quantity",
            name=(
                "ck_purchase_order_items_"
                "received_quantity_lte_quantity"
            ),
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    po_id = Column(
        Integer,
        ForeignKey("purchase_orders.id"),
        nullable=False,
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id"),
        nullable=False,
    )

    quantity = Column(
        Numeric(18, 3),
        nullable=False,
    )

    received_quantity = Column(
        Numeric(18, 3),
        nullable=False,
        server_default="0",
    )

    unit_price = Column(
        Numeric(10, 2),
        nullable=False,
    )

class AuditLog(Base):
    __tablename__ = "audit_logs"

    __table_args__ = (
        Index("ix_audit_logs_created_at", "created_at"),
    )

    id = Column(Integer, primary_key=True)

    username = Column(String(100))

    action = Column(String(100))

    table_name = Column(String(100))

    record_id = Column(Integer)

    description = Column(String(500))

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    # P11 B1 (ee1a00000001): database-stamped instant for every new row;
    # NULL on pre-revision history, whose naive created_at zone is unproven.
    recorded_at_utc = Column(DateTime(timezone=True), server_default=func.now())


WALK_IN_NAME = "ลูกค้าทั่วไป"


class Customer(Base):
    __tablename__ = "customers"

    __table_args__ = (
        Index("ix_customers_customer_name", "customer_name"),
        # F0a finance foundation (ef1a00000001): optional tax data for billing
        # documents. Format only; the 13-digit checksum is checked in the API.
        CheckConstraint("tax_id ~ '^[0-9]{13}$'", name="ck_customers_tax_id_format"),
        CheckConstraint("branch_code ~ '^[0-9]{5}$'", name="ck_customers_branch_code_format"),
        CheckConstraint("credit_term_days >= 0", name="ck_customers_credit_term_days_nonnegative"),
        # UI pack 3b (h01a00000001): both addresses as separate parts.
        CheckConstraint("address_postal_code ~ '^[0-9]{5}$'", name="ck_customers_address_postal_code_format"),
        CheckConstraint("billing_address_postal_code ~ '^[0-9]{5}$'", name="ck_customers_billing_address_postal_code_format"),
        # C1 (k01a00000001): individual (retail) customers.
        CheckConstraint("customer_type = 'JURISTIC' OR customer_type = 'INDIVIDUAL'", name="ck_customers_customer_type"),
        CheckConstraint("customer_type = 'JURISTIC' OR branch_code IS NULL", name="ck_customers_individual_no_branch"),
        # I2 (l01a00000001): the LINE user who linked this customer.
        CheckConstraint("line_user_id ~ '^U[0-9a-f]{32}$'", name="ck_customers_line_user_id_format"),
        Index("ix_customers_line_user_id", "line_user_id"),
        Index("uq_customers_walk_in", "is_walk_in", unique=True, postgresql_where=text("is_walk_in")),
        # zi1a00000001: whoever is linked sees the customer's bills, and these are everybody's.
        CheckConstraint("NOT is_walk_in OR (line_user_id IS NULL AND messenger_user_id IS NULL)",
                        name="ck_customers_walk_in_not_linked"),
        # zj1a00000001: the Facebook account that is linked, as our Page knows it.
        CheckConstraint("messenger_user_id ~ '^[0-9]{1,32}$'", name="ck_customers_messenger_user_id_format"),
        Index("ix_customers_messenger_user_id", "messenger_user_id"),
    )

    id = Column(Integer, primary_key=True)
    customer_name = Column(String(255))
    phone = Column(String(50))
    email = Column(String(255))
    address = Column(String(500))
    created_at = Column(DateTime, server_default=func.now())
    tax_id = Column(String(13), nullable=True)
    branch_code = Column(String(5), nullable=True)
    billing_address = Column(Text, nullable=True)
    credit_term_days = Column(Integer, nullable=True)
    # C1 (k01a00000001): a company or a person; contact handles typed by staff
    # (not the LINE Messaging API user id, which arrives with I2).
    customer_type = Column(String(16), nullable=False, default="JURISTIC", server_default=text("'JURISTIC'"))
    line_id = Column(String(100), nullable=True)
    facebook = Column(String(150), nullable=True)
    # I2 (l01a00000001): set only by the LINE webhook when the person sends this
    # customer's link code to the OA. Never typed by staff, never shown in the API.
    line_user_id = Column(String(33), nullable=True)
    line_linked_at = Column(DateTime(timezone=True), nullable=True)
    line_unfollowed_at = Column(DateTime(timezone=True), nullable=True)
    # zj1a00000001: never typed by staff, never shown in the API. ``facebook`` is what staff typed.
    messenger_user_id = Column(String(32), nullable=True)
    messenger_linked_at = Column(DateTime(timezone=True), nullable=True)
    # zc1a00000001: the one customer who stands for everybody who buys at the counter without giving a name.
    is_walk_in = Column(Boolean, nullable=False, default=False, server_default=text("false"))

    @property
    def stands_for_everybody(self) -> bool:
        """The walk-in customer, also before the first counter sale takes the one the shop named so."""
        return bool(self.is_walk_in) or self.customer_name == WALK_IN_NAME

    @property
    def line_status(self) -> str:
        if not self.line_user_id:
            return "NONE"
        return "BLOCKED" if self.line_unfollowed_at else "LINKED"

    @property
    def messenger_status(self) -> str:
        return "LINKED" if self.messenger_user_id else "NONE"

    # UI pack 3b (h01a00000001) + 3c (i01a00000001): ``address`` and
    # ``billing_address`` stay the printed text, written from these parts on every save.
    address_line = Column(Text, nullable=True)
    address_subdistrict = Column(String(100), nullable=True)
    address_district = Column(String(100), nullable=True)
    address_province = Column(String(100), nullable=True)
    address_postal_code = Column(String(5), nullable=True)
    address_house_no = Column(String(30), nullable=True)
    address_building = Column(String(150), nullable=True)
    address_floor = Column(String(20), nullable=True)
    address_room = Column(String(20), nullable=True)
    address_moo = Column(String(10), nullable=True)
    address_soi = Column(String(100), nullable=True)
    address_road = Column(String(100), nullable=True)
    billing_address_line = Column(Text, nullable=True)
    billing_address_subdistrict = Column(String(100), nullable=True)
    billing_address_district = Column(String(100), nullable=True)
    billing_address_province = Column(String(100), nullable=True)
    billing_address_postal_code = Column(String(5), nullable=True)
    billing_address_house_no = Column(String(30), nullable=True)
    billing_address_building = Column(String(150), nullable=True)
    billing_address_floor = Column(String(20), nullable=True)
    billing_address_room = Column(String(20), nullable=True)
    billing_address_moo = Column(String(10), nullable=True)
    billing_address_soi = Column(String(100), nullable=True)
    billing_address_road = Column(String(100), nullable=True)

    @property
    def address_parts(self):
        return address_parts_of(self, "address")

    @property
    def billing_address_parts(self):
        return address_parts_of(self, "billing_address")

class SalesOrder(Base):
    __tablename__ = "sales_orders"

    __table_args__ = (
        Index("ix_sales_orders_status_created_at", "status", "created_at"),
        # R5-SAFE.1B fulfilment claim (ed1a00000001): all-or-nothing holder metadata.
        # u01a00000001: a holder needs no token hash (one worker per order, by signed-in user).
        CheckConstraint("fulfillment_claim_epoch >= 0", name="ck_sales_orders_fulfillment_claim_epoch"),
        CheckConstraint("fulfillment_claim_phase IS NULL OR fulfillment_claim_phase = 'PICK' "
                        "OR fulfillment_claim_phase = 'PACK'",
                        name="ck_sales_orders_fulfillment_claim_phase"),
        CheckConstraint(
            "(fulfillment_claim_token_hash IS NULL AND fulfillment_claim_user_id IS NULL "
            "AND fulfillment_claim_phase IS NULL AND fulfillment_claim_acquired_at IS NULL) OR "
            "(fulfillment_claim_user_id IS NOT NULL "
            "AND fulfillment_claim_phase IS NOT NULL AND fulfillment_claim_acquired_at IS NOT NULL)",
            name="ck_sales_orders_fulfillment_claim_complete"),
        # C1 (k01a00000001): sales channel + ship-to snapshot.
        CheckConstraint("sales_channel = 'DIRECT' OR sales_channel = 'STORE' OR sales_channel = 'PHONE' "
                        "OR sales_channel = 'LINE' OR sales_channel = 'FACEBOOK' OR sales_channel = 'OTHER'",
                        name="ck_sales_orders_sales_channel"),
        CheckConstraint("ship_to IS NULL OR jsonb_typeof(ship_to) = 'object'", name="ck_sales_orders_ship_to_object"),
        Index("ix_sales_orders_sales_channel", "sales_channel"),
        # z01a00000001: "paid" is one mark, whole or not there.
        CheckConstraint("num_nonnulls(paid_amount, paid_on, paid_method, paid_marked_at, paid_marked_by_user_id) "
                        "% 5 = 0", name="ck_sales_orders_paid_complete"),
        CheckConstraint("paid_amount > 0", name="ck_sales_orders_paid_amount_positive"),
        CheckConstraint("paid_method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_sales_orders_paid_method"),
        CheckConstraint("delivery_fee > 0", name="ck_sales_orders_delivery_fee_positive"),
    )

    id = Column(Integer, primary_key=True)
    so_number = Column(String(100), unique=True)

    customer_id = Column(
        Integer,
        ForeignKey("customers.id")
    )

    status = Column(String(50))
    total_amount = Column(Numeric(10, 2))
    created_at = Column(DateTime, server_default=func.now())
    # C1 (k01a00000001): where the order came from, and who/where it ships to
    # (copied from the customer at create; NULL on older orders = customer's current data).
    sales_channel = Column(String(16), nullable=False, default="DIRECT", server_default=text("'DIRECT'"))
    ship_to = Column(JSONB(none_as_null=True), nullable=True)  # None = SQL NULL, never JSON null
    # y01a00000001: what the customer and the courier gave us. The notes are for our own staff.
    customer_reference = Column(String(100))
    promised_date = Column(Date)
    notes = Column(Text)
    carrier = Column(String(100))
    tracking_number = Column(String(100))
    # z01a00000001: the customer has paid, as far as we know. A mark of our own, never an
    # accounting entry: the receipt on the invoice is (order_payment_service).
    paid_amount = Column(Numeric(14, 2))
    paid_on = Column(Date)
    paid_method = Column(String(16))
    paid_marked_at = Column(DateTime(timezone=True))
    paid_marked_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_sales_orders_paid_marked_by"))
    # zc1a00000001: whether the line prices include VAT. NULL: as the company profile says.
    # A counter sale is TRUE; its total_amount is still in the company's way, so orders can be added up.
    prices_include_vat = Column(Boolean)
    # zg1a00000001: what the customer pays for delivery, in the way of the line prices (with or
    # without VAT). Not in total_amount, which is the goods; the invoice gets it as a line.
    delivery_fee = Column(Numeric(14, 2))

    picked_at = Column(DateTime(timezone=True))
    picked_by_user_id = Column(Integer, ForeignKey("users.id"))
    packed_at = Column(DateTime(timezone=True))
    packed_by_user_id = Column(Integer, ForeignKey("users.id"))
    shipped_at = Column(DateTime(timezone=True))
    shipped_by_user_id = Column(Integer, ForeignKey("users.id"))
    shipment_number = Column(String(100), unique=True)

    # One worker per order while it is picked or packed (fulfillment_holder_service).
    # The epoch only ever increases. The token hash is left from an earlier design
    # and stays empty.
    fulfillment_claim_epoch = Column(Integer, nullable=False, default=0, server_default=text("0"))
    fulfillment_claim_token_hash = Column(String(64))
    fulfillment_claim_user_id = Column(Integer, ForeignKey("users.id", name="fk_sales_orders_fulfillment_claim_user"))
    fulfillment_claim_phase = Column(String(8))
    fulfillment_claim_acquired_at = Column(DateTime(timezone=True))


class SalesOrderItem(LineUnitMixin, Base):
    __tablename__ = "sales_order_items"

    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_sales_order_items_unit_factor_positive"),
        # one product may be on two lines when their units differ: 2 cartons and 3 bottles
        UniqueConstraint("sales_order_id", "product_id", "unit_factor", name="uq_sales_order_items_order_product_unit"),
        CheckConstraint(
            "quantity > 0",
            name="ck_sales_order_items_quantity_positive",
        ),
        CheckConstraint("discount_amount >= 0", name="ck_sales_order_items_discount_nonnegative"),
    )

    id = Column(Integer, primary_key=True)

    sales_order_id = Column(
        Integer,
        ForeignKey("sales_orders.id")
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id")
    )

    quantity = Column(
    Numeric(18, 3),
    nullable=False,
    )
    unit_price = Column(Numeric(10, 2))
    # ze1a00000001: taken off this line at the counter; its share of a discount on the whole bill is in it
    discount_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    total_price = Column(Numeric(10, 2))  # what is left to pay for the line

class SalesOrderBatchAllocation(Base):
    __tablename__ = "sales_order_batch_allocations"

    __table_args__ = (
        CheckConstraint(
            "(cost_source IS NULL AND unit_cost IS NULL) OR (cost_source ~ '^UNKNOWN$' AND unit_cost IS NULL) "
            "OR (cost_source ~ '^(PO|AVERAGE|STANDARD)$' AND unit_cost IS NOT NULL AND unit_cost >= 0)",
            name="ck_sales_allocations_cost_snapshot",
        ),
        CheckConstraint(
            "(picked_quantity IS NULL AND packed_quantity IS NULL) OR (picked_quantity IS NOT NULL AND packed_quantity IS NOT NULL AND packed_quantity >= 0 AND picked_quantity >= packed_quantity AND quantity >= picked_quantity)",
            name="ck_sales_allocations_fulfillment_quantities",
        ),
        Index("ix_sales_allocations_order_item", "sales_order_id", "sales_order_item_id", "id"),
        CheckConstraint(
            "quantity > 0",
            name=(
                "ck_sales_order_batch_allocations_"
                "quantity_positive"
            ),
        ),
    )

    id = Column(Integer, primary_key=True)

    stock_balance_id = Column(Integer, ForeignKey("stock_balances.id"))
    picked_quantity = Column(Numeric(18, 3))
    packed_quantity = Column(Numeric(18, 3))

    sales_order_id = Column(
        Integer,
        ForeignKey("sales_orders.id")
    )

    sales_order_item_id = Column(
        Integer,
        ForeignKey("sales_order_items.id")
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id")
    )

    batch_id = Column(
        Integer,
        ForeignKey("product_batches.id")
    )

    quantity = Column(
    Numeric(18, 3),
    nullable=False,
    )

    # F4a: unit cost frozen when the order ships (cost of goods sold).
    # cost_source: PO (lot cost), AVERAGE (product average), STANDARD
    # (product standard cost) or UNKNOWN (no cost known; unit_cost NULL).
    # Both NULL means not shipped yet.
    unit_cost = Column(Numeric(18, 4), nullable=True)
    cost_source = Column(String(16), nullable=True)

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

class ProductUnitConversion(Base):
    __tablename__ = "product_unit_conversions"

    __table_args__ = (
        PrimaryKeyConstraint("id", name="pk_product_unit_conversions"),
        UniqueConstraint(
            "product_id",
            "from_unit_id",
            "to_unit_id",
            name="uq_product_unit_conversion",
        ),
        CheckConstraint(
            "conversion_factor > 0",
            name="ck_conversion_factor_positive",
        ),
        CheckConstraint("sale_price > 0", name="ck_conversion_sale_price_positive"),
        UniqueConstraint("barcode", name="uq_product_unit_conversions_barcode"),
        CheckConstraint(
            "from_unit_id <> to_unit_id",
            name="ck_conversion_units_different",
        ),
        Index(
            "ix_product_unit_conversions_product_id",
            "product_id",
        ),
        Index(
            "ix_product_unit_conversions_from_unit_id",
            "from_unit_id",
        ),
        Index(
            "ix_product_unit_conversions_to_unit_id",
            "to_unit_id",
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id", name="fk_product_unit_conversions_product_id"),
        nullable=False,
    )

    from_unit_id = Column(
        Integer,
        ForeignKey("units.id", name="fk_product_unit_conversions_from_unit_id"),
        nullable=False,
    )

    to_unit_id = Column(
        Integer,
        ForeignKey("units.id", name="fk_product_unit_conversions_to_unit_id"),
        nullable=False,
    )

    # 1 from_unit = conversion_factor to_unit; to_unit is always the product's base unit
    conversion_factor = Column(
        Numeric(18, 6),
        nullable=False,
    )

    # price of one from_unit; NULL: the product's price x conversion_factor
    sale_price = Column(Numeric(10, 2), nullable=True)

    # the bar code on the carton; no product or other unit may have the same one
    barcode = Column(String(100), nullable=True)

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    product = relationship(
        "Product",
        back_populates="unit_conversions",
    )

    from_unit = relationship(
        "Unit",
        foreign_keys=[from_unit_id],
        back_populates="conversions_from",
    )

    to_unit = relationship(
        "Unit",
        foreign_keys=[to_unit_id],
        back_populates="conversions_to",
    )

class StockBalance(Base):
    __tablename__ = "stock_balances"

    id = Column(
        Integer,
        primary_key=True,
    )

    product_id = Column(
        Integer,
        ForeignKey(
            "products.id",
            name="fk_stock_balances_product_id",
        ),
        nullable=False,
    )

    warehouse_id = Column(
        Integer,
        ForeignKey(
            "warehouses.id",
            name="fk_stock_balances_warehouse_id",
        ),
        nullable=False,
    )

    location_id = Column(
        Integer,
        ForeignKey(
            "warehouse_locations.id",
            name="fk_stock_balances_location_id",
        ),
        nullable=False,
    )  

    batch_id = Column(
        Integer,
        ForeignKey(
            "product_batches.id",
            name="fk_stock_balances_batch_id",
        ),
        nullable=True,
    )

    on_hand_qty = Column(
        Numeric(18, 3),
        nullable=False,
        default=0,
        server_default="0",
    )

    reserved_qty = Column(
        Numeric(18, 3),
        nullable=False,
        default=0,
        server_default="0",
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    product = relationship(
        "Product",
    )

    warehouse = relationship(
        "Warehouse",
    )

    location = relationship(
        "WarehouseLocation",
    )

    batch = relationship(
        "ProductBatch",
    )

    __table_args__ = (
        CheckConstraint(
            "on_hand_qty >= 0",
            name="ck_stock_balances_on_hand_non_negative",
        ),
        CheckConstraint(
            "reserved_qty >= 0",
            name="ck_stock_balances_reserved_non_negative",
        ),
        CheckConstraint(
            "reserved_qty <= on_hand_qty",
            name="ck_stock_balances_reserved_lte_on_hand",
        ),

        # สินค้าที่ไม่ได้ track batch:
        # 1 Product + Warehouse + Location
        # มี balance ได้เพียง record เดียว
        Index(
            "uq_stock_balances_no_batch",
            "product_id",
            "warehouse_id",
            "location_id",
            unique=True,
            postgresql_where=text(
                "batch_id IS NULL"
            ),
        ),

        # สินค้าที่ track batch:
        # แยก balance ต่อ Lot/Batch
        Index(
            "uq_stock_balances_with_batch",
            "product_id",
            "warehouse_id",
            "location_id",
            "batch_id",
            unique=True,
            postgresql_where=text(
                "batch_id IS NOT NULL"
            ),
        ),

        Index(
            "ix_stock_balances_product_id",
            "product_id",
        ),
        Index(
            "ix_stock_balances_warehouse_id",
            "warehouse_id",
        ),
        Index(
            "ix_stock_balances_location_id",
            "location_id",
        ),
        Index(
            "ix_stock_balances_batch_id",
            "batch_id",
        ),
    )

    @property
    def available_qty(self):
        return (
            self.on_hand_qty
            - self.reserved_qty
        )

class InventoryTransfer(Base):
    dispatched_at = Column(DateTime(timezone=True))
    dispatched_by_user_id = Column(Integer, ForeignKey("users.id"))
    legacy_completed = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    __tablename__ = "inventory_transfers"

    id = Column(
        Integer,
        primary_key=True,
    )

    transfer_number = Column(
        String(50),
        nullable=False,

    )

    status = Column(
        String(30),
        nullable=False,
        default="DRAFT",
        server_default="DRAFT",
    )

    source_warehouse_id = Column(
        Integer,
        ForeignKey("warehouses.id", name="fk_inventory_transfers_source_warehouse"),
        nullable=False,
    )

    destination_warehouse_id = Column(
        Integer,
        ForeignKey("warehouses.id", name="fk_inventory_transfers_destination_warehouse"),
        nullable=False,
    )

    requested_by_user_id = Column(
        Integer,
        ForeignKey("users.id", name="fk_inventory_transfers_requested_by_user"),
        nullable=True,
    )

    completed_by_user_id = Column(
        Integer,
        ForeignKey("users.id", name="fk_inventory_transfers_completed_by_user"),
        nullable=True,
    )

    remark = Column(
        String(500),
        nullable=True,
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    completed_at = Column(
        DateTime,
        nullable=True,
    )

    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    items = relationship(
        "InventoryTransferItem",
        back_populates="transfer",
        cascade="all, delete-orphan",
    )

    dispatched_by = relationship("User", foreign_keys=[dispatched_by_user_id])

    @property
    def dispatched_by_username(self) -> str | None:
        return self.dispatched_by.username if self.dispatched_by else None

    source_warehouse = relationship(
        "Warehouse",
        foreign_keys=[source_warehouse_id],
    )

    destination_warehouse = relationship(
        "Warehouse",
        foreign_keys=[destination_warehouse_id],
    )

    requested_by = relationship(
        "User",
        foreign_keys=[requested_by_user_id],
    )

    completed_by = relationship(
        "User",
        foreign_keys=[completed_by_user_id],
    )

    __table_args__ = (
        UniqueConstraint("transfer_number", name="uq_inventory_transfers_transfer_number"),
        CheckConstraint(
            "source_warehouse_id <> destination_warehouse_id",
            name=(
                "ck_inventory_transfers_"
                "different_warehouses"
            ),
        ),
        Index(
            "ix_inventory_transfers_status",
            "status",
        ),
        Index(
            "ix_inventory_transfers_source_warehouse",
            "source_warehouse_id",
        ),
        Index(
            "ix_inventory_transfers_destination_warehouse",
            "destination_warehouse_id",
        ),
        Index(
            "ix_inventory_transfers_created_at",
            "created_at",
        ),
    )


class InventoryTransferItem(Base):
    dispatched_quantity = Column(Numeric(18, 3))
    received_quantity = Column(Numeric(18, 3))
    source_stock_balance_id = Column(Integer, ForeignKey("stock_balances.id"))
    transit_stock_balance_id = Column(Integer, ForeignKey("stock_balances.id"))

    @property
    def outstanding_quantity(self):
        if self.dispatched_quantity is None or self.received_quantity is None:
            return None
        return self.dispatched_quantity - self.received_quantity

    __tablename__ = "inventory_transfer_items"

    id = Column(
        Integer,
        primary_key=True,
    )

    transfer_id = Column(
        Integer,
        ForeignKey("inventory_transfers.id", name="fk_inventory_transfer_items_transfer"),
        nullable=False,
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id", name="fk_inventory_transfer_items_product"),
        nullable=False,
    )

    batch_id = Column(
        Integer,
        ForeignKey("product_batches.id", name="fk_inventory_transfer_items_batch"),
        nullable=True,
    )

    from_location_id = Column(
        Integer,
        ForeignKey("warehouse_locations.id", name="fk_inventory_transfer_items_from_location"),
        nullable=False,
    )

    to_location_id = Column(
        Integer,
        ForeignKey("warehouse_locations.id", name="fk_inventory_transfer_items_to_location"),
        nullable=False,
    )

    quantity = Column(
        Numeric(18, 3),
        nullable=False,
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    transfer = relationship(
        "InventoryTransfer",
        back_populates="items",
    )

    product = relationship(
        "Product",
    )

    batch = relationship(
        "ProductBatch",
    )

    from_location = relationship(
        "WarehouseLocation",
        foreign_keys=[from_location_id],
    )

    to_location = relationship(
        "WarehouseLocation",
        foreign_keys=[to_location_id],
    )

    __table_args__ = (
        CheckConstraint("(dispatched_quantity IS NULL AND received_quantity IS NULL) OR (dispatched_quantity IS NOT NULL AND received_quantity IS NOT NULL AND received_quantity >= 0 AND received_quantity <= dispatched_quantity AND dispatched_quantity <= quantity AND (dispatched_quantity = 0 OR dispatched_quantity = quantity))", name="ck_transfer_item_progress"),
        CheckConstraint("from_location_id <> to_location_id", name="ck_inventory_transfer_items_different_locations"),
        CheckConstraint(
            "quantity > 0",
            name=(
                "ck_inventory_transfer_items_"
                "quantity_positive"
            ),
        ),
        Index(
            "uq_inventory_transfer_items_no_batch",
            "transfer_id",
            "product_id",
            "from_location_id",
            "to_location_id",
            unique=True,
            postgresql_where=text(
                "batch_id IS NULL"
            ),
        ),
        Index(
            "uq_inventory_transfer_items_with_batch",
            "transfer_id",
            "product_id",
            "batch_id",
            "from_location_id",
            "to_location_id",
            unique=True,
            postgresql_where=text(
                "batch_id IS NOT NULL"
            ),
        ),
        Index(
            "ix_inventory_transfer_items_transfer_id",
            "transfer_id",
        ),
        Index(
            "ix_inventory_transfer_items_product_id",
            "product_id",
        ),
        Index(
            "ix_inventory_transfer_items_batch_id",
            "batch_id",
        ),
    )

class InventoryMovement(Base):
    transfer_item_id = Column(Integer, ForeignKey("inventory_transfer_items.id"))
    transfer_receipt_id = Column(Integer, ForeignKey("inventory_transfer_receipts.id"))
    __tablename__ = "inventory_movements"

    purchase_receipt_id = Column(Integer, ForeignKey("purchase_order_receipts.id"))
    purchase_order_item_id = Column(Integer, ForeignKey("purchase_order_items.id"))
    stock_transaction_id = Column(Integer, ForeignKey("stock_transactions.id"))

    id = Column(
        Integer,
        primary_key=True,
    )

    product_id = Column(
        Integer,
        ForeignKey("products.id"),
        nullable=False,
    )

    batch_id = Column(
        Integer,
        ForeignKey("product_batches.id"),
        nullable=True,
    )

    warehouse_id = Column(
        Integer,
        ForeignKey("warehouses.id"),
        nullable=False,
    )

    location_id = Column(
        Integer,
        ForeignKey("warehouse_locations.id"),
        nullable=False,
    )

    movement_type = Column(
        String(50),
        nullable=False,
    )

    quantity = Column(
        Numeric(18, 3),
        nullable=False,
    )

    balance_before = Column(
        Numeric(18, 3),
        nullable=False,
    )

    balance_after = Column(
        Numeric(18, 3),
        nullable=False,
    )

    reference_type = Column(
        String(50),
        nullable=True,
    )

    reference_id = Column(
        Integer,
        nullable=True,
    )

    reference_number = Column(
        String(100),
        nullable=True,
    )

    remark = Column(
        String(500),
        nullable=True,
    )

    created_by_user_id = Column(
        Integer,
        ForeignKey("users.id"),
        nullable=True,
    )

    created_at = Column(
        DateTime,
        nullable=False,
        server_default=func.now(),
    )

    # Phase 14C (ea1a00000004): explicit instant stamped by the DATABASE on
    # every new row (server default now()), so a row's time never depends on
    # the writer's session TimeZone. Never set by application code (no API
    # exposes a setter). NULL for all history recorded before the revision =
    # provenance unverified. Authoritative only for TRUSTED writers: a direct
    # SQL writer can bypass the default by supplying a value or NULL, so
    # production INSERT/UPDATE on this table must be limited to the API role.
    recorded_at_utc = Column(
        DateTime(timezone=True),
        nullable=True,
        server_default=func.now(),
    )

    product = relationship(
        "Product",
    )

    batch = relationship(
        "ProductBatch",
    )

    warehouse = relationship(
        "Warehouse",
    )

    location = relationship(
        "WarehouseLocation",
    )

    created_by = relationship(
        "User",
    )

    __table_args__ = (
        UniqueConstraint("purchase_receipt_id", "purchase_order_item_id", name="uq_receipt_movement_item"),
        CheckConstraint(
            "quantity <> 0",
            name=(
                "ck_inventory_movements_"
                "quantity_non_zero"
            ),
        ),

        CheckConstraint(
            "balance_before >= 0",
            name=(
                "ck_inventory_movements_"
                "balance_before_non_negative"
            ),
        ),

        CheckConstraint(
            "balance_after >= 0",
            name=(
                "ck_inventory_movements_"
                "balance_after_non_negative"
            ),
        ),

        # Phase 14C: replaces the single-column product_id index (its left
        # prefix) and serves the ledger's newest-first per-product query.
        Index(
            "ix_inventory_movements_product_created_id",
            "product_id",
            "created_at",
            "id",
        ),

        Index(
            "ix_inventory_movements_reference_number",
            "reference_number",
        ),

        Index(
            "ix_inventory_movements_batch_id",
            "batch_id",
        ),

        Index(
            "ix_inventory_movements_warehouse_id",
            "warehouse_id",
        ),

        Index(
            "ix_inventory_movements_location_id",
            "location_id",
        ),

        Index(
            "ix_inventory_movements_movement_type",
            "movement_type",
        ),

        Index(
            "ix_inventory_movements_reference",
            "reference_type",
            "reference_id",
        ),

        Index(
            "ix_inventory_movements_created_at",
            "created_at",
        ),
    )


class PurchaseOrderReceipt(Base):
    __tablename__ = "purchase_order_receipts"
    __table_args__ = (
        UniqueConstraint("po_id", "operation_key", name="uq_po_receipt_operation"),
    )

    id = Column(Integer, primary_key=True)
    po_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False)
    receipt_number = Column(String(100), unique=True, nullable=False)
    operation_key = Column(String(128), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    received_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    received_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    response_snapshot = Column(JSONB, nullable=False)


class InventoryTransferReceipt(Base):
    __tablename__ = "inventory_transfer_receipts"
    __table_args__ = (UniqueConstraint("transfer_id", "operation_key", name="uq_transfer_receipt_operation"),)
    id = Column(Integer, primary_key=True)
    transfer_id = Column(Integer, ForeignKey("inventory_transfers.id"), nullable=False)
    receipt_number = Column(String(100), unique=True, nullable=False)
    operation_key = Column(String(128), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    received_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    received_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    response_snapshot = Column(JSONB, nullable=False)


class SalesReturnReceipt(Base):
    """V1-H1: durable idempotency record for ``POST /sales-orders/{id}/return``.

    Same parent-scoped convention as PO and transfer receipts: the required
    ``Idempotency-Key`` is unique per sales order. Same key + same request
    fingerprint replays ``response_snapshot``; same key + different fingerprint
    is a 409. Written in the same transaction as the stock mutation, so a
    rolled-back return leaves no receipt behind.
    """

    __tablename__ = "sales_return_receipts"
    __table_args__ = (UniqueConstraint("sales_order_id", "operation_key", name="uq_sales_return_receipt_operation"),)
    id = Column(Integer, primary_key=True)
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id"), nullable=False)
    receipt_number = Column(String(100), unique=True, nullable=False)
    operation_key = Column(String(128), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    returned_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    returned_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    response_snapshot = Column(JSONB, nullable=False)


# Written as OR-of-equalities (not IN): PostgreSQL stores IN-lists as `= ANY (ARRAY[...])`, which the
# metadata-parity check cannot match. Same allowed values, same NULL semantics.
_UNRESOLVED_SQL = "status = 'REQUIRED' OR status = 'CORRECTION_IN_PROGRESS' OR status = 'ESCALATED'"
_TERMINAL_SQL = ("status = 'RESOLVED_MATCHED' OR status = 'RESOLVED_CORRECTED' "
                 "OR status = 'RESOLVED_ACCEPTED' OR status = 'SUPERSEDED' OR status = 'CANCELLED'")


class FulfillmentReconciliation(Base):
    """Not in use: nothing reads or writes these rows.

    The table came with ed1a00000001 for an earlier design of the pick and pack
    lock, and its migration put a LEGACY_CUTOVER row in it for every order that
    was being picked or packed at the time. It stays so that no history is lost
    and that migration can still be reversed.
    """

    __tablename__ = "fulfillment_reconciliations"
    __table_args__ = (
        CheckConstraint("phase = 'PICK' OR phase = 'PACK'", name="ck_fulfillment_reconciliations_phase"),
        CheckConstraint(
            "reason_code = 'LEGACY_CUTOVER' OR reason_code = 'TAKEOVER' OR reason_code = 'SELF_TAKEOVER' "
            "OR reason_code = 'RELEASE_UNVERIFIED' OR reason_code = 'DISCREPANCY_REPORTED'",
            name="ck_fulfillment_reconciliations_reason"),
        CheckConstraint(f"{_UNRESOLVED_SQL} OR {_TERMINAL_SQL}", name="ck_fulfillment_reconciliations_status"),
        CheckConstraint(f"({_TERMINAL_SQL}) = (resolved_at IS NOT NULL)",
                        name="ck_fulfillment_reconciliations_resolved_at"),
        CheckConstraint("opened_epoch >= 0", name="ck_fulfillment_reconciliations_opened_epoch"),
        Index("ix_fulfillment_reconciliations_order_opened", "sales_order_id", "opened_at"),
        Index("uq_fulfillment_reconciliations_one_unresolved", "sales_order_id", unique=True,
              postgresql_where=text(_UNRESOLVED_SQL)),
    )
    id = Column(Integer, primary_key=True)
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id"), nullable=False)
    phase = Column(String(8), nullable=False)
    opened_epoch = Column(Integer, nullable=False)
    reason_code = Column(String(32), nullable=False)
    status = Column(String(32), nullable=False)
    count_lines = Column(JSONB)
    targets = Column(JSONB)
    opened_by_user_id = Column(Integer, ForeignKey("users.id"))
    opened_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    counted_by_user_id = Column(Integer, ForeignKey("users.id"))
    counted_at = Column(DateTime(timezone=True))
    resolved_by_user_id = Column(Integer, ForeignKey("users.id"))
    supervisor_user_id = Column(Integer, ForeignKey("users.id"))
    resolved_at = Column(DateTime(timezone=True))
    notes = Column(Text)
    resolution_notes = Column(Text)


class FulfillmentAttemptReceipt(Base):
    """The recorded result of one keyed pick or pack scan or undo.

    Unique per (sales order, Idempotency-Key). APPLIED is written in the same
    transaction as the counter change and its audit row; REJECTED records a
    terminal business rejection with no counter change. A same-key retry with
    the same fingerprint replays the recorded outcome; a different fingerprint is
    a conflict. ``claim_epoch`` only records which holder the scan belonged to.
    The scan routes write APPLIED rows only: a rejected scan changed nothing.
    """

    __tablename__ = "fulfillment_attempt_receipts"
    __table_args__ = (
        UniqueConstraint("sales_order_id", "operation_key", name="uq_fulfillment_attempt_operation"),
        CheckConstraint("operation_type = 'SCAN_PICK' OR operation_type = 'SCAN_PACK' "
                        "OR operation_type = 'UNDO_PICK' OR operation_type = 'UNDO_PACK'",
                        name="ck_fulfillment_attempt_receipts_operation"),
        CheckConstraint(
            "(outcome = 'APPLIED' AND error_code IS NULL AND http_status IS NULL) OR "
            "(outcome = 'REJECTED' AND error_code IS NOT NULL AND http_status IS NOT NULL)",
            name="ck_fulfillment_attempt_receipts_outcome"),
        CheckConstraint("claim_epoch >= 0", name="ck_fulfillment_attempt_receipts_claim_epoch"),
        Index("ix_fulfillment_attempt_receipts_order_created", "sales_order_id", "created_at"),
    )
    id = Column(Integer, primary_key=True)
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id"), nullable=False)
    operation_key = Column(String(128), nullable=False)
    operation_type = Column(String(16), nullable=False)
    claim_epoch = Column(Integer, nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    outcome = Column(String(16), nullable=False)
    error_code = Column(String(255))
    http_status = Column(SmallInteger)
    allocation_id = Column(Integer, ForeignKey("sales_order_batch_allocations.id"))
    response_snapshot = Column(JSONB, nullable=False)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    reconciliation_id = Column(Integer, ForeignKey("fulfillment_reconciliations.id"))


class StockOperationReceipt(Base):
    """Durable idempotency record for parent-less stock intake operations.

    ``POST /stock/in`` and ``POST /batches`` have no parent entity (unlike PO /
    transfer receipts), so replay protection is keyed by the client-supplied
    ``Idempotency-Key`` alone. Same key + same payload fingerprint replays the
    stored response; same key + different fingerprint is a 409.
    """

    __tablename__ = "stock_operation_receipts"
    __table_args__ = (
        UniqueConstraint("operation_key", name="uq_stock_operation_receipt_key"),
    )
    id = Column(Integer, primary_key=True)
    operation_type = Column(String(32), nullable=False)  # STOCK_IN | BATCH_IN
    operation_key = Column(String(128), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    response_snapshot = Column(JSONB, nullable=False)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class StockAdjustmentRequest(Base):
    """Phase 14B: Warehouse requests a correction; only Admin approves/rejects.

    No inventory changes happen on create, reject, or cancel -- only a
    successful approve mutates ``StockBalance``, reusing the same
    mutation path ``POST /stock/adjust`` used before it was retired.
    ``status`` is a plain string, matching every other lifecycle table in
    this codebase; validity of transitions lives in the service layer.
    No uniqueness constraint on (product, warehouse, location, batch):
    multiple pending requests for the same scope are permitted and
    arbitrated safely at approval time by a stale-quantity check.
    """

    __tablename__ = "stock_adjustment_requests"
    __table_args__ = (
        UniqueConstraint("reference_number", name="uq_stock_adjustment_requests_reference_number"),
        UniqueConstraint("stock_transaction_id", name="uq_stock_adjustment_requests_stock_transaction_id"),
        Index("ix_stock_adjustment_requests_status_created_at", "status", "created_at"),
        Index("ix_stock_adjustment_requests_scope_status", "product_id", "warehouse_id", "location_id", "status"),
        Index("ix_stock_adjustment_requests_requested_by_user_id", "requested_by_user_id"),
    )

    id = Column(Integer, primary_key=True)
    # Assigned after insert, from the row's own id (mirrors po_number/so_number).
    reference_number = Column(String(20), nullable=True)

    product_id = Column(Integer, ForeignKey("products.id", name="fk_stock_adjustment_requests_product"), nullable=False)
    warehouse_id = Column(Integer, ForeignKey("warehouses.id", name="fk_stock_adjustment_requests_warehouse"), nullable=False)
    location_id = Column(Integer, ForeignKey("warehouse_locations.id", name="fk_stock_adjustment_requests_location"), nullable=False)
    batch_id = Column(Integer, ForeignKey("product_batches.id", name="fk_stock_adjustment_requests_batch"), nullable=True)

    observed_quantity = Column(Numeric(18, 3), nullable=False)
    requested_quantity = Column(Numeric(18, 3), nullable=False)

    reason_code = Column(String(40), nullable=False)
    notes = Column(String(500), nullable=True)

    status = Column(String(20), nullable=False, default="PENDING", server_default="PENDING")

    requested_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_stock_adjustment_requests_requested_by_user"), nullable=False)
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_stock_adjustment_requests_reviewed_by_user"), nullable=True)
    rejection_reason = Column(String(500), nullable=True)
    create_operation_key = Column(String(128), nullable=True)
    # Phase 14C (D7): set on every successful approval -- including a
    # zero-difference one that writes no InventoryMovement -- so the
    # Request -> StockTransaction -> AuditLog chain never depends on a movement.
    stock_transaction_id = Column(
        Integer,
        ForeignKey("stock_transactions.id", name="fk_stock_adjustment_requests_stock_transaction"),
        nullable=True,
    )

    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)


class CompanyProfile(Base):
    """F0a: the seller's own details printed on finance documents.

    Single row (id = 1). ``vat_registered`` stays false until the business
    registers for VAT; while false, documents carry no VAT line.
    """

    __tablename__ = "company_profile"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_company_profile_singleton"),
        CheckConstraint("tax_id ~ '^[0-9]{13}$'", name="ck_company_profile_tax_id_format"),
        CheckConstraint("branch_code ~ '^[0-9]{5}$'", name="ck_company_profile_branch_code_format"),
        CheckConstraint("vat_rate >= 0 AND vat_rate <= 100", name="ck_company_profile_vat_rate_range"),
        CheckConstraint("default_credit_days >= 0 AND default_credit_days <= 365",
                        name="ck_company_profile_default_credit_days_range"),
        # UI pack 3b (h01a00000001): both addresses as separate parts.
        CheckConstraint("address_th_postal_code ~ '^[0-9]{5}$'", name="ck_company_profile_address_th_postal_code_format"),
        CheckConstraint("address_en_postal_code ~ '^[0-9]{5}$'", name="ck_company_profile_address_en_postal_code_format"),
        # I3 (m01a00000001): 13-digit tax id or 10-digit mobile number.
        CheckConstraint("promptpay_id ~ '^(0[0-9]{9}|[0-9]{13})$'", name="ck_company_profile_promptpay_id_format"),
    )

    id = Column(Integer, primary_key=True, autoincrement=False)
    legal_name_th = Column(String(255), nullable=True)
    legal_name_en = Column(String(255), nullable=True)
    tax_id = Column(String(13), nullable=True)
    branch_code = Column(String(5), nullable=True)
    address_th = Column(Text, nullable=True)
    address_en = Column(Text, nullable=True)
    phone = Column(String(50), nullable=True)
    email = Column(String(255), nullable=True)
    vat_registered = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    vat_rate = Column(Numeric(5, 2), nullable=False, default=Decimal("7.00"), server_default=text("7.00"))
    prices_include_vat = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    # F2a: invoice due date = issue date + credit days (0 = cash).
    default_credit_days = Column(SmallInteger, nullable=False, default=30, server_default=text("30"))
    # I3 (m01a00000001): the id the company's bank account is registered with on
    # PromptPay; invoices and billing notes print a payment QR for it. None = no QR.
    promptpay_id = Column(String(13), nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by_user_id = Column(
        Integer,
        ForeignKey("users.id", name="fk_company_profile_updated_by_user"),
        nullable=True,
    )

    # UI pack 3b (h01a00000001) + 3c (i01a00000001): ``address_th`` /
    # ``address_en`` stay the printed text, written from these parts on every save.
    address_th_line = Column(Text, nullable=True)
    address_th_subdistrict = Column(String(100), nullable=True)
    address_th_district = Column(String(100), nullable=True)
    address_th_province = Column(String(100), nullable=True)
    address_th_postal_code = Column(String(5), nullable=True)
    address_th_house_no = Column(String(30), nullable=True)
    address_th_building = Column(String(150), nullable=True)
    address_th_floor = Column(String(20), nullable=True)
    address_th_room = Column(String(20), nullable=True)
    address_th_moo = Column(String(10), nullable=True)
    address_th_soi = Column(String(100), nullable=True)
    address_th_road = Column(String(100), nullable=True)
    address_en_line = Column(Text, nullable=True)
    address_en_subdistrict = Column(String(100), nullable=True)
    address_en_district = Column(String(100), nullable=True)
    address_en_province = Column(String(100), nullable=True)
    address_en_postal_code = Column(String(5), nullable=True)
    address_en_house_no = Column(String(30), nullable=True)
    address_en_building = Column(String(150), nullable=True)
    address_en_floor = Column(String(20), nullable=True)
    address_en_room = Column(String(20), nullable=True)
    address_en_moo = Column(String(10), nullable=True)
    address_en_soi = Column(String(100), nullable=True)
    address_en_road = Column(String(100), nullable=True)

    @property
    def address_th_parts(self):
        return address_parts_of(self, "address_th")

    @property
    def address_en_parts(self):
        return address_parts_of(self, "address_en")


class CompanyLogo(Base):
    """UI pack 3b: the company logo printed at the top of every document.

    Single row (id = 1), kept in the database so the nightly backup covers it
    (the uploads volume is not backed up). Always stored as a PNG the server
    re-encoded from the upload. PDFs read the current logo when they are
    rendered, so a reprint of an old document shows today's logo (Owner
    decision 2026-12-11).
    """

    __tablename__ = "company_logo"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_company_logo_singleton"),
        CheckConstraint("content_type = 'image/png'", name="ck_company_logo_content_type"),
        CheckConstraint("byte_size > 0 AND byte_size <= 2097152", name="ck_company_logo_byte_size_range"),
        CheckConstraint("width > 0 AND height > 0", name="ck_company_logo_dimensions_positive"),
    )

    id = Column(Integer, primary_key=True, autoincrement=False)
    content = Column(LargeBinary, nullable=False)
    content_type = Column(String(32), nullable=False)
    width = Column(Integer, nullable=False)
    height = Column(Integer, nullable=False)
    byte_size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by_user_id = Column(
        Integer,
        ForeignKey("users.id", name="fk_company_logo_updated_by_user"),
        nullable=True,
    )


class DocumentSequence(Base):
    """F0a: gapless running numbers per document type and calendar year.

    Allocated only through ``app.core.document_numbers.allocate_number`` with
    a row lock inside the issuing transaction, so a rolled-back document
    never consumes a number (a PostgreSQL SEQUENCE would).
    """

    __tablename__ = "document_sequences"
    __table_args__ = (
        CheckConstraint("doc_type ~ '^[A-Z]{2,8}$'", name="ck_document_sequences_doc_type_format"),
        CheckConstraint("year >= 2000 AND year <= 9999", name="ck_document_sequences_year_range"),
        CheckConstraint("next_value >= 1", name="ck_document_sequences_next_value_positive"),
    )

    doc_type = Column(String(16), primary_key=True)
    year = Column(SmallInteger, primary_key=True, autoincrement=False)
    next_value = Column(Integer, nullable=False, default=1, server_default=text("1"))


QUOTATION_STATUSES = ("DRAFT", "ISSUED", "ACCEPTED", "REJECTED", "VOID", "CONVERTED")
_QUOTATION_STATUS_SQL = "|".join(QUOTATION_STATUSES)


class Quotation(Base):
    """F1a: a sales quotation (QT-2026-0001).

    DRAFT is editable and has no number. Issuing allocates the number and
    freezes the lines, the totals and a snapshot of the seller and customer,
    so later edits to the customer or the company profile never change an
    issued document. ACCEPTED quotations convert to exactly one sales order.
    """

    __tablename__ = "quotations"
    __table_args__ = (
        CheckConstraint(f"status ~ '^({_QUOTATION_STATUS_SQL})$'", name="ck_quotations_status"),
        CheckConstraint("(status = 'DRAFT') = (quotation_number IS NULL)", name="ck_quotations_number_iff_issued"),
        CheckConstraint("(status = 'CONVERTED') = (sales_order_id IS NOT NULL)", name="ck_quotations_converted_has_order"),
        CheckConstraint("valid_until IS NULL OR issue_date IS NULL OR valid_until >= issue_date",
                        name="ck_quotations_valid_until_after_issue"),
        CheckConstraint("subtotal >= 0 AND vat_base >= 0 AND vat_amount >= 0 AND grand_total >= 0",
                        name="ck_quotations_totals_nonnegative"),
        Index("ix_quotations_status_created_at", "status", "created_at"),
        Index("ix_quotations_customer_id", "customer_id"),
    )

    id = Column(Integer, primary_key=True)
    quotation_number = Column(String(20), unique=True, nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT")
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_quotations_customer"), nullable=False)
    issue_date = Column(Date, nullable=True)
    valid_until = Column(Date, nullable=True)
    notes = Column(Text, nullable=True)
    customer_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    subtotal = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_base = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    grand_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id", name="fk_quotations_sales_order"),
                            unique=True, nullable=True)
    revision_of_id = Column(Integer, ForeignKey("quotations.id", name="fk_quotations_revision_of"), nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_quotations_created_by"), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    issued_at = Column(DateTime(timezone=True), nullable=True)
    issued_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_quotations_issued_by"), nullable=True)
    decided_at = Column(DateTime(timezone=True), nullable=True)
    decided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_quotations_decided_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_quotations_voided_by"), nullable=True)
    converted_at = Column(DateTime(timezone=True), nullable=True)
    converted_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_quotations_converted_by"), nullable=True)

    items = relationship("QuotationItem", order_by="QuotationItem.line_no",
                         cascade="all, delete-orphan", passive_deletes=True)


class QuotationItem(LineUnitMixin, Base):
    """F1a: one product line of a quotation (no discounts in F1, Owner 26 Nov)."""

    __tablename__ = "quotation_items"
    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_quotation_items_unit_factor_positive"),
        UniqueConstraint("quotation_id", "product_id", "unit_factor", name="uq_quotation_items_quotation_product_unit"),
        UniqueConstraint("quotation_id", "line_no", name="uq_quotation_items_quotation_line"),
        CheckConstraint("line_no >= 1", name="ck_quotation_items_line_no_positive"),
        CheckConstraint("quantity > 0", name="ck_quotation_items_quantity_positive"),
        CheckConstraint("unit_price > 0", name="ck_quotation_items_unit_price_positive"),
        CheckConstraint("line_total >= 0", name="ck_quotation_items_line_total_nonnegative"),
    )

    id = Column(Integer, primary_key=True)
    quotation_id = Column(Integer, ForeignKey("quotations.id", name="fk_quotation_items_quotation", ondelete="CASCADE"),
                          nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    product_id = Column(Integer, ForeignKey("products.id", name="fk_quotation_items_product"), nullable=False)
    description = Column(String(300), nullable=False)
    quantity = Column(Numeric(18, 3), nullable=False)
    unit_price = Column(Numeric(14, 2), nullable=False)
    line_total = Column(Numeric(14, 2), nullable=False)


FINANCE_DOC_STATUSES = ("DRAFT", "ISSUED", "VOID")
_FINANCE_DOC_STATUS_SQL = "|".join(FINANCE_DOC_STATUSES)


# t01a00000001: what an invoice line is for. Only a PRODUCT line has a product.
INVOICE_ITEM_TYPES = ("PRODUCT", "SHIPPING", "SERVICE")


class Invoice(Base):
    """F2a: an invoice (INV-2026-0001) billed from one shipped sales order.

    t01a00000001: or from no order at all, for services only. Goods are always
    billed from their order, so stock and cost stay right.

    Not a tax invoice while the business is not VAT-registered. DRAFT is
    editable (line discounts, credit days, notes) and has no number; issuing
    allocates the number and freezes lines, totals and the seller/customer
    snapshots. At most one non-void invoice exists per sales order.
    """

    __tablename__ = "invoices"
    __table_args__ = (
        CheckConstraint(f"status ~ '^({_FINANCE_DOC_STATUS_SQL})$'", name="ck_invoices_status"),
        CheckConstraint("(status = 'DRAFT') = (invoice_number IS NULL)", name="ck_invoices_number_iff_issued"),
        CheckConstraint("credit_days >= 0 AND credit_days <= 365", name="ck_invoices_credit_days_range"),
        CheckConstraint("due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date",
                        name="ck_invoices_due_after_issue"),
        CheckConstraint("subtotal >= 0 AND discount_total >= 0 AND vat_base >= 0 AND vat_amount >= 0 "
                        "AND grand_total >= 0", name="ck_invoices_totals_nonnegative"),
        Index("uq_invoices_active_sales_order", "sales_order_id", unique=True,
              postgresql_where=text("status <> 'VOID'")),
        Index("ix_invoices_status_created_at", "status", "created_at"),
        Index("ix_invoices_customer_id", "customer_id"),
        Index("ix_invoices_issue_date", "issue_date"),
    )

    id = Column(Integer, primary_key=True)
    invoice_number = Column(String(20), unique=True, nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT")
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id", name="fk_invoices_sales_order"), nullable=True)
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_invoices_customer"), nullable=False)
    quotation_id = Column(Integer, ForeignKey("quotations.id", name="fk_invoices_quotation"), nullable=True)
    issue_date = Column(Date, nullable=True)
    credit_days = Column(SmallInteger, nullable=False)
    due_date = Column(Date, nullable=True)
    notes = Column(Text, nullable=True)
    # y01a00000001: the customer's own PO number, copied from the order when the invoice is issued
    customer_reference = Column(String(100), nullable=True)
    customer_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    subtotal = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    discount_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_base = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    grand_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_invoices_created_by"), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    issued_at = Column(DateTime(timezone=True), nullable=True)
    issued_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_invoices_issued_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_invoices_voided_by"), nullable=True)

    items = relationship("InvoiceItem", order_by="InvoiceItem.line_no",
                         cascade="all, delete-orphan", passive_deletes=True)


class InvoiceItem(LineUnitMixin, Base):
    """F2a: one invoice line, copied from a sales order line (qty and price locked).

    t01a00000001: or a delivery or service charge typed on the invoice.
    """

    __tablename__ = "invoice_items"
    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_invoice_items_unit_factor_positive"),
        UniqueConstraint("invoice_id", "product_id", "unit_factor", name="uq_invoice_items_invoice_product_unit"),
        UniqueConstraint("invoice_id", "line_no", name="uq_invoice_items_invoice_line"),
        CheckConstraint("line_no >= 1", name="ck_invoice_items_line_no_positive"),
        CheckConstraint("quantity > 0", name="ck_invoice_items_quantity_positive"),
        CheckConstraint("unit_price >= 0", name="ck_invoice_items_unit_price_nonnegative"),
        CheckConstraint("discount_amount >= 0", name="ck_invoice_items_discount_nonnegative"),
        CheckConstraint("line_total >= 0", name="ck_invoice_items_line_total_nonnegative"),
        CheckConstraint("item_type ~ '^(PRODUCT|SHIPPING|SERVICE)$'", name="ck_invoice_items_item_type"),
        CheckConstraint("(item_type = 'PRODUCT') = (product_id IS NOT NULL)",
                        name="ck_invoice_items_product_iff_product_line"),
    )

    id = Column(Integer, primary_key=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_invoice_items_invoice", ondelete="CASCADE"),
                        nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    item_type = Column(String(16), nullable=False, default="PRODUCT", server_default=text("'PRODUCT'"))
    product_id = Column(Integer, ForeignKey("products.id", name="fk_invoice_items_product"), nullable=True)
    description = Column(String(300), nullable=False)
    quantity = Column(Numeric(18, 3), nullable=False)
    unit_price = Column(Numeric(14, 2), nullable=False)
    discount_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    line_total = Column(Numeric(14, 2), nullable=False)


class AdjustmentNote(Base):
    """F2a: an internal adjustment note (ADJ-2026-0001) that lowers an issued invoice.

    Not a VAT credit note. Built either from a sales return receipt of the
    invoice's sales order or as a manual price reduction. Issued adjustments
    of one invoice never add up to more than the invoice total.
    """

    __tablename__ = "adjustment_notes"
    __table_args__ = (
        CheckConstraint(f"status ~ '^({_FINANCE_DOC_STATUS_SQL})$'", name="ck_adjustment_notes_status"),
        CheckConstraint("(status = 'DRAFT') = (adjustment_number IS NULL)",
                        name="ck_adjustment_notes_number_iff_issued"),
        CheckConstraint("subtotal >= 0 AND vat_base >= 0 AND vat_amount >= 0 AND grand_total >= 0",
                        name="ck_adjustment_notes_totals_nonnegative"),
        Index("ix_adjustment_notes_invoice_id", "invoice_id"),
        Index("ix_adjustment_notes_status_created_at", "status", "created_at"),
    )

    id = Column(Integer, primary_key=True)
    adjustment_number = Column(String(20), unique=True, nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT")
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_adjustment_notes_invoice"), nullable=False)
    sales_return_receipt_id = Column(
        Integer, ForeignKey("sales_return_receipts.id", name="fk_adjustment_notes_return_receipt"), nullable=True)
    reason = Column(Text, nullable=False)
    issue_date = Column(Date, nullable=True)
    customer_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    subtotal = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_base = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    grand_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_adjustment_notes_created_by"),
                                nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    issued_at = Column(DateTime(timezone=True), nullable=True)
    issued_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_adjustment_notes_issued_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_adjustment_notes_voided_by"), nullable=True)

    items = relationship("AdjustmentNoteItem", order_by="AdjustmentNoteItem.line_no",
                         cascade="all, delete-orphan", passive_deletes=True)


class AdjustmentNoteItem(LineUnitMixin, Base):
    """F2a: one adjustment line: a quantity of an invoice line at a reduction per unit."""

    __tablename__ = "adjustment_note_items"
    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_adjustment_note_items_unit_factor_positive"),
        UniqueConstraint("adjustment_note_id", "invoice_item_id", name="uq_adjustment_note_items_note_invoice_item"),
        UniqueConstraint("adjustment_note_id", "line_no", name="uq_adjustment_note_items_note_line"),
        CheckConstraint("line_no >= 1", name="ck_adjustment_note_items_line_no_positive"),
        CheckConstraint("quantity > 0", name="ck_adjustment_note_items_quantity_positive"),
        CheckConstraint("unit_price > 0", name="ck_adjustment_note_items_unit_price_positive"),
        CheckConstraint("discount_amount >= 0", name="ck_adjustment_note_items_discount_nonnegative"),
        CheckConstraint("line_total >= 0", name="ck_adjustment_note_items_line_total_nonnegative"),
    )

    id = Column(Integer, primary_key=True)
    adjustment_note_id = Column(
        Integer, ForeignKey("adjustment_notes.id", name="fk_adjustment_note_items_note", ondelete="CASCADE"),
        nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    invoice_item_id = Column(Integer, ForeignKey("invoice_items.id", name="fk_adjustment_note_items_invoice_item"),
                             nullable=False)
    description = Column(String(300), nullable=False)
    quantity = Column(Numeric(18, 3), nullable=False)
    unit_price = Column(Numeric(14, 2), nullable=False)
    # ze1a00000001: goods sold at a discount come back at what was paid for them
    discount_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    line_total = Column(Numeric(14, 2), nullable=False)


PAYMENT_RECEIPT_STATUSES = ("ISSUED", "VOID")
PAYMENT_METHODS = ("CASH", "TRANSFER", "CHEQUE", "OTHER")


class PaymentReceipt(Base):
    """F3a: a receipt (RC-2026-0001) for money received from one customer.

    Issued when it is recorded (no draft: a payment is a fact). Its
    allocations settle one or more ISSUED invoices of that customer, each up to
    the invoice balance. VOID puts the amounts back on the invoices. Not a tax
    receipt while the business is not VAT-registered.
    """

    __tablename__ = "payment_receipts"
    __table_args__ = (
        CheckConstraint("status ~ '^(ISSUED|VOID)$'", name="ck_payment_receipts_status"),
        CheckConstraint("method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_payment_receipts_method"),
        CheckConstraint("amount_total >= 0 AND wht_total >= 0", name="ck_payment_receipts_totals_nonnegative"),
        CheckConstraint("settled_total = amount_total + wht_total AND settled_total > 0",
                        name="ck_payment_receipts_settled_total"),
        Index("ix_payment_receipts_customer_id", "customer_id"),
        Index("ix_payment_receipts_status_received_date", "status", "received_date"),
    )

    id = Column(Integer, primary_key=True)
    receipt_number = Column(String(20), unique=True, nullable=False)
    status = Column(String(16), nullable=False, default="ISSUED")
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_payment_receipts_customer"), nullable=False)
    received_date = Column(Date, nullable=False)
    method = Column(String(16), nullable=False)
    reference = Column(String(100), nullable=True)
    notes = Column(Text, nullable=True)
    amount_total = Column(Numeric(14, 2), nullable=False)
    wht_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    settled_total = Column(Numeric(14, 2), nullable=False)
    client_request_id = Column(String(64), unique=True, nullable=True)
    customer_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payment_receipts_created_by"),
                                nullable=False)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payment_receipts_voided_by"), nullable=True)

    allocations = relationship("PaymentReceiptAllocation", order_by="PaymentReceiptAllocation.line_no",
                               cascade="all, delete-orphan", passive_deletes=True)


class PaymentReceiptAllocation(Base):
    """F3a: the part of one receipt that settles one invoice (cash plus withheld tax)."""

    __tablename__ = "payment_receipt_allocations"
    __table_args__ = (
        UniqueConstraint("payment_receipt_id", "invoice_id", name="uq_payment_receipt_allocations_receipt_invoice"),
        UniqueConstraint("payment_receipt_id", "line_no", name="uq_payment_receipt_allocations_receipt_line"),
        CheckConstraint("line_no >= 1", name="ck_payment_receipt_allocations_line_no_positive"),
        CheckConstraint("amount >= 0 AND wht_amount >= 0", name="ck_payment_receipt_allocations_nonnegative"),
        CheckConstraint("amount + wht_amount > 0", name="ck_payment_receipt_allocations_positive"),
        Index("ix_payment_receipt_allocations_invoice_id", "invoice_id"),
    )

    id = Column(Integer, primary_key=True)
    payment_receipt_id = Column(
        Integer, ForeignKey("payment_receipts.id", name="fk_payment_receipt_allocations_receipt",
                            ondelete="CASCADE"), nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_payment_receipt_allocations_invoice"),
                        nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    wht_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    wht_certificate_no = Column(String(50), nullable=True)


class BillingNote(Base):
    """F3a: a billing note (BN-2026-0001) listing one customer's unpaid invoices.

    Informational: it never changes invoice balances. DRAFT is editable and
    has no number; issuing fixes each invoice's amount at its balance then.
    """

    __tablename__ = "billing_notes"
    __table_args__ = (
        CheckConstraint(f"status ~ '^({_FINANCE_DOC_STATUS_SQL})$'", name="ck_billing_notes_status"),
        CheckConstraint("(status = 'DRAFT') = (billing_number IS NULL)", name="ck_billing_notes_number_iff_issued"),
        CheckConstraint("total_amount >= 0", name="ck_billing_notes_total_nonnegative"),
        CheckConstraint("payment_due_date IS NULL OR issue_date IS NULL OR payment_due_date >= issue_date",
                        name="ck_billing_notes_due_after_issue"),
        Index("ix_billing_notes_customer_id", "customer_id"),
        Index("ix_billing_notes_status_created_at", "status", "created_at"),
    )

    id = Column(Integer, primary_key=True)
    billing_number = Column(String(20), unique=True, nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT")
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_billing_notes_customer"), nullable=False)
    issue_date = Column(Date, nullable=True)
    payment_due_date = Column(Date, nullable=True)
    notes = Column(Text, nullable=True)
    total_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    customer_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_billing_notes_created_by"), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    issued_at = Column(DateTime(timezone=True), nullable=True)
    issued_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_billing_notes_issued_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_billing_notes_voided_by"), nullable=True)

    items = relationship("BillingNoteItem", order_by="BillingNoteItem.line_no",
                         cascade="all, delete-orphan", passive_deletes=True)


class BillingNoteItem(Base):
    """F3a: one invoice on a billing note, with the amount billed (its balance)."""

    __tablename__ = "billing_note_items"
    __table_args__ = (
        UniqueConstraint("billing_note_id", "invoice_id", name="uq_billing_note_items_note_invoice"),
        UniqueConstraint("billing_note_id", "line_no", name="uq_billing_note_items_note_line"),
        CheckConstraint("line_no >= 1", name="ck_billing_note_items_line_no_positive"),
        CheckConstraint("amount >= 0", name="ck_billing_note_items_amount_nonnegative"),
        Index("ix_billing_note_items_invoice_id", "invoice_id"),
    )

    id = Column(Integer, primary_key=True)
    billing_note_id = Column(
        Integer, ForeignKey("billing_notes.id", name="fk_billing_note_items_note", ondelete="CASCADE"),
        nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_billing_note_items_invoice"), nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)


class SupplierBill(Base):
    """F4b: a supplier's invoice as we record it (BL-2026-0001), i.e. what we owe.

    DRAFT is editable and has no number; issuing allocates the number, sets the
    due date and freezes the supplier snapshot. A bill can come from received
    lines of one purchase order or have free lines. The supplier's own invoice
    number is unique per supplier among non-void bills (no double entry).
    Balance = grand_total - ISSUED payment voucher allocations (cash + WHT).
    """

    __tablename__ = "supplier_bills"
    __table_args__ = (
        CheckConstraint(f"status ~ '^({_FINANCE_DOC_STATUS_SQL})$'", name="ck_supplier_bills_status"),
        CheckConstraint("(status = 'DRAFT') = (bill_number IS NULL)", name="ck_supplier_bills_number_iff_issued"),
        CheckConstraint("credit_days >= 0 AND credit_days <= 365", name="ck_supplier_bills_credit_days_range"),
        CheckConstraint("due_date IS NULL OR bill_date IS NULL OR due_date >= bill_date",
                        name="ck_supplier_bills_due_after_bill"),
        CheckConstraint("subtotal >= 0 AND discount_amount >= 0 AND vat_amount >= 0 AND grand_total >= 0",
                        name="ck_supplier_bills_totals_nonnegative"),
        Index("uq_supplier_bills_active_supplier_invoice", "supplier_id", "supplier_invoice_no", unique=True,
              postgresql_where=text("status <> 'VOID' AND supplier_invoice_no IS NOT NULL")),
        Index("ix_supplier_bills_supplier_id", "supplier_id"),
        Index("ix_supplier_bills_purchase_order_id", "purchase_order_id"),
        Index("ix_supplier_bills_status_created_at", "status", "created_at"),
    )

    id = Column(Integer, primary_key=True)
    bill_number = Column(String(20), unique=True, nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT")
    supplier_id = Column(Integer, ForeignKey("suppliers.id", name="fk_supplier_bills_supplier"), nullable=False)
    purchase_order_id = Column(Integer, ForeignKey("purchase_orders.id", name="fk_supplier_bills_purchase_order"),
                               nullable=True)
    supplier_invoice_no = Column(String(50), nullable=True)
    supplier_invoice_date = Column(Date, nullable=True)
    bill_date = Column(Date, nullable=True)
    credit_days = Column(SmallInteger, nullable=False)
    due_date = Column(Date, nullable=True)
    notes = Column(Text, nullable=True)
    supplier_snapshot = Column(JSONB, nullable=True)
    subtotal = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    discount_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    vat_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    grand_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_supplier_bills_created_by"), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    issued_at = Column(DateTime(timezone=True), nullable=True)
    issued_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_supplier_bills_issued_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_supplier_bills_voided_by"), nullable=True)

    items = relationship("SupplierBillItem", order_by="SupplierBillItem.line_no",
                         cascade="all, delete-orphan", passive_deletes=True)


class SupplierBillItem(LineUnitMixin, Base):
    """F4b: one line of a supplier bill; optionally tied to a received PO line."""

    __tablename__ = "supplier_bill_items"
    __table_args__ = (
        CheckConstraint("unit_factor > 0", name="ck_supplier_bill_items_unit_factor_positive"),
        UniqueConstraint("supplier_bill_id", "line_no", name="uq_supplier_bill_items_bill_line"),
        CheckConstraint("line_no >= 1", name="ck_supplier_bill_items_line_no_positive"),
        CheckConstraint("quantity > 0", name="ck_supplier_bill_items_quantity_positive"),
        CheckConstraint("unit_price >= 0", name="ck_supplier_bill_items_unit_price_nonnegative"),
        CheckConstraint("line_total >= 0", name="ck_supplier_bill_items_line_total_nonnegative"),
        CheckConstraint("expense_account_id IS NULL OR (purchase_order_item_id IS NULL AND product_id IS NULL)",
                        name="ck_supplier_bill_items_expense_free_line"),
        Index("ix_supplier_bill_items_po_item", "purchase_order_item_id"),
        Index("ix_supplier_bill_items_expense_account", "expense_account_id",
              postgresql_where=text("expense_account_id IS NOT NULL")),
    )

    id = Column(Integer, primary_key=True)
    supplier_bill_id = Column(
        Integer, ForeignKey("supplier_bills.id", name="fk_supplier_bill_items_bill", ondelete="CASCADE"),
        nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    purchase_order_item_id = Column(
        Integer, ForeignKey("purchase_order_items.id", name="fk_supplier_bill_items_po_item"), nullable=True)
    product_id = Column(Integer, ForeignKey("products.id", name="fk_supplier_bill_items_product"), nullable=True)
    # Free lines only: what the line is a cost of. Empty = the BILL_EXPENSE posting rule decides.
    expense_account_id = Column(
        Integer, ForeignKey("gl_accounts.id", name="fk_supplier_bill_items_expense_account"), nullable=True)
    description = Column(String(300), nullable=False)
    quantity = Column(Numeric(18, 3), nullable=False)
    unit_price = Column(Numeric(14, 2), nullable=False)
    line_total = Column(Numeric(14, 2), nullable=False)


class PaymentVoucher(Base):
    """F4b: a payment voucher (PV-2026-0001) for money paid to one supplier.

    Issued when recorded, like a receipt. Its allocations settle ISSUED bills
    of that supplier, each up to the bill balance; VOID puts them back.
    """

    __tablename__ = "payment_vouchers"
    __table_args__ = (
        CheckConstraint("status ~ '^(ISSUED|VOID)$'", name="ck_payment_vouchers_status"),
        CheckConstraint("method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_payment_vouchers_method"),
        CheckConstraint("amount_total >= 0 AND wht_total >= 0", name="ck_payment_vouchers_totals_nonnegative"),
        CheckConstraint("settled_total = amount_total + wht_total AND settled_total > 0",
                        name="ck_payment_vouchers_settled_total"),
        Index("ix_payment_vouchers_supplier_id", "supplier_id"),
        Index("ix_payment_vouchers_status_paid_date", "status", "paid_date"),
    )

    id = Column(Integer, primary_key=True)
    voucher_number = Column(String(20), unique=True, nullable=False)
    status = Column(String(16), nullable=False, default="ISSUED")
    supplier_id = Column(Integer, ForeignKey("suppliers.id", name="fk_payment_vouchers_supplier"), nullable=False)
    paid_date = Column(Date, nullable=False)
    method = Column(String(16), nullable=False)
    reference = Column(String(100), nullable=True)
    notes = Column(Text, nullable=True)
    amount_total = Column(Numeric(14, 2), nullable=False)
    wht_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    settled_total = Column(Numeric(14, 2), nullable=False)
    client_request_id = Column(String(64), unique=True, nullable=True)
    supplier_snapshot = Column(JSONB, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payment_vouchers_created_by"),
                                nullable=False)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payment_vouchers_voided_by"), nullable=True)

    allocations = relationship("PaymentVoucherAllocation", order_by="PaymentVoucherAllocation.line_no",
                               cascade="all, delete-orphan", passive_deletes=True)


class PaymentVoucherAllocation(Base):
    """F4b: the part of one payment voucher that settles one supplier bill (cash plus withheld tax)."""

    __tablename__ = "payment_voucher_allocations"
    __table_args__ = (
        UniqueConstraint("payment_voucher_id", "supplier_bill_id", name="uq_payment_voucher_allocations_voucher_bill"),
        UniqueConstraint("payment_voucher_id", "line_no", name="uq_payment_voucher_allocations_voucher_line"),
        CheckConstraint("line_no >= 1", name="ck_payment_voucher_allocations_line_no_positive"),
        CheckConstraint("amount >= 0 AND wht_amount >= 0", name="ck_payment_voucher_allocations_nonnegative"),
        CheckConstraint("amount + wht_amount > 0", name="ck_payment_voucher_allocations_positive"),
        Index("ix_payment_voucher_allocations_bill_id", "supplier_bill_id"),
    )

    id = Column(Integer, primary_key=True)
    payment_voucher_id = Column(
        Integer, ForeignKey("payment_vouchers.id", name="fk_payment_voucher_allocations_voucher",
                            ondelete="CASCADE"), nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    supplier_bill_id = Column(Integer, ForeignKey("supplier_bills.id", name="fk_payment_voucher_allocations_bill"),
                              nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    wht_amount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"))
    wht_certificate_no = Column(String(50), nullable=True)


class WebhookEndpoint(Base):
    """I0 (j01a00000001): an address an admin wants business events sent to.

    The signing secret is never stored: ``app.services.outbox_service`` derives
    it from the server's secret key, ``id`` and ``secret_version``.
    """

    __tablename__ = "webhook_endpoints"
    __table_args__ = (
        # http(s), a host, no user:password@ part, no spaces.
        CheckConstraint("url ~ '^https?://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'",
                        name="ck_webhook_endpoints_url"),
        CheckConstraint("cardinality(event_types) >= 1", name="ck_webhook_endpoints_event_types"),
        CheckConstraint("secret_version >= 1", name="ck_webhook_endpoints_secret_version"),
    )

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    url = Column(String(500), nullable=False)
    event_types = Column(ARRAY(String(64)), nullable=False)
    is_active = Column(Boolean, nullable=False, server_default=text("true"), default=True)
    secret_version = Column(Integer, nullable=False, server_default=text("1"), default=1)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_webhook_endpoints_created_by"),
                                nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class OutboxMessage(Base):
    """I0 (j01a00000001): one message to send, written in the same transaction
    as the business change it reports, then sent by the outbox dispatcher."""

    __tablename__ = "outbox_messages"
    __table_args__ = (
        CheckConstraint("channel = 'webhook' OR channel = 'email' OR channel = 'line' OR channel = 'messenger'",
                        name="ck_outbox_messages_channel"),
        CheckConstraint(
            "status = 'PENDING' OR status = 'SENDING' OR status = 'SENT' OR status = 'SIMULATED' "
            "OR status = 'DEAD' OR status = 'CANCELLED'",
            name="ck_outbox_messages_status"),
        CheckConstraint("channel <> 'webhook' OR webhook_endpoint_id IS NOT NULL",
                        name="ck_outbox_messages_webhook_target"),
        CheckConstraint("attempts >= 0", name="ck_outbox_messages_attempts_nonnegative"),
        Index("ix_outbox_messages_due", "next_attempt_at", "id",
              postgresql_where=text("status = 'PENDING' OR status = 'SENDING'")),
        Index("ix_outbox_messages_created_at", "created_at"),
        Index("ix_outbox_messages_webhook_endpoint_id", "webhook_endpoint_id"),
        # zg1a00000001, zj1a00000001: the same thing told to the same customer is one message
        Index("uq_outbox_messages_chat_event", "event_id", unique=True,
              postgresql_where=text("channel = 'line' OR channel = 'messenger'")),
    )

    id = Column(BigInteger, primary_key=True)
    channel = Column(String(16), nullable=False)
    event_type = Column(String(64), nullable=False)
    event_id = Column(UUID(as_uuid=True), nullable=False)
    webhook_endpoint_id = Column(
        Integer, ForeignKey("webhook_endpoints.id", name="fk_outbox_messages_webhook_endpoint", ondelete="CASCADE"),
        nullable=True)
    payload = Column(JSONB, nullable=False)
    status = Column(String(16), nullable=False, server_default="PENDING", default="PENDING")
    attempts = Column(Integer, nullable=False, server_default=text("0"), default=0)
    next_attempt_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    locked_until = Column(DateTime(timezone=True), nullable=True)
    last_status_code = Column(Integer, nullable=True)
    last_error = Column(String(500), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    sent_at = Column(DateTime(timezone=True), nullable=True)


class LineLinkCode(Base):
    """I2 (l01a00000001): a one-time code a customer sends to the shop's LINE OA
    to link their LINE account. Only an HMAC of the code is stored."""

    __tablename__ = "line_link_codes"
    __table_args__ = (
        UniqueConstraint("code_hash", name="uq_line_link_codes_code_hash"),
        CheckConstraint("expires_at > created_at", name="ck_line_link_codes_expiry"),
        Index("uq_line_link_codes_one_open_per_customer", "customer_id", unique=True,
              postgresql_where=text("used_at IS NULL AND revoked_at IS NULL")),
    )

    id = Column(Integer, primary_key=True)
    customer_id = Column(
        Integer, ForeignKey("customers.id", name="fk_line_link_codes_customer", ondelete="CASCADE"), nullable=False)
    code_hash = Column(String(64), nullable=False)
    created_by = Column(String(100), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    expires_at = Column(DateTime(timezone=True), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)


DOCUMENT_LINK_KINDS = ("quotation", "invoice", "adjustment_note", "billing_note", "payment_receipt")


class DocumentLink(Base):
    """I2 (l01a00000001): a link to one document's PDF sent to a customer.
    The token is derived from the server secret key and the id (not stored)."""

    __tablename__ = "document_links"
    __table_args__ = (
        CheckConstraint(" OR ".join(f"kind = '{k}'" for k in DOCUMENT_LINK_KINDS), name="ck_document_links_kind"),
        CheckConstraint("expires_at > created_at", name="ck_document_links_expiry"),
        CheckConstraint("open_count >= 0", name="ck_document_links_open_count_nonnegative"),
        Index("ix_document_links_kind_doc_id", "kind", "doc_id"),
    )

    id = Column(BigInteger, primary_key=True)
    kind = Column(String(32), nullable=False)
    doc_id = Column(Integer, nullable=False)
    customer_id = Column(
        Integer, ForeignKey("customers.id", name="fk_document_links_customer", ondelete="SET NULL"), nullable=True)
    created_by = Column(String(100), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    revoked_by = Column(String(100), nullable=True)
    open_count = Column(Integer, nullable=False, server_default=text("0"), default=0)
    last_opened_at = Column(DateTime(timezone=True), nullable=True)


GL_ACCOUNT_TYPES = ("ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE")


class GlAccount(Base):
    """GL0 (n01a00000001): one account of the chart of accounts.

    A group (``is_group``) only gathers other accounts; money is posted to the
    accounts that are not groups. An account that has been posted to is never
    deleted, only turned off.
    """

    __tablename__ = "gl_accounts"
    __table_args__ = (
        UniqueConstraint("code", name="uq_gl_accounts_code"),
        CheckConstraint("code ~ '^[0-9]{1,12}(-[0-9]{1,6})?$'", name="ck_gl_accounts_code_format"),
        CheckConstraint(" OR ".join(f"account_type = '{t}'" for t in GL_ACCOUNT_TYPES),
                        name="ck_gl_accounts_account_type"),
        CheckConstraint("parent_id IS NULL OR parent_id <> id", name="ck_gl_accounts_parent_not_self"),
        CheckConstraint("NOT is_money OR (account_type = 'ASSET' AND NOT is_group)",
                        name="ck_gl_accounts_money_is_asset"),
        Index("ix_gl_accounts_parent_id", "parent_id"),
    )

    id = Column(Integer, primary_key=True)
    code = Column(String(20), nullable=False)
    name_th = Column(String(200), nullable=False)
    name_en = Column(String(200), nullable=True)
    account_type = Column(String(16), nullable=False)
    parent_id = Column(Integer, ForeignKey("gl_accounts.id", name="fk_gl_accounts_parent"), nullable=True)
    is_group = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    is_active = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    # Cash or a bank account: what the everyday entries pay from and into.
    is_money = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    description = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class FiscalYear(Base):
    """GL0 (n01a00000001): one accounting year, cut into monthly periods."""

    __tablename__ = "fiscal_years"
    __table_args__ = (
        UniqueConstraint("name", name="uq_fiscal_years_name"),
        UniqueConstraint("start_date", name="uq_fiscal_years_start_date"),
        CheckConstraint("end_date > start_date", name="ck_fiscal_years_dates"),
    )

    id = Column(Integer, primary_key=True)
    name = Column(String(40), nullable=False)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_fiscal_years_created_by"), nullable=False)

    periods = relationship("AccountingPeriod", order_by="AccountingPeriod.period_no",
                           cascade="all, delete-orphan", passive_deletes=True)


class AccountingPeriod(Base):
    """GL0 (n01a00000001): one month of a fiscal year. Nothing is posted into a CLOSED one."""

    __tablename__ = "accounting_periods"
    __table_args__ = (
        UniqueConstraint("fiscal_year_id", "period_no", name="uq_accounting_periods_year_no"),
        UniqueConstraint("start_date", name="uq_accounting_periods_start_date"),
        CheckConstraint("period_no >= 1 AND period_no <= 12", name="ck_accounting_periods_period_no_range"),
        CheckConstraint("end_date > start_date", name="ck_accounting_periods_dates"),
        CheckConstraint("status = 'OPEN' OR status = 'CLOSED'", name="ck_accounting_periods_status"),
    )

    id = Column(Integer, primary_key=True)
    fiscal_year_id = Column(
        Integer, ForeignKey("fiscal_years.id", name="fk_accounting_periods_fiscal_year", ondelete="CASCADE"),
        nullable=False)
    period_no = Column(SmallInteger, nullable=False)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    status = Column(String(8), nullable=False, default="OPEN", server_default="OPEN")


class JournalEntry(Base):
    """GL0 (n01a00000001): one journal entry (JV-2027-0001).

    Written only through ``app.services.gl_posting_service``. A DRAFT becomes
    POSTED once and never changes again: database triggers refuse to edit or
    delete a POSTED entry or its lines, and refuse to commit one whose debits
    and credits differ. A mistake is corrected by a second entry with the
    sides swapped (``reverses_entry_id``).
    """

    __tablename__ = "journal_entries"
    __table_args__ = (
        UniqueConstraint("entry_number", name="uq_journal_entries_entry_number"),
        UniqueConstraint("reverses_entry_id", name="uq_journal_entries_reverses_entry"),
        CheckConstraint("status = 'DRAFT' OR status = 'POSTED'", name="ck_journal_entries_status"),
        CheckConstraint("(status = 'DRAFT') = (entry_number IS NULL)", name="ck_journal_entries_number_iff_posted"),
        CheckConstraint("(status = 'DRAFT') = (posted_at IS NULL)", name="ck_journal_entries_posted_at_iff_posted"),
        CheckConstraint("total > 0", name="ck_journal_entries_total_positive"),
        CheckConstraint("source_type ~ '^[A-Z][A-Z_]{1,31}$'", name="ck_journal_entries_source_type_format"),
        CheckConstraint("reverses_entry_id IS NULL OR reverses_entry_id <> id",
                        name="ck_journal_entries_reverses_other"),
        # The same business event is never posted twice.
        Index("uq_journal_entries_source", "source_type", "source_id", unique=True,
              postgresql_where=text("source_id IS NOT NULL AND reverses_entry_id IS NULL")),
        Index("ix_journal_entries_entry_date", "entry_date", "id"),
        Index("ix_journal_entries_period_id", "period_id"),
    )

    id = Column(Integer, primary_key=True)
    entry_number = Column(String(20), nullable=True)
    status = Column(String(8), nullable=False, default="DRAFT", server_default="DRAFT")
    entry_date = Column(Date, nullable=False)
    period_id = Column(Integer, ForeignKey("accounting_periods.id", name="fk_journal_entries_period"),
                       nullable=False)
    source_type = Column(String(32), nullable=False)
    source_id = Column(Integer, nullable=True)
    description = Column(String(500), nullable=False)
    total = Column(Numeric(14, 2), nullable=False)
    reverses_entry_id = Column(Integer, ForeignKey("journal_entries.id", name="fk_journal_entries_reverses_entry"),
                               nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_journal_entries_created_by"),
                                nullable=False)
    posted_at = Column(DateTime(timezone=True), nullable=True)

    lines = relationship("JournalLine", order_by="JournalLine.line_no", passive_deletes=True)


class JournalLine(Base):
    """GL0 (n01a00000001): one side of a journal entry: a debit or a credit, never both."""

    __tablename__ = "journal_lines"
    __table_args__ = (
        UniqueConstraint("journal_entry_id", "line_no", name="uq_journal_lines_entry_line"),
        CheckConstraint("line_no >= 1", name="ck_journal_lines_line_no_positive"),
        CheckConstraint("(debit > 0 AND credit = 0) OR (debit = 0 AND credit > 0)", name="ck_journal_lines_one_side"),
        CheckConstraint("customer_id IS NULL OR supplier_id IS NULL", name="ck_journal_lines_one_party"),
        Index("ix_journal_lines_account_id", "account_id"),
        Index("ix_journal_lines_customer_id", "customer_id", postgresql_where=text("customer_id IS NOT NULL")),
        Index("ix_journal_lines_supplier_id", "supplier_id", postgresql_where=text("supplier_id IS NOT NULL")),
    )

    id = Column(BigInteger, primary_key=True)
    journal_entry_id = Column(
        Integer, ForeignKey("journal_entries.id", name="fk_journal_lines_entry", ondelete="CASCADE"), nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    account_id = Column(Integer, ForeignKey("gl_accounts.id", name="fk_journal_lines_account"), nullable=False)
    debit = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    credit = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    description = Column(String(300), nullable=True)
    # Whose receivable or payable this is, so the ledger can be compared with the AR/AP aging reports.
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_journal_lines_customer"), nullable=True)
    supplier_id = Column(Integer, ForeignKey("suppliers.id", name="fk_journal_lines_supplier"), nullable=True)


class GlPostingRule(Base):
    """GL1 (o01a00000001): which account each part of a document's entry is posted to.

    The roles (trade receivables, sales, output VAT ...) are fixed in
    ``app.services.gl_rules``; an admin chooses the account.
    """

    __tablename__ = "gl_posting_rules"

    role = Column(String(40), primary_key=True)
    account_id = Column(Integer, ForeignKey("gl_accounts.id", name="fk_gl_posting_rules_account"), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_gl_posting_rules_updated_by"),
                                nullable=False)


class GlQuickEntry(Base):
    """p01a00000001: "Pay rent" in plain words, and the account it stands for.

    The page turns it into an ordinary manual entry; nothing points back here.
    """

    __tablename__ = "gl_quick_entries"
    __table_args__ = (
        UniqueConstraint("direction", "name_th", name="uq_gl_quick_entries_name"),
        CheckConstraint("direction = 'PAY' OR direction = 'RECEIVE'", name="ck_gl_quick_entries_direction"),
    )

    id = Column(Integer, primary_key=True)
    direction = Column(String(8), nullable=False)
    name_th = Column(String(200), nullable=False)
    name_en = Column(String(200), nullable=True)
    account_id = Column(Integer, ForeignKey("gl_accounts.id", name="fk_gl_quick_entries_account"), nullable=False)


class GlPostingSettings(Base):
    """GL1 (o01a00000001): whether documents are posted, and from which date (one row, id = 1; no row = off)."""

    __tablename__ = "gl_posting_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_gl_posting_settings_singleton"),
        CheckConstraint("NOT enabled OR start_date IS NOT NULL", name="ck_gl_posting_settings_start_date"),
    )

    id = Column(Integer, primary_key=True, autoincrement=False)
    enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    start_date = Column(Date, nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_gl_posting_settings_updated_by"),
                                nullable=False)


class GlPosting(Base):
    """GL1 (o01a00000001): what one document means to the ledger, and whether it is posted yet.

    Written in the same transaction as the document. ``lines`` holds the
    amounts per role, fixed at that moment; the posting rules only decide the
    accounts. A document never fails because the ledger is not ready: its
    posting stays WAITING with the reason and can be tried again.

    WAITING -> POSTED -> (voided) REVERSE_WAITING -> REVERSED;
    EMPTY has nothing to post; CANCELLED was voided before it was posted.
    """

    __tablename__ = "gl_postings"
    __table_args__ = (
        UniqueConstraint("source_type", "source_id", name="uq_gl_postings_source"),
        UniqueConstraint("journal_entry_id", name="uq_gl_postings_journal_entry"),
        CheckConstraint("status ~ '^(WAITING|POSTED|EMPTY|CANCELLED|REVERSE_WAITING|REVERSED)$'",
                        name="ck_gl_postings_status"),
        CheckConstraint("(status ~ '^(POSTED|REVERSE_WAITING|REVERSED)$') = (journal_entry_id IS NOT NULL)",
                        name="ck_gl_postings_entry_iff_posted"),
        CheckConstraint("(status ~ 'WAITING$') = (problem IS NOT NULL)", name="ck_gl_postings_problem_iff_waiting"),
        CheckConstraint("status !~ '^REVERSE' OR void_date IS NOT NULL", name="ck_gl_postings_void_date"),
        CheckConstraint("cost_note ~ '^(MISSING|ESTIMATED)$'", name="ck_gl_postings_cost_note"),
        Index("ix_gl_postings_waiting", "entry_date", "id", postgresql_where=text("problem IS NOT NULL")),
    )

    id = Column(Integer, primary_key=True)
    source_type = Column(String(32), nullable=False)
    source_id = Column(Integer, nullable=False)
    document_number = Column(String(100), nullable=True)
    description = Column(String(500), nullable=False)
    entry_date = Column(Date, nullable=False)
    lines = Column(JSONB, nullable=False)
    status = Column(String(16), nullable=False)
    problem = Column(String(32), nullable=True)
    problem_detail = Column(String(300), nullable=True)
    cost_note = Column(String(16), nullable=True)
    journal_entry_id = Column(Integer, ForeignKey("journal_entries.id", name="fk_gl_postings_journal_entry"),
                              nullable=True)
    void_date = Column(Date, nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    tried_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


ATTACHMENT_OWNER_COLUMNS = ("supplier_bill_id", "payment_voucher_id", "payment_receipt_id",
                            "stock_adjustment_request_id", "journal_entry_id", "sales_order_id")
ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024


class DocumentAttachment(Base):
    """GL4 (q01a00000001): a photo or PDF kept with one document as its evidence.

    The file lives in the database, like the company logo, so the nightly
    database backup covers it. Exactly one of the owner columns is set. A
    photo is stored as a smaller JPEG; ``sha256`` and ``original_size``
    describe the file as it was sent, so the same file is recognised again.
    """

    __tablename__ = "document_attachments"
    __table_args__ = (
        CheckConstraint(f"num_nonnulls({', '.join(ATTACHMENT_OWNER_COLUMNS)}) = 1",
                        name="ck_document_attachments_one_owner"),
        CheckConstraint("content_type = 'application/pdf' OR content_type = 'image/jpeg'",
                        name="ck_document_attachments_content_type"),
        CheckConstraint(f"byte_size > 0 AND byte_size <= {ATTACHMENT_MAX_BYTES}",
                        name="ck_document_attachments_byte_size_range"),
        # The same file once per document; also the index for a document's files.
        UniqueConstraint("supplier_bill_id", "sha256", name="uq_document_attachments_supplier_bill"),
        UniqueConstraint("payment_voucher_id", "sha256", name="uq_document_attachments_payment_voucher"),
        UniqueConstraint("payment_receipt_id", "sha256", name="uq_document_attachments_payment_receipt"),
        UniqueConstraint("stock_adjustment_request_id", "sha256", name="uq_document_attachments_stock_adjustment"),
        UniqueConstraint("journal_entry_id", "sha256", name="uq_document_attachments_journal_entry"),
        UniqueConstraint("sales_order_id", "sha256", name="uq_document_attachments_sales_order"),
        Index("ix_document_attachments_sha256", "sha256"),
        CheckConstraint("num_nonnulls(slip_bank, slip_reference) <> 1", name="ck_document_attachments_slip_complete"),
        Index("ix_document_attachments_slip_reference", "slip_reference"),
    )

    id = Column(Integer, primary_key=True)
    # Only a draft bill is ever deleted; its files go with it.
    supplier_bill_id = Column(
        Integer, ForeignKey("supplier_bills.id", name="fk_document_attachments_supplier_bill", ondelete="CASCADE"),
        nullable=True)
    payment_voucher_id = Column(
        Integer, ForeignKey("payment_vouchers.id", name="fk_document_attachments_payment_voucher"), nullable=True)
    payment_receipt_id = Column(
        Integer, ForeignKey("payment_receipts.id", name="fk_document_attachments_payment_receipt"), nullable=True)
    stock_adjustment_request_id = Column(
        Integer, ForeignKey("stock_adjustment_requests.id", name="fk_document_attachments_stock_adjustment"),
        nullable=True)
    journal_entry_id = Column(
        Integer, ForeignKey("journal_entries.id", name="fk_document_attachments_journal_entry"), nullable=True)
    # z01a00000001: the slip of an order paid before it ships, or the customer's own PO
    sales_order_id = Column(
        Integer, ForeignKey("sales_orders.id", name="fk_document_attachments_sales_order"), nullable=True)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(32), nullable=False)
    byte_size = Column(Integer, nullable=False)
    original_size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    content = deferred(Column(LargeBinary, nullable=False))
    # s01a00000001: from the QR of a transfer slip, on receipts, vouchers, entries and orders (slip_qr.py).
    slip_bank = Column(String(3), nullable=True)
    slip_reference = Column(String(99), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_document_attachments_created_by"),
                                nullable=False)


class BankAccount(Base):
    """I6 (r01a00000001): one of our own bank accounts whose statement is imported.

    Only the last digits of the number are kept, to tell two accounts apart.
    ``file_layout`` remembers, by column name, how this bank's file is read.
    """

    __tablename__ = "bank_accounts"
    __table_args__ = (
        UniqueConstraint("name", name="uq_bank_accounts_name"),
        CheckConstraint("number_tail IS NULL OR number_tail ~ '^[0-9]{3,4}$'", name="ck_bank_accounts_number_tail"),
    )

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    number_tail = Column(String(4), nullable=True)
    gl_account_id = Column(Integer, ForeignKey("gl_accounts.id", name="fk_bank_accounts_gl_account"), nullable=True)
    file_layout = Column(JSONB, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_bank_accounts_created_by"), nullable=False)


class BankStatement(Base):
    """I6: one imported statement file. The file itself is not kept, only the rows it added."""

    __tablename__ = "bank_statements"
    __table_args__ = (
        CheckConstraint("rows_new > 0 AND rows_known >= 0", name="ck_bank_statements_rows"),
        CheckConstraint("first_date <= last_date", name="ck_bank_statements_dates"),
        Index("ix_bank_statements_bank_account_id", "bank_account_id", "id"),
    )

    id = Column(Integer, primary_key=True)
    bank_account_id = Column(Integer, ForeignKey("bank_accounts.id", name="fk_bank_statements_account"),
                             nullable=False)
    file_name = Column(String(200), nullable=False)
    rows_new = Column(Integer, nullable=False)
    rows_known = Column(Integer, nullable=False)  # already there from an earlier file
    first_date = Column(Date, nullable=False)
    last_date = Column(Date, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_bank_statements_created_by"),
                                nullable=False)


class BankTransaction(Base):
    """I6: one movement on a bank statement, and the document it belongs to.

    OPEN waits for someone, MATCHED has exactly one document (a receipt for
    money in, a payment voucher for money out, or a journal entry), IGNORED
    needs none and says why. ``row_key`` recognises a row that an earlier,
    overlapping file already brought.
    """

    __tablename__ = "bank_transactions"
    __table_args__ = (
        UniqueConstraint("bank_account_id", "row_key", name="uq_bank_transactions_row"),
        UniqueConstraint("payment_receipt_id", name="uq_bank_transactions_payment_receipt"),
        UniqueConstraint("payment_voucher_id", name="uq_bank_transactions_payment_voucher"),
        # Moving money between two of our accounts is one entry and a row on each statement.
        UniqueConstraint("journal_entry_id", "bank_account_id", name="uq_bank_transactions_journal_entry"),
        CheckConstraint("status = 'OPEN' OR status = 'MATCHED' OR status = 'IGNORED'",
                        name="ck_bank_transactions_status"),
        CheckConstraint("direction = 'IN' OR direction = 'OUT'", name="ck_bank_transactions_direction"),
        CheckConstraint("amount > 0", name="ck_bank_transactions_amount_positive"),
        CheckConstraint("num_nonnulls(payment_receipt_id, payment_voucher_id, journal_entry_id) = "
                        "(CASE WHEN status = 'MATCHED' THEN 1 ELSE 0 END)",
                        name="ck_bank_transactions_one_document_iff_matched"),
        CheckConstraint("(status = 'IGNORED') = (ignore_reason IS NOT NULL)",
                        name="ck_bank_transactions_reason_iff_ignored"),
        CheckConstraint("(payment_receipt_id IS NULL OR direction = 'IN') AND "
                        "(payment_voucher_id IS NULL OR direction = 'OUT')",
                        name="ck_bank_transactions_document_direction"),
        Index("ix_bank_transactions_account_status_day", "bank_account_id", "status", "day"),
        Index("ix_bank_transactions_statement_id", "statement_id"),
    )

    id = Column(Integer, primary_key=True)
    bank_account_id = Column(Integer, ForeignKey("bank_accounts.id", name="fk_bank_transactions_account"),
                             nullable=False)
    statement_id = Column(Integer, ForeignKey("bank_statements.id", name="fk_bank_transactions_statement"),
                          nullable=False)
    row_number = Column(Integer, nullable=False)
    row_key = Column(String(64), nullable=False)
    day = Column(Date, nullable=False)
    clock = Column(Time, nullable=True)
    direction = Column(String(3), nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    balance = Column(Numeric(14, 2), nullable=True)
    description = Column(String(500), nullable=False)
    status = Column(String(8), nullable=False, default="OPEN", server_default="OPEN")
    payment_receipt_id = Column(
        Integer, ForeignKey("payment_receipts.id", name="fk_bank_transactions_payment_receipt"), nullable=True)
    payment_voucher_id = Column(
        Integer, ForeignKey("payment_vouchers.id", name="fk_bank_transactions_payment_voucher"), nullable=True)
    journal_entry_id = Column(
        Integer, ForeignKey("journal_entries.id", name="fk_bank_transactions_journal_entry"), nullable=True)
    ignore_reason = Column(String(200), nullable=True)
    # True when the system matched it by itself; the page says so and it can be undone.
    matched_automatically = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    resolved_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_bank_transactions_resolved_by"),
                                 nullable=True)


class ApiKey(Base):
    """za1a00000001: lets another program (n8n) hand in chat orders, and nothing else.

    The key is shown once, when it is made. Only an HMAC of it is stored, so a copy of
    the database opens nothing, and a copy on another server (UAT) does not take it.
    """

    __tablename__ = "api_keys"
    __table_args__ = (UniqueConstraint("key_hash", name="uq_api_keys_key_hash"),)

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    key_hash = Column(String(64), nullable=False)
    last_characters = Column(String(4), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_api_keys_created_by"), nullable=False)
    last_used_at = Column(DateTime(timezone=True), nullable=True)


class ChatOrder(Base):
    """za1a00000001: what a customer asked for in a chat, before anyone has looked at it.

    Not a sales order: it holds no stock and no price. A person turns it into a draft
    sales order, or sets it aside.
    """

    __tablename__ = "chat_orders"
    __table_args__ = (
        # the same message sent again is the same order
        UniqueConstraint("channel", "message_id", name="uq_chat_orders_message"),
        UniqueConstraint("sales_order_id", name="uq_chat_orders_sales_order"),
        CheckConstraint("channel = 'LINE' OR channel = 'FACEBOOK' OR channel = 'OTHER'", name="ck_chat_orders_channel"),
        CheckConstraint("jsonb_typeof(lines) = 'array'", name="ck_chat_orders_lines_array"),
        CheckConstraint(
            "(status = 'NEW' AND sales_order_id IS NULL AND handled_at IS NULL AND handled_by_user_id IS NULL) OR "
            "(status = 'ORDERED' AND sales_order_id IS NOT NULL AND handled_at IS NOT NULL "
            "AND handled_by_user_id IS NOT NULL) OR "
            "(status = 'DISMISSED' AND sales_order_id IS NULL AND handled_at IS NOT NULL "
            "AND handled_by_user_id IS NOT NULL)",
            name="ck_chat_orders_status"),
        Index("ix_chat_orders_status_id", "status", "id"),
        Index("ix_chat_orders_sender", "channel", "sender_id"),
    )

    id = Column(Integer, primary_key=True)
    channel = Column(String(16), nullable=False)
    message_id = Column(String(200), nullable=False)
    source = Column(String(100), nullable=False)  # the name of the key it came in with
    sender_id = Column(String(100), nullable=True)  # who wrote it, as the chat app knows them
    sender_name = Column(String(255), nullable=True)
    line_name = Column(String(100), nullable=True)  # zi1a00000001: what LINE calls them, to find their chat by
    phone = Column(String(50), nullable=True)
    address = Column(String(500), nullable=True)
    note = Column(String(1000), nullable=True)  # zb1a00000001: "leave it with the guard"
    message = Column(Text, nullable=True)
    lines = Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"), default=list)
    status = Column(String(16), nullable=False, server_default="NEW", default="NEW")
    received_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id", name="fk_chat_orders_sales_order"), nullable=True)
    handled_at = Column(DateTime(timezone=True), nullable=True)
    handled_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_chat_orders_handled_by"), nullable=True)


class MessengerContact(Base):
    """zj1a00000001: a person who wrote to the shop's Facebook Page.

    ``user_id`` is the number Meta gives them for this Page only. Meta lets the shop write freely for
    24 hours after ``last_message_at``, when the person last wrote or pressed a button.
    """

    __tablename__ = "messenger_contacts"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_messenger_contacts_user_id"),
        CheckConstraint("user_id ~ '^[0-9]{1,32}$'", name="ck_messenger_contacts_user_id_format"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(String(32), nullable=False)
    name = Column(String(100), nullable=True)  # what Facebook calls them, where Meta tells
    last_message_at = Column(DateTime(timezone=True), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class PaymentNotice(Base):
    """zh1a00000001: a customer says they paid, with the slip. It proves nothing by itself.

    About one sales order, or about bills (``invoices``) of one customer. A person compares it with the
    money in the bank: bills are DONE only with a receipt, an order without an invoice yet gets its paid
    mark. The slip is kept like a :class:`DocumentAttachment`; one that is not REFUSED can't be used again.
    """

    __tablename__ = "payment_notices"
    __table_args__ = (
        CheckConstraint("num_nonnulls(sales_order_id, customer_id) = 1", name="ck_payment_notices_one_target"),
        CheckConstraint("amount > 0", name="ck_payment_notices_amount_positive"),
        CheckConstraint("content_type = 'application/pdf' OR content_type = 'image/jpeg'",
                        name="ck_payment_notices_content_type"),
        CheckConstraint("num_nonnulls(slip_bank, slip_reference) <> 1", name="ck_payment_notices_slip_complete"),
        CheckConstraint(
            "(status = 'WAITING' AND handled_at IS NULL AND handled_by_user_id IS NULL AND refuse_reason IS NULL "
            "AND payment_receipt_id IS NULL) OR "
            "(status = 'DONE' AND handled_at IS NOT NULL AND handled_by_user_id IS NOT NULL AND refuse_reason IS NULL "
            "AND (payment_receipt_id IS NOT NULL OR sales_order_id IS NOT NULL)) OR "
            "(status = 'REFUSED' AND handled_at IS NOT NULL AND handled_by_user_id IS NOT NULL "
            "AND refuse_reason IS NOT NULL AND payment_receipt_id IS NULL)",
            name="ck_payment_notices_status"),
        Index("uq_payment_notices_file", "sha256", unique=True, postgresql_where=text("status <> 'REFUSED'")),
        Index("uq_payment_notices_slip", "slip_bank", "slip_reference", unique=True,
              postgresql_where=text("status <> 'REFUSED' AND slip_reference IS NOT NULL")),
        Index("ix_payment_notices_status_id", "status", "id"),
        Index("ix_payment_notices_sales_order", "sales_order_id"),
        Index("ix_payment_notices_customer", "customer_id"),
    )

    id = Column(Integer, primary_key=True)
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id", name="fk_payment_notices_sales_order"), nullable=True)
    customer_id = Column(Integer, ForeignKey("customers.id", name="fk_payment_notices_customer"), nullable=True)
    line_user_id = Column(String(33), nullable=True)  # the LINE account that sent it, when it was signed in
    messenger_user_id = Column(String(32), nullable=True)  # zj1a00000001: or the Facebook account
    amount = Column(Numeric(14, 2), nullable=False)  # what the customer says they paid
    paid_on = Column(Date, nullable=False)
    status = Column(String(16), nullable=False, server_default="WAITING", default="WAITING")
    refuse_reason = Column(String(300), nullable=True)
    payment_receipt_id = Column(
        Integer, ForeignKey("payment_receipts.id", name="fk_payment_notices_receipt"), nullable=True)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(32), nullable=False)
    original_size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    content = deferred(Column(LargeBinary, nullable=False))
    slip_bank = Column(String(3), nullable=True)
    slip_reference = Column(String(99), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    handled_at = Column(DateTime(timezone=True), nullable=True)
    handled_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payment_notices_handled_by"), nullable=True)

    invoices = relationship("Invoice", secondary="payment_notice_invoices", order_by="Invoice.id")


class PaymentNoticeInvoice(Base):
    """The bills one payment notice is for."""

    __tablename__ = "payment_notice_invoices"
    __table_args__ = (Index("ix_payment_notice_invoices_invoice", "invoice_id"),)

    payment_notice_id = Column(
        Integer, ForeignKey("payment_notices.id", name="fk_payment_notice_invoices_notice"), primary_key=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_payment_notice_invoices_invoice"), primary_key=True)


class CounterSale(Base):
    """zc1a00000001: one sale at the counter, made in one step.

    The goods, the invoice and the money are in the documents it points to. Kept
    here is what those have no room for: who sold it, the cash handed over and
    the change, and the client's own id of the bill, so that a repeated request
    never sells twice.
    """

    __tablename__ = "counter_sales"
    __table_args__ = (
        UniqueConstraint("client_request_id", name="uq_counter_sales_client_request_id"),
        UniqueConstraint("sales_order_id", name="uq_counter_sales_sales_order"),
        UniqueConstraint("invoice_id", name="uq_counter_sales_invoice"),
        UniqueConstraint("payment_receipt_id", name="uq_counter_sales_payment_receipt"),
        CheckConstraint("amount_due > 0", name="ck_counter_sales_amount_due_positive"),
        CheckConstraint(
            "(cash_received IS NULL AND cash_change IS NULL) OR "
            "(cash_received IS NOT NULL AND cash_change IS NOT NULL AND cash_change >= 0 "
            "AND cash_received - cash_change = amount_due)",
            name="ck_counter_sales_cash"),
        CheckConstraint("bill_discount >= 0", name="ck_counter_sales_bill_discount_nonnegative"),
        Index("ix_counter_sales_sold_by_sold_at", "sold_by_user_id", "sold_at"),
        Index("ix_counter_sales_shift_id", "shift_id"),
    )

    id = Column(Integer, primary_key=True)
    client_request_id = Column(String(64), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    sales_order_id = Column(Integer, ForeignKey("sales_orders.id", name="fk_counter_sales_sales_order"), nullable=False)
    invoice_id = Column(Integer, ForeignKey("invoices.id", name="fk_counter_sales_invoice"), nullable=False)
    payment_receipt_id = Column(Integer, ForeignKey("payment_receipts.id", name="fk_counter_sales_payment_receipt"),
                                nullable=False)
    amount_due = Column(Numeric(14, 2), nullable=False)
    cash_received = Column(Numeric(14, 2), nullable=True)  # both empty unless paid in cash
    cash_change = Column(Numeric(14, 2), nullable=True)
    sold_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    sold_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_counter_sales_sold_by"), nullable=False)
    # ze1a00000001. No shift: a sale from before there were shifts.
    shift_id = Column(Integer, ForeignKey("counter_shifts.id", name="fk_counter_sales_shift"), nullable=True)
    # The discount on the whole bill, and how much of it is in the discount of each line (in line order).
    bill_discount = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    bill_discount_shares = Column(JSONB(none_as_null=True), nullable=True)
    discount_approved_by_user_id = Column(
        Integer, ForeignKey("users.id", name="fk_counter_sales_discount_approved_by"), nullable=True)


class CounterQuickProduct(Base):
    """zd1a00000001: a product the shop put on a button of the counter page, and its place there.

    No rows: the page shows what sold in the most orders lately.
    """

    __tablename__ = "counter_quick_products"

    product_id = Column(Integer, ForeignKey("products.id", name="fk_counter_quick_products_product"), primary_key=True,
                        autoincrement=False)
    position = Column(Integer, nullable=False)


class CounterShift(Base):
    """ze1a00000001: one person at the till, from the change put in the drawer to the count at the end.

    Sales, refunds and cash put in or taken out point to it. While it is open
    everything is added up from those. Closing keeps the figures of that moment,
    so a document voided later changes no count that was already signed off.
    """

    __tablename__ = "counter_shifts"
    __table_args__ = (
        CheckConstraint("opening_cash >= 0", name="ck_counter_shifts_opening_nonnegative"),
        CheckConstraint("counted_cash IS NULL OR counted_cash >= 0", name="ck_counter_shifts_counted_nonnegative"),
        CheckConstraint(
            "(closed_at IS NULL) = (closed_by_user_id IS NULL) AND (closed_at IS NULL) = (counted_cash IS NULL) "
            "AND (closed_at IS NULL) = (expected_cash IS NULL) AND (closed_at IS NULL) = (figures IS NULL)",
            name="ck_counter_shifts_closed_whole"),
        Index("uq_counter_shifts_open", "user_id", unique=True, postgresql_where=text("closed_at IS NULL")),
        Index("ix_counter_shifts_opened_at", "opened_at"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", name="fk_counter_shifts_user"), nullable=False)
    opened_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    opening_cash = Column(Numeric(14, 2), nullable=False)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    closed_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_counter_shifts_closed_by"), nullable=True)
    counted_cash = Column(Numeric(14, 2), nullable=True)
    expected_cash = Column(Numeric(14, 2), nullable=True)
    figures = Column(JSONB(none_as_null=True), nullable=True)
    note = Column(String(300), nullable=True)


class CounterCashMove(Base):
    """ze1a00000001: cash put in the drawer (above zero) or taken out of it (below), for no sale."""

    __tablename__ = "counter_cash_moves"
    __table_args__ = (
        UniqueConstraint("client_request_id", name="uq_counter_cash_moves_client_request_id"),
        CheckConstraint("amount <> 0", name="ck_counter_cash_moves_amount_not_zero"),
        Index("ix_counter_cash_moves_shift_id", "shift_id"),
    )

    id = Column(Integer, primary_key=True)
    client_request_id = Column(String(64), nullable=False)
    shift_id = Column(Integer, ForeignKey("counter_shifts.id", name="fk_counter_cash_moves_shift"), nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    reason = Column(String(200), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class CounterRefund(Base):
    """ze1a00000001: money given back at the counter for goods that came back.

    The goods are in the return receipt, what the invoice loses in the
    adjustment note; this is the money. The receipt of the sale stays as it is.
    An invoice counts as paid by its receipts less its refunds.
    """

    __tablename__ = "counter_refunds"
    __table_args__ = (
        UniqueConstraint("client_request_id", name="uq_counter_refunds_client_request_id"),
        UniqueConstraint("adjustment_note_id", name="uq_counter_refunds_adjustment_note"),
        UniqueConstraint("sales_return_receipt_id", name="uq_counter_refunds_return_receipt"),
        CheckConstraint("amount > 0", name="ck_counter_refunds_amount_positive"),
        CheckConstraint("method ~ '^(CASH|TRANSFER)$'", name="ck_counter_refunds_method"),
        Index("ix_counter_refunds_counter_sale_id", "counter_sale_id"),
        Index("ix_counter_refunds_shift_id", "shift_id"),
    )

    id = Column(Integer, primary_key=True)
    client_request_id = Column(String(64), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    counter_sale_id = Column(Integer, ForeignKey("counter_sales.id", name="fk_counter_refunds_sale"), nullable=False)
    sales_return_receipt_id = Column(
        Integer, ForeignKey("sales_return_receipts.id", name="fk_counter_refunds_return_receipt"), nullable=False)
    adjustment_note_id = Column(
        Integer, ForeignKey("adjustment_notes.id", name="fk_counter_refunds_adjustment_note"), nullable=False)
    shift_id = Column(Integer, ForeignKey("counter_shifts.id", name="fk_counter_refunds_shift"), nullable=False)
    method = Column(String(16), nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    refunded_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    refunded_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_counter_refunds_refunded_by"), nullable=False)
    approved_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_counter_refunds_approved_by"), nullable=False)


class CounterSettings(Base):
    """ze1a00000001: one row (id = 1). No row: a cashier gives no discount alone."""

    __tablename__ = "counter_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_counter_settings_single_row"),
        CheckConstraint("cashier_discount_percent >= 0 AND cashier_discount_percent <= 100",
                        name="ck_counter_settings_discount_range"),
    )

    id = Column(Integer, primary_key=True, autoincrement=False)
    cashier_discount_percent = Column(Numeric(5, 2), nullable=False)


class Employee(Base):
    """zk1a00000001: someone the shop pays each month: the owner, or an employee.

    Both go through the same pay runs. The shop is a sole proprietor's, so the owner is not employed by it:
    ``kind`` OWNER is posted as the owner's drawings instead of wages, with nothing withheld.
    """

    __tablename__ = "employees"
    __table_args__ = (
        UniqueConstraint("employee_code", name="uq_employees_employee_code"),
        UniqueConstraint("user_id", name="uq_employees_user"),
        CheckConstraint("kind = 'OWNER' OR kind = 'EMPLOYEE'", name="ck_employees_kind"),
        CheckConstraint("end_date IS NULL OR end_date >= start_date", name="ck_employees_dates"),
        CheckConstraint("national_id ~ '^[0-9]{13}$'", name="ck_employees_national_id_format"),
        # A sole proprietor is one person.
        Index("uq_employees_one_owner", "kind", unique=True, postgresql_where=text("kind = 'OWNER'")),
        Index("uq_employees_national_id", "national_id", unique=True,
              postgresql_where=text("national_id IS NOT NULL")),
    )

    id = Column(Integer, primary_key=True)
    employee_code = Column(String(20), nullable=False)
    kind = Column(String(16), nullable=False)
    title = Column(String(30), nullable=True)
    first_name = Column(String(100), nullable=False)
    last_name = Column(String(100), nullable=False)
    nickname = Column(String(50), nullable=True)
    national_id = Column(String(13), nullable=True)
    position = Column(String(100), nullable=True)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=True)  # the last day of work
    phone = Column(String(50), nullable=True)
    address = Column(Text, nullable=True)  # as printed, written from its parts
    address_parts = Column(JSONB, nullable=True)  # zm1a00000001
    bank_name = Column(String(100), nullable=True)
    bank_account_no = Column(String(30), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", name="fk_employees_user"), nullable=True)
    # zl1a00000001, employees only: insured under section 33, and what they told the shop on form L.Y.01
    sso_insured = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    tax_allowances = Column(JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb"))
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_employees_created_by"), nullable=False)

    rates = relationship("EmployeePayRate", order_by="EmployeePayRate.effective_from.desc()",
                         cascade="all, delete-orphan", passive_deletes=True)

    @property
    def full_name(self) -> str:
        return f"{self.title or ''}{self.first_name} {self.last_name}"


class EmployeePayRate(Base):
    """zk1a00000001: what someone earns from a month on. A raise is a new row, so earlier slips keep theirs."""

    __tablename__ = "employee_pay_rates"
    __table_args__ = (
        UniqueConstraint("employee_id", "effective_from", name="uq_employee_pay_rates_from"),
        CheckConstraint("pay_basis = 'MONTHLY' OR pay_basis = 'DAILY'", name="ck_employee_pay_rates_basis"),
        CheckConstraint("amount > 0", name="ck_employee_pay_rates_amount_positive"),
        CheckConstraint("EXTRACT(day FROM effective_from) = 1", name="ck_employee_pay_rates_first_of_month"),
    )

    id = Column(Integer, primary_key=True)
    employee_id = Column(Integer, ForeignKey("employees.id", name="fk_employee_pay_rates_employee",
                                             ondelete="CASCADE"), nullable=False)
    effective_from = Column(Date, nullable=False)
    pay_basis = Column(String(8), nullable=False)
    amount = Column(Numeric(14, 2), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_employee_pay_rates_created_by"),
                                nullable=False)


class PayRun(Base):
    """zk1a00000001: the pay of one month for one or more people (PAY-2027-0001).

    DRAFT (follows the register, can be deleted) -> CONFIRMED (numbered, amounts fixed, can be reopened)
    -> PAID (posted to the ledger, never changes) -> VOID. A CONFIRMED run can also be voided.
    """

    __tablename__ = "pay_runs"
    __table_args__ = (
        UniqueConstraint("run_number", name="uq_pay_runs_run_number"),
        CheckConstraint("status ~ '^(DRAFT|CONFIRMED|PAID|VOID)$'", name="ck_pay_runs_status"),
        CheckConstraint("status = 'DRAFT' OR run_number IS NOT NULL", name="ck_pay_runs_number_once_confirmed"),
        CheckConstraint("status <> 'PAID' OR (pay_date IS NOT NULL AND method IS NOT NULL AND paid_at IS NOT NULL)",
                        name="ck_pay_runs_paid_details"),
        CheckConstraint("status <> 'VOID' OR (voided_at IS NOT NULL AND void_reason IS NOT NULL)",
                        name="ck_pay_runs_void_details"),
        CheckConstraint("method ~ '^(CASH|TRANSFER|CHEQUE|OTHER)$'", name="ck_pay_runs_method"),
        CheckConstraint("EXTRACT(day FROM period_month) = 1", name="ck_pay_runs_first_of_month"),
        CheckConstraint("gross_total >= 0 AND net_total >= 0", name="ck_pay_runs_totals_nonnegative"),
        Index("ix_pay_runs_period_month", "period_month", "id"),
    )

    id = Column(Integer, primary_key=True)
    run_number = Column(String(20), nullable=True)
    status = Column(String(16), nullable=False, default="DRAFT", server_default="DRAFT")
    period_month = Column(Date, nullable=False)  # the first day of the month worked
    gross_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    net_total = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    planned_pay_date = Column(Date, nullable=False)  # zl1a00000001: decides the tax year of the withholding
    pay_date = Column(Date, nullable=True)
    method = Column(String(16), nullable=True)
    reference = Column(String(100), nullable=True)
    notes = Column(Text, nullable=True)
    seller_snapshot = Column(JSONB, nullable=True)
    void_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_pay_runs_created_by"), nullable=False)
    confirmed_at = Column(DateTime(timezone=True), nullable=True)
    confirmed_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_pay_runs_confirmed_by"), nullable=True)
    paid_at = Column(DateTime(timezone=True), nullable=True)
    paid_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_pay_runs_paid_by"), nullable=True)
    voided_at = Column(DateTime(timezone=True), nullable=True)
    voided_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_pay_runs_voided_by"), nullable=True)

    items = relationship("PayRunItem", order_by="PayRunItem.line_no", cascade="all, delete-orphan",
                         passive_deletes=True)


class PayRunItem(Base):
    """zk1a00000001: one person's pay in a run, and what their slip shows.

    The rate and the amounts are copied here. ``days``: days worked for a daily rate; for a monthly one,
    empty for the whole month, else days out of 30. ``employee_snapshot`` is filled when the run is confirmed.

    zl1a00000001: ``gross`` is ``base_pay`` and the earnings among ``extras`` (overtime, bonus ...); the
    deductions among them are ``other_deductions``. ``sso_employer`` is the shop's own share, on top of the pay.
    ``working`` is how the tax came about; ``tax_special`` is its part on overtime and bonus.
    """

    __tablename__ = "pay_run_items"
    __table_args__ = (
        UniqueConstraint("pay_run_id", "employee_id", name="uq_pay_run_items_run_employee"),
        UniqueConstraint("pay_run_id", "line_no", name="uq_pay_run_items_run_line"),
        CheckConstraint("kind = 'OWNER' OR kind = 'EMPLOYEE'", name="ck_pay_run_items_kind"),
        CheckConstraint("pay_basis = 'MONTHLY' OR pay_basis = 'DAILY'", name="ck_pay_run_items_basis"),
        CheckConstraint("days >= 0 AND days <= 31", name="ck_pay_run_items_days_range"),
        CheckConstraint("pay_basis = 'MONTHLY' OR days IS NOT NULL", name="ck_pay_run_items_daily_has_days"),
        CheckConstraint("gross >= 0 AND net >= 0 AND net <= gross", name="ck_pay_run_items_amounts"),
        CheckConstraint("net = gross - sso_employee - tax - other_deductions", name="ck_pay_run_items_net"),
        CheckConstraint("sso_employee >= 0 AND sso_employer >= 0 AND tax >= 0 AND other_deductions >= 0",
                        name="ck_pay_run_items_deductions_nonnegative"),
        Index("ix_pay_run_items_employee_id", "employee_id"),
        Index("ix_pay_run_items_pay_rate_id", "pay_rate_id"),
    )

    id = Column(Integer, primary_key=True)
    pay_run_id = Column(Integer, ForeignKey("pay_runs.id", name="fk_pay_run_items_run", ondelete="CASCADE"),
                        nullable=False)
    line_no = Column(SmallInteger, nullable=False)
    employee_id = Column(Integer, ForeignKey("employees.id", name="fk_pay_run_items_employee"), nullable=False)
    kind = Column(String(16), nullable=False)
    pay_rate_id = Column(Integer, ForeignKey("employee_pay_rates.id", name="fk_pay_run_items_rate"), nullable=False)
    pay_basis = Column(String(8), nullable=False)
    rate = Column(Numeric(14, 2), nullable=False)
    days = Column(Numeric(5, 2), nullable=True)
    base_pay = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    extras = Column(JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb"))
    gross = Column(Numeric(14, 2), nullable=False)
    sso_wage = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    sso_employee = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    sso_employer = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    tax = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    tax_special = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    other_deductions = Column(Numeric(14, 2), nullable=False, default=Decimal("0.00"), server_default=text("0"))
    net = Column(Numeric(14, 2), nullable=False)
    working = Column(JSONB, nullable=True)
    employee_snapshot = Column(JSONB, nullable=True)


class PayrollFiling(Base):
    """zm1a00000001: someone sent in a form about employees, or handed one their yearly certificate (CERT).

    ``period``: the first day of the month, or of the year for PND1A and CERT. The totals are those of that day, so
    a pay run voided or paid later shows. ``amount_total``: tax withheld, or both sides' social security.
    """

    __tablename__ = "payroll_filings"
    __table_args__ = (
        CheckConstraint("form ~ '^(PND1|SSO|PND1A|CERT)$'", name="ck_payroll_filings_form"),
        CheckConstraint("(form = 'CERT') = (employee_id IS NOT NULL)", name="ck_payroll_filings_employee"),
        CheckConstraint("EXTRACT(day FROM period) = 1", name="ck_payroll_filings_first_of_month"),
        UniqueConstraint("form", "period", "employee_id", name="uq_payroll_filings_once",
                         postgresql_nulls_not_distinct=True),
    )

    id = Column(Integer, primary_key=True)
    form = Column(String(8), nullable=False)
    period = Column(Date, nullable=False)
    employee_id = Column(Integer, ForeignKey("employees.id", name="fk_payroll_filings_employee"), nullable=True)
    submitted_on = Column(Date, nullable=False)
    reference = Column(String(100), nullable=True)
    headcount = Column(Integer, nullable=False)
    income_total = Column(Numeric(14, 2), nullable=False)
    amount_total = Column(Numeric(14, 2), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payroll_filings_created_by"), nullable=False)


class PayrollRuleSet(Base):
    """zl1a00000001: the social security or tax rates from a month on, where they come from, and who checked them.

    A change clears the check: employees can't be paid with rates nobody checked.
    """

    __tablename__ = "payroll_rule_sets"
    __table_args__ = (
        UniqueConstraint("kind", "effective_from", name="uq_payroll_rule_sets_kind_from"),
        CheckConstraint("kind = 'SSO' OR kind = 'TAX'", name="ck_payroll_rule_sets_kind"),
        CheckConstraint("EXTRACT(day FROM effective_from) = 1", name="ck_payroll_rule_sets_first_of_month"),
        CheckConstraint("(checked_at IS NULL) = (checked_by_name IS NULL)", name="ck_payroll_rule_sets_checked"),
    )

    id = Column(Integer, primary_key=True)
    kind = Column(String(8), nullable=False)
    effective_from = Column(Date, nullable=False)
    data = Column(JSONB, nullable=False)
    source = Column(Text, nullable=True)
    checked_by_name = Column(String(100), nullable=True)  # the person who looked them up, say the accountant
    checked_at = Column(DateTime(timezone=True), nullable=True)
    checked_by_user_id = Column(Integer, ForeignKey("users.id", name="fk_payroll_rule_sets_checked_by"), nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
