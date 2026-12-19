"""I0: request bodies for /api/v1/integrations (admin only)."""
import re
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.outbox_service import EVENT_TYPES

_URL_PATTERN = re.compile(r"^https?://[^/?#@\s]+([/?#]\S*)?$")


def _check_url(value: str) -> str:
    value = value.strip()
    if len(value) > 500:
        raise ValueError("The address is longer than 500 characters")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("The address must start with http:// or https:// and name a host")
    if parts.username or parts.password or not _URL_PATTERN.match(value):
        raise ValueError("The address may not contain spaces or a user name / password")
    return value


def _check_events(values: list[str]) -> list[str]:
    unknown = sorted(set(values) - set(EVENT_TYPES))
    if unknown:
        raise ValueError(f"Unknown event: {', '.join(unknown)}")
    # Keep the catalogue order, drop duplicates.
    return [event for event in EVENT_TYPES if event in values]


def _check_name(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("A name is required")
    return value


class WebhookCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., max_length=100)
    url: str = Field(..., max_length=600)
    event_types: list[str] = Field(..., min_length=1, max_length=len(EVENT_TYPES) * 2)

    @field_validator("name")
    @classmethod
    def _name(cls, value):
        return _check_name(value)

    @field_validator("url")
    @classmethod
    def _url(cls, value):
        return _check_url(value)

    @field_validator("event_types")
    @classmethod
    def _events(cls, value):
        return _check_events(value)


class WebhookUpdate(BaseModel):
    """PATCH: only the fields sent change. Turning a webhook off cancels what it still had queued."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=100)
    url: str | None = Field(default=None, max_length=600)
    event_types: list[str] | None = Field(default=None, min_length=1, max_length=len(EVENT_TYPES) * 2)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, value):
        return None if value is None else _check_name(value)

    @field_validator("url")
    @classmethod
    def _url(cls, value):
        return None if value is None else _check_url(value)

    @field_validator("event_types")
    @classmethod
    def _events(cls, value):
        return None if value is None else _check_events(value)
