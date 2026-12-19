import re
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.thai_address import AddressParts, AddressPartsOut, check_address_request
from app.services.promptpay import normalize_promptpay_id


_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")


def thai_tax_id_is_valid(value: str) -> bool:
    """13 ASCII digits with the Revenue Department / national ID check digit."""
    if not re.fullmatch(r"[0-9]{13}", value):
        return False
    total = sum(int(digit) * (13 - index) for index, digit in enumerate(value[:12]))
    return (11 - total % 11) % 10 == int(value[12])


def normalize_tax_id(value: str | None) -> str | None:
    """Blank -> None; otherwise digits only (spaces/dashes removed), checksum-validated."""
    if value is None:
        return None
    digits = value.translate(_THAI_DIGITS).replace("-", "").replace(" ", "")
    if digits == "":
        return None
    if not thai_tax_id_is_valid(digits):
        raise ValueError("tax_id must be a valid 13-digit Thai tax ID")
    return digits


def normalize_branch_code(value: str | None) -> str | None:
    """Blank -> None; otherwise exactly 5 digits (00000 = head office)."""
    if value is None:
        return None
    code = value.strip().translate(_THAI_DIGITS)
    if code == "":
        return None
    if not re.fullmatch(r"[0-9]{5}", code):
        raise ValueError("branch_code must be 5 digits (00000 = head office)")
    return code


class CompanyProfileUpdate(BaseModel):
    """Full replacement of the company profile (PUT)."""

    model_config = ConfigDict(extra="forbid")

    legal_name_th: str | None = Field(default=None, max_length=255)
    legal_name_en: str | None = Field(default=None, max_length=255)
    tax_id: str | None = Field(default=None, max_length=20)
    branch_code: str | None = Field(default=None, max_length=5)
    address_th: str | None = Field(default=None, max_length=1000)
    address_en: str | None = Field(default=None, max_length=1000)
    phone: str | None = Field(default=None, max_length=50)
    email: EmailStr | None = None
    vat_registered: bool = False
    vat_rate: Decimal = Field(default=Decimal("7.00"), ge=0, le=100, max_digits=5, decimal_places=2)
    prices_include_vat: bool = False
    default_credit_days: int = Field(default=30, ge=0, le=365)
    # I3: the id the company's bank account is registered with on PromptPay
    # (13-digit tax id, or a 10-digit mobile). Blank = no payment QR on documents.
    promptpay_id: str | None = Field(default=None, max_length=20)
    # UI pack 3b: each address as parts (preferred) or as one string (older
    # clients). Thai parts print the Thai way, English parts comma-separated.
    address_th_parts: AddressParts | None = None
    address_en_parts: AddressParts | None = None

    _tax_id = field_validator("tax_id")(normalize_tax_id)
    _branch_code = field_validator("branch_code")(normalize_branch_code)
    _promptpay_id = field_validator("promptpay_id")(normalize_promptpay_id)

    @model_validator(mode="after")
    def _addresses(self):
        check_address_request(self, "address_th", 1000, "th")
        check_address_request(self, "address_en", 1000, "en")
        return self


class CompanyLogoInfo(BaseModel):
    """What the screen needs to show the stored logo (the bytes come from GET /company-profile/logo)."""

    width: int
    height: int
    byte_size: int
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CompanyProfileResponse(BaseModel):
    legal_name_th: str | None = None
    legal_name_en: str | None = None
    tax_id: str | None = None
    branch_code: str | None = None
    address_th: str | None = None
    address_en: str | None = None
    phone: str | None = None
    email: str | None = None
    vat_registered: bool = False
    vat_rate: Decimal = Decimal("7.00")
    prices_include_vat: bool = False
    default_credit_days: int = 30
    promptpay_id: str | None = None
    updated_at: datetime | None = None
    address_th_parts: AddressPartsOut | None = None
    address_en_parts: AddressPartsOut | None = None
    logo: CompanyLogoInfo | None = None

    model_config = ConfigDict(from_attributes=True)


class PromptPayCheckResponse(BaseModel):
    """I3: a 1-baht QR for the saved PromptPay id, so an admin can scan it with a
    banking app and see whose account it is before customers pay to it."""

    promptpay_id: str
    promptpay_id_display: str
    payee: str | None = None
    amount: Decimal
    payload: str
    # One string per row, "1" = dark module; no quiet zone.
    modules: list[str]
