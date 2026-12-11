from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.thai_address import AddressParts, AddressPartsOut, check_address_request
from app.schemas.company_profile_schema import normalize_branch_code, normalize_tax_id


class _SupplierAddress(BaseModel):
    """UI pack 3b: the address as parts (preferred) or as one string (older clients)."""

    address_parts: AddressParts | None = None

    @model_validator(mode="after")
    def _address(self):
        check_address_request(self, "address", 500)
        return self


class SupplierCreate(_SupplierAddress):
    supplier_name: str = Field(
        ...,
        min_length=1,
        max_length=255,
    )

    contact_name: str | None = Field(
        default=None,
        max_length=255,
    )

    phone: str | None = Field(
        default=None,
        max_length=50,
    )

    email: EmailStr | None = None

    address: str | None = Field(
        default=None,
        max_length=500,
    )

    # F4b: optional tax data and credit term (days) for supplier bills.
    tax_id: str | None = Field(default=None, max_length=20)
    branch_code: str | None = Field(default=None, max_length=5)
    credit_term_days: int | None = Field(default=None, ge=0, le=365)

    _tax_id = field_validator("tax_id")(normalize_tax_id)
    _branch_code = field_validator("branch_code")(normalize_branch_code)


class SupplierUpdate(_SupplierAddress):
    supplier_name: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
    )

    contact_name: str | None = Field(
        default=None,
        max_length=255,
    )

    phone: str | None = Field(
        default=None,
        max_length=50,
    )

    email: EmailStr | None = None

    address: str | None = Field(
        default=None,
        max_length=500,
    )

    # F4b: optional tax data and credit term (days) for supplier bills.
    tax_id: str | None = Field(default=None, max_length=20)
    branch_code: str | None = Field(default=None, max_length=5)
    credit_term_days: int | None = Field(default=None, ge=0, le=365)

    _tax_id = field_validator("tax_id")(normalize_tax_id)
    _branch_code = field_validator("branch_code")(normalize_branch_code)


class SupplierResponse(BaseModel):
    id: int
    supplier_name: str
    contact_name: str | None = None
    phone: str | None = None
    email: EmailStr | None = None
    address: str | None = None
    tax_id: str | None = None
    branch_code: str | None = None
    credit_term_days: int | None = None
    address_parts: AddressPartsOut | None = None

    model_config = ConfigDict(
        from_attributes=True,
    )