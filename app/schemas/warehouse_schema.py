from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


class WarehouseLocationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    location_code: str
    # warehouse_locations.location_name is a nullable column.
    location_name: str | None
    location_type: str | None
    is_active: bool
    # MAIN / DEFAULT, where sales, stock in and stock out work
    is_default: bool = False
    # products with something on hand here
    product_count: int = 0


class WarehouseResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    warehouse_code: str
    warehouse_name: str
    warehouse_type: str | None
    address: str | None = None
    is_active: bool
    is_default: bool = False
    locations: list[WarehouseLocationResponse] = []


def _code(value: str) -> str:
    """MAIN, SHOP-2, A-01-3: shown in capitals everywhere, without spaces."""
    code = value.strip().upper()
    if not code or any(c.isspace() for c in code):
        raise ValueError("Code can't be empty or contain spaces")
    if code.startswith("__"):
        raise ValueError("Codes that start with __ are reserved")
    return code


def _name(value: str) -> str:
    name = " ".join(value.split())
    if not name:
        raise ValueError("Name can't be empty")
    return name


def _optional(value: str | None) -> str | None:
    return (value or "").strip() or None


Code = Annotated[str, Field(max_length=50), AfterValidator(_code)]
Name = Annotated[str, Field(max_length=255), AfterValidator(_name)]


class WarehouseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    warehouse_code: Code
    warehouse_name: Name
    address: Annotated[str | None, Field(max_length=500), AfterValidator(_optional)] = None
    is_active: bool = True


class WarehouseLocationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    location_code: Code
    location_name: Annotated[str | None, Field(max_length=255), AfterValidator(_optional)] = None
    is_active: bool = True
