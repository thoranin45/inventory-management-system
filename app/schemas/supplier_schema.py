from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.schemas.company_profile_schema import normalize_branch_code, normalize_tax_id


class SupplierCreate(BaseModel):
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


class SupplierUpdate(BaseModel):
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

    model_config = ConfigDict(
        from_attributes=True,
    )