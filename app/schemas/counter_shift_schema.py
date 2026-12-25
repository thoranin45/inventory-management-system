"""Shifts at the counter: the change put in the drawer, cash in and out, and the count at the end."""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Cash = Annotated[Decimal, Field(ge=0, max_digits=10, decimal_places=2, allow_inf_nan=False)]
RequestId = Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]


class ShiftOpenInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    opening_cash: Cash


class CashMoveInput(BaseModel):
    """Cash that is no sale: change brought from the safe, ice paid from the drawer."""
    model_config = ConfigDict(extra="forbid")

    client_request_id: RequestId
    direction: Literal["IN", "OUT"]
    amount: Decimal = Field(gt=0, max_digits=10, decimal_places=2, allow_inf_nan=False)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class ShiftCloseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    counted_cash: Cash
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None
