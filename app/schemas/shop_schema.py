"""The page customers order on, opened from the shop's chat in LINE or Messenger. No sign-in."""
import re
from decimal import Decimal
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from app.schemas.chat_order_schema import Text, _clean

Words = Annotated[str, BeforeValidator(_clean)]


class ShopOrderLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_id: int = Field(gt=0, le=2_147_483_647)
    unit_id: int | None = Field(default=None, gt=0, le=2_147_483_647, description="A pack or carton; without it, the product's own unit")
    quantity: Decimal = Field(gt=0, max_digits=9, decimal_places=3, allow_inf_nan=False, description="In that unit")
    unit_price: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False,
                                description="The price the customer saw. Refused when it is another one by now")


class ShopOrderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_key: UUID = Field(description="Made once per order by the page. The same key again makes no second order")
    name: Words = Field(max_length=255)
    phone: Words = Field(max_length=50)
    pickup: bool = False
    address: Text = Field(default=None, max_length=500)
    note: Text = Field(default=None, max_length=500)
    lines: list[ShopOrderLine] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def _can_be_delivered(self):
        if not 9 <= len(re.sub(r"\D", "", self.phone)) <= 15:
            raise ValueError("Enter a phone number")
        if self.pickup:
            self.address = None
        elif self.address is None:
            raise ValueError("Enter an address, or choose pickup")
        keys = [(line.product_id, line.unit_id) for line in self.lines]
        if len(keys) != len(set(keys)):
            raise ValueError("The same product is on two lines in the same unit")
        return self


class MessengerOpen(BaseModel):
    """The address of a person's own button in Messenger."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=300)


class LineLoginFinish(BaseModel):
    """What LINE sent the browser back with."""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=500)
    state: str = Field(min_length=1, max_length=300)
