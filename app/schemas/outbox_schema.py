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


# ---------------------------------------------------------------- I1: email

MAX_EMAIL_RECIPIENTS = 5
# A practical address check (the SMTP server has the last word): one @, no
# spaces, commas or angle brackets, and a dot in the domain.
_EMAIL_PATTERN = re.compile(r"^[^@\s,;<>\"']+@[^@\s,;<>\"']+\.[^@\s,;<>\"']+$")


def _check_addresses(values: list[str], field: str) -> list[str]:
    seen: list[str] = []
    for raw in values:
        value = raw.strip()
        if not value:
            continue
        if len(value) > 254 or not _EMAIL_PATTERN.match(value):
            raise ValueError(f"Not an email address: {value[:80]}")
        if value.lower() not in (v.lower() for v in seen):
            seen.append(value)
    if len(seen) > MAX_EMAIL_RECIPIENTS:
        raise ValueError(f"At most {MAX_EMAIL_RECIPIENTS} addresses in {field}")
    return seen


class DocumentEmailCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: str = Field(min_length=1, max_length=32)
    doc_id: int = Field(gt=0)
    to: list[str] = Field(min_length=1, max_length=20)
    cc: list[str] = Field(default_factory=list, max_length=20)
    subject: str = Field(min_length=1, max_length=200)
    message: str = Field(default="", max_length=4000)

    @field_validator("to")
    @classmethod
    def _to(cls, values: list[str]) -> list[str]:
        checked = _check_addresses(values, "To")
        if not checked:
            raise ValueError("Add at least one recipient")
        return checked

    @field_validator("cc")
    @classmethod
    def _cc(cls, values: list[str]) -> list[str]:
        return _check_addresses(values, "Cc")

    @field_validator("subject")
    @classmethod
    def _subject(cls, value: str) -> str:
        value = " ".join(value.split())  # one line: no header injection
        if not value:
            raise ValueError("A subject is required")
        return value


class TestEmailCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    to: str = Field(min_length=3, max_length=254)

    @field_validator("to")
    @classmethod
    def _to(cls, value: str) -> str:
        return _check_addresses([value], "To")[0]


class LineDocumentCreate(BaseModel):
    """I2: send one customer document through LINE (a link to its PDF)."""

    model_config = ConfigDict(extra="forbid")

    kind: str = Field(min_length=1, max_length=32)
    doc_id: int = Field(gt=0)
    # An optional line shown above the document details.
    note: str | None = Field(default=None, max_length=1000)

    @field_validator("note")
    @classmethod
    def _note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None
