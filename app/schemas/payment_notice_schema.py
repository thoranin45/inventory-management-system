"""What a person decides about a payment a customer told the shop of."""
from datetime import date
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class LinkCode(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=40)


class NoticeMoneyIn(BaseModel):
    """The money is in the bank, for an order that has no invoice yet."""

    model_config = ConfigDict(extra="forbid")

    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    paid_on: date


class NoticeReceipt(BaseModel):
    """A receipt that was already recorded for the same money."""

    model_config = ConfigDict(extra="forbid")

    payment_receipt_id: int = Field(gt=0)


class NoticeRefused(BaseModel):
    """The customer reads the reason."""

    model_config = ConfigDict(extra="forbid")

    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
