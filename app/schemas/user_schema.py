import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


# A cashier sells at the counter and reaches nothing else (app/core/security.py).
Role = Literal["ADMIN", "WAREHOUSE", "CASHIER"]

# Go-live G2: usernames made in the app are lowercase ASCII, so a phone
# keyboard's automatic capital letter or a Thai keyboard layout can't create a
# name that later fails to match at sign-in. Older names are left as they are.
USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,49}$")
USERNAME_RULE = (
    "Username must be 3-50 characters: a-z, 0-9, dot, dash or underscore, "
    "starting with a letter or digit"
)

# Generous bound on request size only. The real rules (length, 72-byte bcrypt
# limit, not the username) live in app/core/password_policy.py.
def _password_field():
    return Field(min_length=1, max_length=1024, repr=False)


def _upper_role(value):
    # Preserve clients using the existing lowercase role spelling.
    return value.upper() if isinstance(value, str) else value


class UserRegister(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, repr=False)
    role: Role

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value):
        return _upper_role(value)

    @field_validator("password")
    @classmethod
    def validate_password_length(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Password must not exceed 72 UTF-8 bytes")
        return value


class UserLogin(BaseModel):
    username: str
    password: str = Field(repr=False)


class UserMe(BaseModel):
    """Frontend-safe view of the authenticated user. Never carries the
    password hash, token, or any other sensitive internal field."""

    id: int
    username: str | None = None
    role: str | None = None
    is_active: bool = True
    must_change_password: bool = False
    can_see_pay: bool = False


class PasswordChange(BaseModel):
    """Body of ``POST /auth/change-password``."""

    current_password: str = _password_field()
    new_password: str = _password_field()


class UserOut(BaseModel):
    """A user as the admin Users page sees it. No hash, no token version."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    role: str
    is_active: bool
    must_change_password: bool
    can_see_pay: bool = False
    password_changed_at: datetime | None = None

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value):
        if hasattr(value, "value"):
            value = value.value
        return _upper_role(value) or ""


class UserCreate(BaseModel):
    """Body of ``POST /users`` (Admin only)."""

    model_config = ConfigDict(extra="forbid")

    username: str
    password: str = _password_field()
    role: Role
    # A password typed by the admin is temporary unless the admin says not.
    must_change_password: bool = True

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value):
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        if not USERNAME_PATTERN.fullmatch(value):
            raise ValueError(USERNAME_RULE)
        return value

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value):
        return _upper_role(value)


class UserUpdate(BaseModel):
    """Body of ``PATCH /users/{id}`` (Admin only): role, status, may see pay."""

    model_config = ConfigDict(extra="forbid")

    role: Role | None = None
    is_active: bool | None = None
    can_see_pay: bool | None = None

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value):
        return _upper_role(value)

    @model_validator(mode="after")
    def require_a_change(self):
        if self.role is None and self.is_active is None and self.can_see_pay is None:
            raise ValueError("Nothing to update: send role, is_active or can_see_pay")
        return self


class PasswordReset(BaseModel):
    """Body of ``POST /users/{id}/reset-password`` (Admin only)."""

    model_config = ConfigDict(extra="forbid")

    new_password: str = _password_field()
    must_change_password: bool = True
