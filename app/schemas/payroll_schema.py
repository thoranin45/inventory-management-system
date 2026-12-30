"""Request bodies of /api/v1/payroll. Amounts of a pay run are never sent: the server works them out."""
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.schemas.company_profile_schema import normalize_tax_id

PayBasis = Literal["MONTHLY", "DAILY"]
Money = Annotated[Decimal, Field(ge=0, max_digits=14, decimal_places=2)]


def _text(limit: int):
    return Annotated[str, StringConstraints(strip_whitespace=True, max_length=limit)]


def first_of_month(value: date) -> date:
    if value.day != 1:
        raise ValueError("send the first day of the month")
    return value


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PayRateInput(_Body):
    """What someone earns from a month on: a whole month, or one day of work."""

    effective_from: date
    pay_basis: PayBasis
    amount: Decimal = Field(..., gt=0, max_digits=14, decimal_places=2)

    _month = field_validator("effective_from")(first_of_month)


class EmployeeInput(_Body):
    kind: Literal["OWNER", "EMPLOYEE"]
    title: _text(30) | None = None
    first_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    last_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    nickname: _text(50) | None = None
    national_id: _text(20) | None = None
    position: _text(100) | None = None
    start_date: date
    end_date: date | None = None
    phone: _text(50) | None = None
    address: _text(500) | None = None
    bank_name: _text(100) | None = None
    bank_account_no: Annotated[str, StringConstraints(strip_whitespace=True, max_length=30,
                                                      pattern=r"^[0-9 -]*$")] | None = None
    user_id: int | None = Field(default=None, gt=0)
    notes: _text(2000) | None = None

    @field_validator("national_id")
    @classmethod
    def _national_id(cls, value: str | None) -> str | None:
        try:
            return normalize_tax_id(value)
        except ValueError:
            raise ValueError("national_id must be a valid 13-digit Thai ID number") from None

    @field_validator("title", "nickname", "position", "phone", "address", "bank_name", "bank_account_no", "notes")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return value or None

    @model_validator(mode="after")
    def _dates(self):
        if self.end_date is not None and self.end_date < self.start_date:
            raise ValueError("The last day can't be before the first")
        return self


class EmployeeCreate(EmployeeInput):
    """The first rate counts from the month work starts."""

    pay_basis: PayBasis
    amount: Decimal = Field(..., gt=0, max_digits=14, decimal_places=2)


class PayRunCreate(_Body):
    period_month: date
    employee_ids: list[int] = Field(..., min_length=1, max_length=500)

    _month = field_validator("period_month")(first_of_month)

    @field_validator("employee_ids")
    @classmethod
    def _unique(cls, value: list[int]) -> list[int]:
        if len(value) != len(set(value)):
            raise ValueError("Each person can be in a pay run once")
        return value


class PayRunLineInput(_Body):
    """``days``: days worked (daily rate), or days out of 30 (monthly rate; empty = the whole month)."""

    employee_id: int = Field(..., gt=0)
    days: Decimal | None = Field(default=None, ge=0, le=31, max_digits=5, decimal_places=2)


class PayRunUpdate(_Body):
    """The people who stay in the draft, with their days."""

    items: list[PayRunLineInput] = Field(..., min_length=1, max_length=500)
    notes: _text(2000) | None = None

    @model_validator(mode="after")
    def _unique(self):
        ids = [item.employee_id for item in self.items]
        if len(ids) != len(set(ids)):
            raise ValueError("Each person can be in a pay run once")
        return self


class PayRunConfirm(_Body):
    """``expected_net_total``: the total the user was looking at."""

    expected_net_total: Money


class PayRunPay(_Body):
    pay_date: date
    method: Literal["CASH", "TRANSFER", "CHEQUE", "OTHER"]
    reference: _text(100) | None = None
    expected_net_total: Money
