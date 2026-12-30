"""Request bodies of /api/v1/payroll. Amounts of a pay run are never sent: the server works them out."""
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.core.thai_address import AddressParts, checked_length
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


class TaxAllowances(_Body):
    """What an employee tells the shop on form L.Y.01; the personal allowance is always counted."""

    spouse: int = Field(default=0, ge=0, le=1)
    children: int = Field(default=0, ge=0, le=20)
    children_double: int = Field(default=0, ge=0, le=20)
    parents: int = Field(default=0, ge=0, le=4)
    disabled: int = Field(default=0, ge=0, le=20)
    other_amount: Money = Decimal("0.00")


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
    address_parts: AddressParts | None = None
    bank_name: _text(100) | None = None
    bank_account_no: Annotated[str, StringConstraints(strip_whitespace=True, max_length=30,
                                                      pattern=r"^[0-9 -]*$")] | None = None
    user_id: int | None = Field(default=None, gt=0)
    sso_insured: bool = True
    tax_allowances: TaxAllowances = Field(default_factory=TaxAllowances)
    notes: _text(2000) | None = None

    @field_validator("national_id")
    @classmethod
    def _national_id(cls, value: str | None) -> str | None:
        try:
            return normalize_tax_id(value)
        except ValueError:
            raise ValueError("national_id must be a valid 13-digit Thai ID number") from None

    @field_validator("title", "nickname", "position", "phone", "bank_name", "bank_account_no", "notes")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return value or None

    @model_validator(mode="after")
    def _dates(self):
        if self.end_date is not None and self.end_date < self.start_date:
            raise ValueError("The last day can't be before the first")
        checked_length("address", self.address_parts, 1000, "th")
        return self


class EmployeeCreate(EmployeeInput):
    """The first rate counts from the month work starts."""

    pay_basis: PayBasis
    amount: Decimal = Field(..., gt=0, max_digits=14, decimal_places=2)


class PayRunCreate(_Body):
    period_month: date
    planned_pay_date: date | None = None
    employee_ids: list[int] = Field(..., min_length=1, max_length=500)

    _month = field_validator("period_month")(first_of_month)

    @field_validator("employee_ids")
    @classmethod
    def _unique(cls, value: list[int]) -> list[int]:
        if len(value) != len(set(value)):
            raise ValueError("Each person can be in a pay run once")
        return value


class ExtraInput(_Body):
    """Something beside the usual pay. The server works out overtime; the other kinds carry their amount.

    ALLOWANCE comes with the job (counts for social security); BONUS is every other extra. ADVANCE takes back
    money lent to the employee; DEDUCTION is held for someone else.
    """

    kind: Literal["OVERTIME", "ALLOWANCE", "BONUS", "ADVANCE", "DEDUCTION"]
    label: _text(100) | None = None
    hours: Decimal | None = Field(default=None, gt=0, le=400, max_digits=5, decimal_places=2)
    multiplier: Literal["1", "1.5", "2", "3"] | None = None
    amount: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)

    @model_validator(mode="after")
    def _parts(self):
        if self.kind == "OVERTIME":
            if self.hours is None or self.multiplier is None or self.amount is not None:
                raise ValueError("Overtime needs its hours and multiplier, and no amount")
        elif self.amount is None or self.hours is not None or self.multiplier is not None:
            raise ValueError("Enter the amount")
        return self


class PayRunLineInput(_Body):
    """``days``: days worked (daily rate), or days out of 30 (monthly rate; empty = the whole month)."""

    employee_id: int = Field(..., gt=0)
    days: Decimal | None = Field(default=None, ge=0, le=31, max_digits=5, decimal_places=2)
    extras: list[ExtraInput] = Field(default_factory=list, max_length=20)


class PayRunUpdate(_Body):
    """The people who stay in the draft, with their days."""

    items: list[PayRunLineInput] = Field(..., min_length=1, max_length=500)
    planned_pay_date: date | None = None  # empty: as it was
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


Percent = Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]


class SsoRules(_Body):
    rate: Percent
    min_base: Money
    max_base: Money

    @model_validator(mode="after")
    def _order(self):
        if self.min_base > self.max_base:
            raise ValueError("The lowest wage base can't be above the highest")
        return self


class TaxStep(_Body):
    over: Money
    percent: Percent


class TaxRules(_Body):
    expense_percent: Percent
    expense_max: Money
    personal: Money
    spouse: Money
    child: Money
    child_double: Money
    parent: Money
    disabled: Money
    brackets: list[TaxStep] = Field(..., min_length=1, max_length=20)

    @model_validator(mode="after")
    def _steps(self):
        starts = [step.over for step in self.brackets]
        if starts[0] != 0 or starts != sorted(set(starts)):
            raise ValueError("The first step starts at 0, and each one above the one before")
        return self


class RuleSetInput(_Body):
    """The rates from a month on: new, or the correction of those of the same month."""

    kind: Literal["SSO", "TAX"]
    effective_from: date
    sso: SsoRules | None = None
    tax: TaxRules | None = None
    source: _text(500) | None = None

    _month = field_validator("effective_from")(first_of_month)

    @model_validator(mode="after")
    def _one(self):
        if (self.sso is None) != (self.kind == "TAX") or (self.tax is None) != (self.kind == "SSO"):
            raise ValueError("Send the rates of this kind")
        return self


class RuleSetCheck(_Body):
    """Who looked the rates up, by name: the accountant, or whoever did."""

    checked_by_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class FilingInput(_Body):
    """Someone sent this form in, or handed over a certificate. ``expected_total``: the amount the page showed."""

    form: Literal["PND1", "SSO", "PND1A", "CERT"]
    period: date
    employee_id: int | None = Field(default=None, gt=0)
    submitted_on: date
    reference: _text(100) | None = None
    expected_total: Money

    _month = field_validator("period")(first_of_month)

    @model_validator(mode="after")
    def _whose(self):
        if (self.form == "CERT") != (self.employee_id is not None):
            raise ValueError("A certificate is one employee's, a form is everyone's")
        return self
