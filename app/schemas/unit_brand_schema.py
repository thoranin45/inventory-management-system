from typing import Annotated

from pydantic import BaseModel, StringConstraints


class NameInput(BaseModel):
    """A unit or a brand: both are only a name."""

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class NameRow(BaseModel):
    id: int
    name: str
    # Products that use it, deactivated ones included: it can be deleted at 0.
    product_count: int
