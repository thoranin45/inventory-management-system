"""I6: request bodies for /api/v1/bank."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Column = Annotated[int, Field(ge=0, lt=40)]


class BankAccountInput(BaseModel):
    """Add an account (POST) or fully replace it (PUT). Only the last digits of the number are kept."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    number_tail: str | None = Field(default=None, pattern=r"^[0-9]{3,4}$")
    gl_account_id: int | None = Field(default=None, gt=0)
    is_active: bool = True


class LayoutInput(BaseModel):
    """Which row holds the column names (1 = first) and which column (0 = first) holds what."""

    model_config = ConfigDict(extra="forbid")

    header_row: int = Field(..., ge=1, le=60)
    date: Column
    time: Column | None = None
    money_in: Column | None = None
    money_out: Column | None = None
    amount: Column | None = None
    side: Column | None = None
    balance: Column | None = None
    description: list[Column] = Field(default_factory=list, max_length=8)


class MatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["RECEIPT", "VOUCHER", "ENTRY"]
    id: int = Field(..., gt=0)


class IgnoreInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
