from decimal import Decimal
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.core.thai_address import AddressParts, checked_length
from app.schemas.product_schema import LineUnitInput

# C1: where an order came from. DIRECT is the default and every order made before C1.
SalesChannel = Literal["DIRECT", "STORE", "PHONE", "LINE", "FACEBOOK", "OTHER"]
SALES_CHANNELS: tuple[str, ...] = ("DIRECT", "STORE", "PHONE", "LINE", "FACEBOOK", "OTHER")


class ShipTo(BaseModel):
    """C1: who and where one order ships to (a snapshot on the order)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    address_parts: AddressParts | None = None
    note: str | None = Field(default=None, max_length=300)

    @field_validator("name", "phone", "note", mode="before")
    @classmethod
    def _trim(cls, value):
        if value is None:
            return None
        value = str(value).strip()
        return value or None

    @model_validator(mode="after")
    def _printed_length(self):
        checked_length("address", self.address_parts, 500)
        return self


class SalesOrderItemCreate(LineUnitInput):
    product_id: int = Field(
        ...,
        gt=0,
    )

    quantity: Decimal = Field(
        ...,
        gt=0,
        max_digits=18,
        decimal_places=3,
    )

    unit_price: Decimal = Field(
        ...,
        gt=0,
        decimal_places=2,
    )


class SalesOrderCreate(BaseModel):
    customer_id: int = Field(
        ...,
        gt=0,
    )

    items: list[SalesOrderItemCreate] = Field(
        ...,
        min_length=1,
    )

    # C1: omitted -> DIRECT, and the ship-to is copied from the customer.
    sales_channel: SalesChannel = "DIRECT"
    ship_to: ShipTo | None = None

    @model_validator(mode="after")
    def validate_unique_products(self):
        product_ids = [
            item.product_id
            for item in self.items
        ]

        if len(product_ids) != len(set(product_ids)):
            raise ValueError(
                "Duplicate product_id is not allowed"
            )

        return self
class FulfillmentQuantity(BaseModel):
    allocation_id: int = Field(gt=0)
    quantity: Decimal = Field(ge=0, max_digits=18, decimal_places=3, allow_inf_nan=False)


class CompleteFulfillment(BaseModel):
    allocations: list[FulfillmentQuantity] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_allocations(self):
        ids = [line.allocation_id for line in self.allocations]
        if len(ids) != len(set(ids)):
            raise ValueError("Duplicate allocation_id is not allowed")
        return self


class FulfillmentScan(BaseModel):
    """One count: a scanned barcode, or a quantity typed for one allocation.

    A typed count has no barcode, so it must name the allocation. It is the only
    way to count a product that has no barcode.
    """

    barcode: str | None = Field(default=None, min_length=1, max_length=100)
    quantity: Decimal = Field(default=Decimal("1"), gt=0, max_digits=18, decimal_places=3, allow_inf_nan=False)
    allocation_id: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def names_what_was_counted(self):
        if self.barcode is None and self.allocation_id is None:
            raise ValueError("barcode or allocation_id is required")
        return self


class FulfillmentUndo(BaseModel):
    """Reverse one unit (or a chosen quantity) of pick/pack scan progress.

    Counter-only: pick/pack progress never touches stock balances, so undo
    never does either. Quantity scale matches the scan endpoints.
    """

    allocation_id: int = Field(gt=0)
    quantity: Decimal = Field(default=Decimal("1"), gt=0, max_digits=18, decimal_places=3, allow_inf_nan=False)
