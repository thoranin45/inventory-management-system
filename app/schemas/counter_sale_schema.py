"""One sale at the counter: what is in the basket and how it is paid. Never a price: the server has those."""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.schemas.counter_shift_schema import Cash, RequestId
from app.schemas.product_schema import LineUnitInput, one_line_per_unit

MAX_LINES = 100
MAX_QUICK = 24

Quantity = Annotated[Decimal, Field(gt=0, max_digits=18, decimal_places=3, allow_inf_nan=False)]
Asked = Annotated[Decimal, Field(gt=0, max_digits=10, decimal_places=2, allow_inf_nan=False)]
Approval = Annotated[str, Field(max_length=2000)]


class CounterSaleLine(LineUnitInput):
    model_config = ConfigDict(extra="forbid")

    product_id: int = Field(gt=0)
    quantity: Quantity = Field(description="In the base unit, whatever unit the line is sold in")
    discount_amount: Cash = Field(default=Decimal("0"), description="Baht taken off this line")


class CounterSaleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: RequestId = Field(description="One id per bill. The same id again never sells a second time")
    customer_id: int | None = Field(default=None, gt=0, description="Nobody: the walk-in customer")
    items: list[CounterSaleLine] = Field(min_length=1, max_length=MAX_LINES)
    bill_discount: Cash = Field(default=Decimal("0"), description="Baht taken off the whole bill, after the lines")
    expected_total: Asked = Field(description="What the screen asked the customer for, VAT included")
    payment_method: Literal["CASH", "TRANSFER"]
    cash_received: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    approval: Approval | None = Field(default=None, description="An admin's yes to a discount above the limit")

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


class CounterSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cashier_discount_percent: Decimal = Field(ge=0, le=100, decimal_places=2, allow_inf_nan=False)


class ApprovalInput(BaseModel):
    """An admin says yes on the cashier's screen, to one bill or one refund."""
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=200)
    purpose: Literal["DISCOUNT", "REFUND"]
    client_request_id: RequestId
    sale_id: int | None = Field(default=None, gt=0)
    amount: Asked

    @model_validator(mode="after")
    def _of_a_sale(self):
        if (self.purpose == "REFUND") != (self.sale_id is not None):
            raise ValueError("sale_id goes with REFUND, and only with REFUND")
        return self


class RefundLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    invoice_item_id: int = Field(gt=0)
    quantity: Quantity = Field(description="In the base unit, whatever unit the line was sold in")


class RefundInput(BaseModel):
    """Goods that come back to the counter, and the money given back for them."""
    model_config = ConfigDict(extra="forbid")

    client_request_id: RequestId
    items: list[RefundLine] = Field(min_length=1, max_length=MAX_LINES)
    expected_amount: Asked = Field(description="What the screen says the customer gets")
    method: Literal["CASH", "TRANSFER"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    approval: Approval | None = None

    @model_validator(mode="after")
    def _once_each(self):
        if len({line.invoice_item_id for line in self.items}) != len(self.items):
            raise ValueError("A line of the bill can come back once in a refund")
        return self
