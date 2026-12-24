"""One sale at the counter: what is in the basket and how it is paid. Never a price: the server has those."""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.product_schema import LineUnitInput, one_line_per_unit

MAX_LINES = 100
MAX_QUICK = 24


class CounterSaleLine(LineUnitInput):
    model_config = ConfigDict(extra="forbid")

    product_id: int = Field(gt=0)
    quantity: Decimal = Field(gt=0, max_digits=18, decimal_places=3, allow_inf_nan=False,
                              description="In the base unit, whatever unit the line is sold in")


class CounterSaleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$",
                                   description="One id per bill. The same id again never sells a second time")
    customer_id: int | None = Field(default=None, gt=0, description="Nobody: the walk-in customer")
    items: list[CounterSaleLine] = Field(min_length=1, max_length=MAX_LINES)
    expected_total: Decimal = Field(gt=0, max_digits=10, decimal_places=2, allow_inf_nan=False,
                                    description="What the screen asked the customer for, VAT included")
    payment_method: Literal["CASH", "TRANSFER"]
    cash_received: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)

    @model_validator(mode="after")
    def _makes_sense(self):
        one_line_per_unit(self.items)
        if (self.payment_method == "CASH") != (self.cash_received is not None):
            raise ValueError("cash_received goes with CASH, and only with CASH")
        if self.cash_received is not None and self.cash_received < self.expected_total:
            raise ValueError("The cash received is less than the total")
        return self


class QuickProductsInput(BaseModel):
    """The product buttons of the counter page, in order. None: what sells most, by itself."""
    model_config = ConfigDict(extra="forbid")

    product_ids: list[Annotated[int, Field(gt=0)]] = Field(max_length=MAX_QUICK)

    @field_validator("product_ids")
    @classmethod
    def _once_each(cls, ids: list[int]) -> list[int]:
        if len(set(ids)) != len(ids):
            raise ValueError("A product can be on one button only")
        return ids
