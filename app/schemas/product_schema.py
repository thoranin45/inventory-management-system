from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    model_validator,
)

class ProductCreate(BaseModel):
    sku: str = Field(
        ...,
        min_length=1,
        max_length=50,
    )

    barcode: str | None = Field(
        default=None,
        min_length=1,
        max_length=100,
    )

    product_name: str = Field(
        ...,
        min_length=1,
        max_length=255,
    )

    price: Decimal = Field(
        ...,
        gt=0,
        max_digits=10,  # UAT U6: Numeric(10, 2) column; refuse, never round
        decimal_places=2,
    )

    stock_qty: Decimal = Field(
        default=Decimal("0"),
        ge=0,
        le=0,
    )

    category_id: int | None = None
    base_unit_id: int | None = None
    brand_id: int | None = None

    track_batch: bool = False
    track_expiry: bool = False
    sell_in_line: bool = False

    @model_validator(mode="after")
    def validate_tracking(self):
        if self.track_expiry and not self.track_batch:
            raise ValueError(
                "track_expiry requires track_batch=True"
            )

        return self


class ProductUpdate(BaseModel):
    @model_validator(mode="before")
    @classmethod
    def reject_stock_update(cls, values):
        if isinstance(values, dict) and "stock_qty" in values:
            raise ValueError("stock_qty is read-only; use audited stock operations")
        return values

    sku: str | None = Field(
        default=None,
        min_length=1,
        max_length=50,
    )

    barcode: str | None = Field(
        default=None,
        min_length=1,
        max_length=100,
    )

    product_name: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
    )

    price: Decimal | None = Field(
        default=None,
        gt=0,
        max_digits=10,  # UAT U6: Numeric(10, 2) column; refuse, never round
        decimal_places=2,
    )

    stock_qty: Decimal | None = Field(
        default=None,
        ge=0,
    )

    category_id: int | None = None
    base_unit_id: int | None = None
    brand_id: int | None = None

    track_batch: bool | None = None
    track_expiry: bool | None = None
    sell_in_line: bool = False  # only a value that is sent is saved


class ProductUnitInput(BaseModel):
    """1 of this unit = ``factor`` of the unit the stock is counted in."""

    model_config = ConfigDict(extra="forbid")

    unit_id: int = Field(..., gt=0)
    factor: Decimal = Field(..., gt=0, max_digits=9, decimal_places=3)
    # price of one of this unit; without it, the product's price x factor
    sale_price: Decimal | None = Field(default=None, gt=0, max_digits=10, decimal_places=2)
    barcode: str | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def _bigger(self):
        if self.factor == 1:
            raise ValueError("A bigger unit can't hold exactly 1")
        return self


class ProductUnitsInput(BaseModel):
    """Every bigger unit of a product; a unit that is left out is removed."""

    model_config = ConfigDict(extra="forbid")

    units: list[ProductUnitInput] = Field(..., max_length=10)

    @model_validator(mode="after")
    def _once(self):
        for values, what in (([u.unit_id for u in self.units], "unit"),
                             ([u.barcode for u in self.units if u.barcode], "barcode")):
            if len(values) != len(set(values)):
                raise ValueError(f"Each {what} can appear only once")
        return self


class ProductUnitResponse(BaseModel):
    unit_id: int
    unit_name: str
    factor: Decimal
    sale_price: Decimal | None = None
    barcode: str | None = None


class LineUnitInput(BaseModel):
    """The unit a document line is written in. ``quantity`` is in the base unit all the same."""

    unit_id: int | None = Field(default=None, gt=0)
    # how many base units the client counted for one; refused when the product says otherwise
    unit_factor: Decimal | None = Field(default=None, gt=0, max_digits=12, decimal_places=3)

    @model_validator(mode="after")
    def _factor_goes_with_unit(self):
        if self.unit_id is not None and self.unit_factor is None:
            raise ValueError("unit_factor is required with unit_id")
        if self.unit_id is None and self.unit_factor not in (None, 1):
            raise ValueError("unit_id is required with unit_factor")
        return self


def one_line_per_unit(lines) -> None:
    """2 cartons and 3 bottles of one product are two lines; 2 cartons and 1 carton are one."""
    keys = [(line.product_id, line.unit_factor or 1) for line in lines]
    if len(keys) != len(set(keys)):
        raise ValueError("The same product is on two lines in the same unit")


class LineUnitResponse(BaseModel):
    unit_id: int | None = None
    unit_name: str | None = None
    unit_factor: Decimal = Decimal("1.000")
    base_unit_name: str | None = None


class ProductResponse(BaseModel):
    id: int
    sku: str
    barcode: str | None = None
    product_name: str
    price: Decimal
    stock_qty: Decimal
    category_id: int | None = None
    base_unit_id: int | None = None
    unit_name: str | None = None
    units: list[ProductUnitResponse] = []
    brand_id: int | None = None
    brand_name: str | None = None
    image_url: str | None = None
    is_active: bool
    created_at: datetime | None = None
    track_batch: bool = False
    track_expiry: bool = False
    sell_in_line: bool = False
    model_config = ConfigDict(
        from_attributes=True,
    )
