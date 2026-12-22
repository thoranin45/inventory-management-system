"""GL0-GL1: request bodies for /api/v1/gl (chart of accounts, fiscal years, posting)."""
from datetime import date
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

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


class GlAccountUpdate(GlAccountInput):
    """Fully replace an account (PUT)."""

    is_active: bool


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


# ---------------------------------------------------------------- GL1: posting documents

GlSourceType = Literal["INVOICE", "ADJUSTMENT_NOTE", "PAYMENT_RECEIPT", "GOODS_RECEIPT", "SUPPLIER_BILL",
                       "PAYMENT_VOUCHER", "SHIPMENT", "SALES_RETURN", "STOCK_ADJUSTMENT", "STOCK_IN", "STOCK_OUT",
                       "OPENING_STOCK"]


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
