"""Request bodies for /api/v1/gl: chart, fiscal years, everyday entries, posting, manual entries, closing."""
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.services.gl_posting_service import MAX_LINES

AccountType = Literal["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]


class GlAccountInput(BaseModel):
    """Create an account (POST)."""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., max_length=20, pattern=r"^\s*[0-9]{1,12}(-[0-9]{1,6})?\s*$")
    name_th: str = Field(..., min_length=1, max_length=200)
    name_en: str | None = Field(default=None, max_length=200)
    account_type: AccountType
    parent_id: int | None = Field(default=None, gt=0)
    is_group: bool = False
    is_money: bool = False
    description: str | None = Field(default=None, max_length=1000)

    @field_validator("code", "name_th", mode="after")
    @classmethod
    def _required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be blank")
        return value

    @field_validator("name_en", "description", mode="after")
    @classmethod
    def _optional_text(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


    @model_validator(mode="after")
    def _money_account(self):
        if self.is_money and (self.is_group or self.account_type != "ASSET"):
            raise ValueError("Only an asset account that is not a group can hold money")
        return self


class GlAccountUpdate(GlAccountInput):
    """Fully replace an account (PUT)."""

    is_active: bool
    is_money: bool


class ChartTemplateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template: Literal["thai_sme"]


class FiscalYearInput(BaseModel):
    """A fiscal year of ``months`` whole months (a company's first year may be shorter than 12)."""

    model_config = ConfigDict(extra="forbid")

    start_date: date
    months: int = Field(default=12, ge=1, le=12)
    name: str | None = Field(default=None, max_length=40)

    @field_validator("start_date", mode="after")
    @classmethod
    def _first_of_month(cls, value: date) -> date:
        if value.day != 1:
            raise ValueError("A fiscal year starts on the first day of a month")
        if not 2000 <= value.year <= 9998:
            raise ValueError("start_date year must be between 2000 and 9998")
        return value

    @field_validator("name", mode="after")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class QuickEntryInput(BaseModel):
    """One line of the everyday entries: what the money is for, and its account."""

    model_config = ConfigDict(extra="forbid")

    direction: Literal["PAY", "RECEIVE"]
    name_th: str = Field(..., min_length=1, max_length=200)
    name_en: str | None = Field(default=None, max_length=200)
    account_id: int = Field(..., gt=0)

    @field_validator("name_th", mode="after")
    @classmethod
    def _name_th(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be blank")
        return value

    @field_validator("name_en", mode="after")
    @classmethod
    def _name_en(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


# ---------------------------------------------------------------- GL1: posting documents

GlSourceType = Literal["INVOICE", "ADJUSTMENT_NOTE", "PAYMENT_RECEIPT", "COUNTER_REFUND", "GOODS_RECEIPT",
                       "SUPPLIER_BILL", "PAYMENT_VOUCHER", "PAY_RUN", "SHIPMENT", "SALES_RETURN", "STOCK_ADJUSTMENT", "STOCK_IN", "STOCK_OUT",
                       "OPENING_STOCK"]
JournalSourceType = Literal[GlSourceType, "MANUAL", "OPENING_BALANCE"]


class PostingRuleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    account_id: int = Field(..., gt=0)


class PostingSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    start_date: date | None = None

    @field_validator("start_date", mode="after")
    @classmethod
    def _year(cls, value: date | None) -> date | None:
        if value is not None and not 2000 <= value.year <= 9998:
            raise ValueError("start_date year must be between 2000 and 9998")
        return value


class PostingRunInput(BaseModel):
    """One step of catching up: send null first, then the returned ``started_at`` until nothing remains."""

    model_config = ConfigDict(extra="forbid")

    started_at: AwareDatetime | None = None


# ---------------------------------------------------------------- GL2: manual entries, opening balances, closing


def _ledger_year(value: date) -> date:
    if not 2000 <= value.year <= 9998:
        raise ValueError("the year must be between 2000 and 9998")
    return value


LedgerDate = Annotated[date, AfterValidator(_ledger_year)]
Amount = Annotated[Decimal, Field(ge=0, max_digits=14, decimal_places=2)]


class JournalLineInput(BaseModel):
    """One line: a debit or a credit (the posting service checks that it is one of them)."""

    model_config = ConfigDict(extra="forbid")

    account_id: int = Field(..., gt=0)
    debit: Amount = Decimal("0")
    credit: Amount = Decimal("0")
    description: str | None = Field(default=None, max_length=300)
    customer_id: int | None = Field(default=None, gt=0)
    supplier_id: int | None = Field(default=None, gt=0)

    @field_validator("supplier_id", mode="after")
    @classmethod
    def _one_party(cls, value: int | None, info) -> int | None:
        if value is not None and info.data.get("customer_id") is not None:
            raise ValueError("A line has a customer or a supplier, not both")
        return value


JournalLines = Annotated[list[JournalLineInput], Field(min_length=2, max_length=MAX_LINES)]


class ManualEntryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_date: LedgerDate
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    lines: JournalLines
    # The bank transaction this entry is for; both are saved together or not at all.
    bank_transaction_id: int | None = Field(default=None, gt=0)


class ReversalInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_date: LedgerDate
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class OpeningBalancesInput(BaseModel):
    """``replaces_entry_id``: the entry these balances replace, or null for the first ones."""

    model_config = ConfigDict(extra="forbid")

    replaces_entry_id: int | None = Field(..., gt=0)
    lines: JournalLines


class ReopenPeriodInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class MovePostingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_date: LedgerDate
