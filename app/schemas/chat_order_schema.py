"""Orders written in a chat (LINE, Facebook), handed in by another program such as n8n."""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

ChatChannel = Literal["LINE", "FACEBOOK", "OTHER"]


def _clean(value):
    """Trimmed; blank is nothing. PostgreSQL text can't hold the character NUL."""
    return (value.replace("\x00", "").strip() or None) if isinstance(value, str) else value


Text = Annotated[str | None, BeforeValidator(_clean)]


class ChatOrderLine(BaseModel):
    """One thing the customer asked for, as far as the sender could read it."""

    model_config = ConfigDict(extra="forbid")

    text: Annotated[str, BeforeValidator(_clean)] = Field(max_length=300)
    quantity: Decimal | None = Field(default=None, gt=0, max_digits=18, decimal_places=3, allow_inf_nan=False)
    unit: Text = Field(default=None, max_length=50)
    code: Text = Field(default=None, max_length=100, description="SKU or bar code, when it is known")


class ChatOrderReceive(BaseModel):
    model_config = ConfigDict(extra="forbid")

    channel: ChatChannel
    message_id: Annotated[str, BeforeValidator(_clean)] = Field(
        max_length=200, description="The chat app's own id of the message. The same id again changes nothing")
    sender_id: Text = Field(default=None, max_length=100)
    sender_name: Text = Field(default=None, max_length=255)
    phone: Text = Field(default=None, max_length=50)
    address: Text = Field(default=None, max_length=500)
    note: Text = Field(default=None, max_length=1000, description="What the customer adds, such as where to leave the parcel")
    message: Text = Field(default=None, max_length=4000)
    lines: list[ChatOrderLine] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _says_something(self):
        if self.message is None and not self.lines:
            raise ValueError("Send the message, the lines, or both")
        return self


class ApiKeyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, BeforeValidator(_clean)] = Field(max_length=100)


class ShortLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    position: int = Field(ge=0, lt=50, description="Which line of the chat order, from 0")
    left: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=3, allow_inf_nan=False,
                                 description="How many the shop has, in the unit of the line. Empty: not enough, 0: none")


class ShortStock(BaseModel):
    """What to ask the customer about in LINE."""

    model_config = ConfigDict(extra="forbid")

    lines: list[ShortLine] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def _each_once(self):
        if len({line.position for line in self.lines}) != len(self.lines):
            raise ValueError("Each line only once")
        return self
