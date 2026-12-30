from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.thai_address import AddressParts, AddressPartsOut, check_address_request
from app.schemas.company_profile_schema import normalize_branch_code, normalize_tax_id

# C1: a company (the default, and every customer created before C1) or a person.
CustomerType = Literal["JURISTIC", "INDIVIDUAL"]
CUSTOMER_TYPES: tuple[str, ...] = ("JURISTIC", "INDIVIDUAL")
BRANCH_FOR_COMPANIES = "A branch code is for companies only"


def _handle(value):
    """A LINE id or Facebook name as typed: trimmed, blank = none."""
    if value is None:
        return None
    value = " ".join(str(value).split())
    return value or None


class _CustomerAddresses(BaseModel):
    """UI pack 3b: each address as parts (preferred) or as one string (older clients)."""

    address_parts: AddressParts | None = None
    billing_address_parts: AddressParts | None = None

    @model_validator(mode="after")
    def _addresses(self):
        check_address_request(self, "address", 500)
        check_address_request(self, "billing_address", 1000)
        return self

    @field_validator("line_id", "facebook", mode="before", check_fields=False)
    @classmethod
    def _contact_handle(cls, value):
        return _handle(value)


class CustomerCreate(_CustomerAddresses):
    customer_name: str = Field(
        ...,
        min_length=1,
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

    # F0a: optional billing/tax data. Omitted fields keep the old behaviour.
    tax_id: str | None = Field(default=None, max_length=20)
    branch_code: str | None = Field(default=None, max_length=5)
    billing_address: str | None = Field(default=None, max_length=1000)
    credit_term_days: int | None = Field(default=None, ge=0, le=365)

    # C1: company or person, and contact handles typed by staff.
    customer_type: CustomerType = "JURISTIC"
    line_id: str | None = Field(default=None, max_length=100)
    facebook: str | None = Field(default=None, max_length=150)

    _tax_id = field_validator("tax_id")(normalize_tax_id)
    _branch_code = field_validator("branch_code")(normalize_branch_code)

    @model_validator(mode="after")
    def _person_has_no_branch(self):
        if self.customer_type == "INDIVIDUAL" and self.branch_code is not None:
            raise ValueError(BRANCH_FOR_COMPANIES)
        return self


class CustomerUpdate(_CustomerAddresses):
    customer_name: str | None = Field(
        default=None,
        min_length=1,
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

    # F0a: optional billing/tax data. Omitted fields keep the old behaviour.
    tax_id: str | None = Field(default=None, max_length=20)
    branch_code: str | None = Field(default=None, max_length=5)
    billing_address: str | None = Field(default=None, max_length=1000)
    credit_term_days: int | None = Field(default=None, ge=0, le=365)

    customer_type: CustomerType | None = None
    line_id: str | None = Field(default=None, max_length=100)
    facebook: str | None = Field(default=None, max_length=150)

    _tax_id = field_validator("tax_id")(normalize_tax_id)
    _branch_code = field_validator("branch_code")(normalize_branch_code)

    @model_validator(mode="after")
    def _person_has_no_branch(self):
        if self.customer_type == "INDIVIDUAL" and self.branch_code is not None:
            raise ValueError(BRANCH_FOR_COMPANIES)
        return self


class CustomerResponse(BaseModel):
    id: int
    customer_name: str
    phone: str | None = None
    email: EmailStr | None = None
    address: str | None = None
    tax_id: str | None = None
    branch_code: str | None = None
    billing_address: str | None = None
    credit_term_days: int | None = None
    address_parts: AddressPartsOut | None = None
    billing_address_parts: AddressPartsOut | None = None
    customer_type: CustomerType = "JURISTIC"
    line_id: str | None = None
    facebook: str | None = None
    # I2: whether a person linked LINE to this customer (the LINE user id itself
    # is never returned). NONE / LINKED / BLOCKED (they blocked the shop's OA).
    line_status: Literal["NONE", "LINKED", "BLOCKED"] | None = "NONE"
    messenger_status: Literal["NONE", "LINKED"] | None = "NONE"
    line_linked_at: datetime | None = None
    # The walk-in customer: many people under one name, so never linked to LINE.
    stands_for_everybody: bool = False
    # C1 (PDPA): True when contact details of a person were left out because
    # the viewer does not need them (warehouse staff; see customer_view).
    personal_data_hidden: bool = False

    model_config = ConfigDict(
        from_attributes=True,
    )


# Contact details of an individual customer that warehouse staff do not need.
# They still see the ship-to of each order they pack and ship.
PERSONAL_FIELDS = (
    "phone", "email", "address", "billing_address", "address_parts", "billing_address_parts",
    "tax_id", "line_id", "facebook", "line_status", "line_linked_at", "messenger_status",
)


def customer_view(customer, *, admin: bool) -> CustomerResponse:
    """The customer as this viewer may see it (PDPA: least data for the purpose)."""
    view = CustomerResponse.model_validate(customer)
    if admin or view.customer_type != "INDIVIDUAL":
        return view
    return view.model_copy(update={**{name: None for name in PERSONAL_FIELDS}, "personal_data_hidden": True})