"""Application configuration with explicit environment semantics.

Three environments are recognised: ``development``, ``test`` and ``production``.
Only ``production`` applies the hardened validation gate (see
``_validate_production_safety``).  Development and test stay convenient and
never fail on placeholder values.

Secret values are never logged or echoed by this module.
"""
from __future__ import annotations

import re
from enum import Enum
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class AppEnv(str, Enum):
    development = "development"
    test = "test"
    production = "production"


# Secret values that must never reach a production deployment.
_PLACEHOLDER_SECRETS = {
    "example-secret-key",
    "change_me",
    "changeme",
    "secret",
    "secret_key",
    "your-secret-key",
    "test-secret-key",
    "github-actions-test-secret-key",
}

_PLACEHOLDER_FRAGMENTS = (
    "example",
    "change_me",
    "changeme",
    "placeholder",
    "your-domain",
    "your-secret",
    "dummy",
)

_MIN_PRODUCTION_SECRET_LENGTH = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
        case_sensitive=False,
    )

    # ---- Required infrastructure -------------------------------------------
    db_host: str
    db_port: int
    db_name: str
    db_user: str
    db_password: str = Field(repr=False)

    # Contains credentials; keep it out of reprs / logs.
    database_url: str = Field(repr=False)
    secret_key: str = Field(repr=False)

    # ---- Auth -------------------------------------------------------------
    # Production default is 12 hours; env-overridable.
    access_token_expire_minutes: int = 720

    # ---- Identity -------------------------------------------------------------
    app_name: str = "Inventory Management API"
    app_version: str = "1.0.0"
    env: str = "development"

    # ---- Business calendar --------------------------------------------------
    # Never rely on the process-local date: the deployment runs UTC while the
    # business is UTC+7.
    timezone: str = "Asia/Bangkok"
    near_expiry_days: int = 90

    # ---- Documents ------------------------------------------------------------
    # UI pack 3c: true only on the test system (UAT): every PDF then carries a
    # faint "ทดสอบ / TEST" watermark. Never set in production.
    pdf_test_watermark: bool = False

    # ---- Integrations (I0) ----------------------------------------------------
    # What the outbox dispatcher does with queued messages (webhooks; later
    # email and LINE):
    #   off      - nothing is dispatched; messages wait in the queue (default).
    #   simulate - each message is marked SIMULATED without any network call
    #              (UAT: never reach a real outside destination).
    #   live     - really send.
    outbound_mode: Literal["off", "simulate", "live"] = "off"
    outbox_poll_seconds: float = Field(default=5.0, gt=0)
    outbox_batch_size: int = Field(default=20, ge=1, le=200)
    outbox_max_attempts: int = Field(default=8, ge=1, le=20)
    webhook_timeout_seconds: float = Field(default=10.0, gt=0, le=60)

    # ---- Email (I1) -------------------------------------------------------
    # Documents are emailed through any SMTP server (Gmail / Google Workspace,
    # Microsoft 365, the hosting company's mail server, ...). Email is "set up"
    # when SMTP_HOST and EMAIL_FROM are both given. The password lives only in
    # the environment file, never in the database. OUTBOUND_MODE still decides
    # whether anything is really sent (``simulate`` builds the email, PDF
    # included, but never connects to the server).
    smtp_host: str | None = None
    smtp_port: int = Field(default=587, ge=1, le=65535)
    # starttls (port 587), ssl (port 465) or none (a local relay only).
    smtp_security: Literal["starttls", "ssl", "none"] = "starttls"
    smtp_username: str | None = None
    smtp_password: str | None = Field(default=None, repr=False)
    smtp_timeout_seconds: float = Field(default=20.0, gt=0, le=120)
    email_from: str | None = None
    email_from_name: str | None = None
    email_reply_to: str | None = None

    # ---- LINE Official Account (I2) -----------------------------------------
    # A Messaging API channel of the shop's LINE OA. LINE is "set up" when the
    # channel secret (checks that a webhook call really comes from LINE) and a
    # long-lived channel access token (sends messages) are both given. Both
    # live only in the environment file. OUTBOUND_MODE still decides whether
    # anything is really sent.
    line_channel_secret: str | None = Field(default=None, repr=False)
    line_channel_access_token: str | None = Field(default=None, repr=False)
    # The OA's basic id ("@" + letters/digits), for the add-friend link shown
    # with a link code. Optional.
    line_oa_basic_id: str | None = None
    # The address customers reach this system at (https://...): document links
    # sent through LINE and the webhook address shown to the admin are built
    # from it. Required to send documents through LINE.
    public_base_url: str | None = None
    # How long a document link sent through LINE keeps working.
    document_link_days: int = Field(default=14, ge=1, le=90)
    # How long a link code (customer sends it to the OA to link) keeps working.
    line_link_code_days: int = Field(default=7, ge=1, le=30)

    # The shop's LINE Login channel: tells which LINE account opened the order page. It must be under
    # the same provider as the Messaging API channel, or LINE gives the same person another user id.
    # Without both, the page works as before and nobody is asked to sign in.
    line_login_channel_id: str | None = None
    line_login_channel_secret: str | None = Field(default=None, repr=False)

    # ---- Facebook Messenger ---------------------------------------------------
    # The shop's Facebook Page, through a Meta app: the Page's number, the Page access token (sends
    # messages), the app secret (checks that a webhook call really comes from Meta) and a word of our
    # own that Meta repeats when the webhook is set up. All four, or none.
    messenger_page_id: str | None = None
    messenger_page_access_token: str | None = Field(default=None, repr=False)
    messenger_app_secret: str | None = Field(default=None, repr=False)
    messenger_verify_token: str | None = Field(default=None, repr=False)
    # On once Meta has approved the message templates (python -m app.messenger_setup). Without them the
    # shop can write only within 24 hours of what the customer last wrote or pressed.
    messenger_templates_approved: bool = False

    # ---- Observability ----------------------------------------------------
    log_level: str = "INFO"
    # ``json`` in production, ``text`` (human-readable) otherwise. ``auto``
    # resolves per environment.
    log_format: str = "auto"

    # ---- API surface -----------------------------------------------------
    # ``None`` -> docs are enabled outside production, disabled in production.
    docs_enabled: bool | None = None
    metrics_enabled: bool = False

    # ---- Uploads -------------------------------------------------------------
    max_upload_bytes: int = 5 * 1024 * 1024

    # ---- Rate limiting -------------------------------------------------------
    rate_limit_max_requests: int = 300
    rate_limit_window_seconds: int = 60
    # Stricter bucket for credential endpoints (brute-force protection).
    auth_rate_limit_max_requests: int = 5
    auth_rate_limit_window_seconds: int = 300
    # Failed sign-ins allowed per username, whatever address they come from
    # (app/core/login_guard.py).
    account_login_max_failures: int = Field(default=10, ge=1)
    account_login_window_seconds: int = Field(default=900, ge=1)
    # Number of trusted reverse proxies in front of the app. 0 means the
    # socket peer is the real client; 1 means honour the last X-Forwarded-For
    # hop (nginx). Never trust an arbitrary public X-Forwarded-For.
    trusted_proxy_count: int = 0

    # ---- CORS -------------------------------------------------------------
    cors_origins: str = (
        "http://localhost:3000,http://localhost:5173,http://127.0.0.1:5173"
    )
    cors_allow_methods: str = "GET,POST,PUT,PATCH,DELETE,OPTIONS"
    cors_allow_headers: str = (
        "Authorization,Content-Type,Idempotency-Key,X-Request-ID"
    )

    # ---- Database engine tuning (safe V1 defaults) -----------------------
    db_pool_pre_ping: bool = True
    db_pool_recycle_seconds: int = 1800
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_timeout_seconds: int = 10
    db_connect_timeout_seconds: int = 5
    db_statement_timeout_ms: int = 15000
    db_lock_timeout_ms: int = 10000
    db_idle_in_transaction_timeout_ms: int = 30000

    # ------------------------------------------------------------------
    # Normalisation
    # ------------------------------------------------------------------
    @field_validator("env", mode="before")
    @classmethod
    def _normalize_env(cls, value):
        if not isinstance(value, str):
            return value
        alias = value.strip().lower()
        return {
            "dev": "development",
            "develop": "development",
            "local": "development",
            "prod": "production",
            "production": "production",
            "staging": "production",
            "test": "test",
            "testing": "test",
            "ci": "test",
        }.get(alias, alias)

    @field_validator("outbound_mode", mode="before")
    @classmethod
    def _normalize_outbound_mode(cls, value):
        if isinstance(value, str):
            return value.strip().lower() or "off"
        return value

    @field_validator("smtp_host", "smtp_username", "smtp_password", "email_from", "email_from_name",
                     "email_reply_to", mode="before")
    @classmethod
    def _blank_is_unset(cls, value):
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("smtp_security", mode="before")
    @classmethod
    def _normalize_smtp_security(cls, value):
        if isinstance(value, str):
            return value.strip().lower() or "starttls"
        return value

    @property
    def email_configured(self) -> bool:
        return bool(self.smtp_host and self.email_from)

    @field_validator("line_channel_secret", "line_channel_access_token", "line_oa_basic_id", "public_base_url",
                     "line_login_channel_id", "line_login_channel_secret", "messenger_page_id",
                     "messenger_page_access_token", "messenger_app_secret", "messenger_verify_token", mode="before")
    @classmethod
    def _line_blank_is_unset(cls, value):
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("line_oa_basic_id")
    @classmethod
    def _check_line_oa_basic_id(cls, value):
        if value is None:
            return value
        value = value if value.startswith("@") else f"@{value}"
        if not re.fullmatch(r"@[A-Za-z0-9._-]{3,40}", value):
            raise ValueError("LINE_OA_BASIC_ID must look like @abc1234")
        return value.lower()

    @field_validator("messenger_page_id")
    @classmethod
    def _check_messenger_page_id(cls, value):
        if value is not None and not re.fullmatch(r"[0-9]{1,32}", value):
            raise ValueError("MESSENGER_PAGE_ID must be the number of the Facebook Page")
        return value

    @field_validator("public_base_url")
    @classmethod
    def _check_public_base_url(cls, value):
        if value is None:
            return value
        value = value.rstrip("/")
        if not re.fullmatch(r"https?://[^\s/?#]+(/[^\s?#]*)?", value):
            raise ValueError("PUBLIC_BASE_URL must be an address like https://shop.example.com")
        return value

    @property
    def line_configured(self) -> bool:
        return bool(self.line_channel_secret and self.line_channel_access_token)

    @property
    def line_login_configured(self) -> bool:
        return bool(self.line_login_channel_id and self.line_login_channel_secret and self.public_base_url)

    @property
    def messenger_configured(self) -> bool:
        return all((self.messenger_page_id, self.messenger_page_access_token, self.messenger_app_secret,
                    self.messenger_verify_token, self.public_base_url))

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value):
        if isinstance(value, str):
            return value.strip().upper()
        return value

    # ------------------------------------------------------------------
    # Derived accessors
    # ------------------------------------------------------------------
    @property
    def app_env(self) -> AppEnv:
        try:
            return AppEnv(self.env)
        except ValueError:
            return AppEnv.development

    @property
    def is_production(self) -> bool:
        return self.app_env is AppEnv.production

    @property
    def is_development(self) -> bool:
        return self.app_env is AppEnv.development

    @property
    def is_test(self) -> bool:
        return self.app_env is AppEnv.test

    @property
    def docs_effective(self) -> bool:
        if self.docs_enabled is not None:
            return self.docs_enabled
        return not self.is_production

    @property
    def log_format_effective(self) -> str:
        if self.log_format and self.log_format.lower() != "auto":
            return self.log_format.lower()
        return "text" if self.is_development else "json"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def cors_method_list(self) -> list[str]:
        return [m.strip() for m in self.cors_allow_methods.split(",") if m.strip()]

    @property
    def cors_header_list(self) -> list[str]:
        return [h.strip() for h in self.cors_allow_headers.split(",") if h.strip()]

    # ------------------------------------------------------------------
    # Production safety gate
    # ------------------------------------------------------------------
    @model_validator(mode="after")
    def _validate_production_safety(self) -> "Settings":
        if self.app_env is not AppEnv.production:
            return self

        errors: list[str] = []

        secret = self.secret_key or ""
        lowered = secret.lower()
        if not secret:
            errors.append("SECRET_KEY is required in production")
        elif len(secret) < _MIN_PRODUCTION_SECRET_LENGTH:
            errors.append(
                "SECRET_KEY must be at least "
                f"{_MIN_PRODUCTION_SECRET_LENGTH} characters in production"
            )
        elif lowered in _PLACEHOLDER_SECRETS or any(
            fragment in lowered for fragment in _PLACEHOLDER_FRAGMENTS
        ):
            errors.append(
                "SECRET_KEY looks like an example/placeholder value; "
                "generate a strong random secret for production"
            )

        origins = self.cors_origin_list
        if not origins:
            errors.append(
                "CORS_ORIGINS must list the explicit production frontend "
                "origin(s)"
            )
        if "*" in origins:
            errors.append(
                "CORS_ORIGINS must not use the wildcard '*' in production "
                "(credentials are enabled)"
            )
        insecure = [
            o for o in origins
            if not o.startswith("https://")
            and not o.startswith("http://localhost")
            and not o.startswith("http://127.0.0.1")
        ]
        if insecure:
            errors.append(
                "Production CORS origins must use https:// "
                f"(offending: {insecure})"
            )

        if self.smtp_password and self.smtp_security == "none":
            errors.append(
                "SMTP_SECURITY=none would send the SMTP password unencrypted; "
                "use starttls (port 587) or ssl (port 465)"
            )

        if (self.public_base_url and self.outbound_mode == "live"
                and not self.public_base_url.startswith("https://")):
            errors.append(
                "PUBLIC_BASE_URL must use https:// when OUTBOUND_MODE=live "
                "(document links sent to customers)"
            )
        if bool(self.line_channel_secret) != bool(self.line_channel_access_token):
            errors.append(
                "Set both LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN, or neither"
            )

        if bool(self.line_login_channel_id) != bool(self.line_login_channel_secret):
            errors.append(
                "Set both LINE_LOGIN_CHANNEL_ID and LINE_LOGIN_CHANNEL_SECRET, or neither"
            )

        messenger = (self.messenger_page_id, self.messenger_page_access_token, self.messenger_app_secret,
                     self.messenger_verify_token)
        if any(messenger) and not all((*messenger, self.public_base_url)):
            errors.append(
                "Set MESSENGER_PAGE_ID, MESSENGER_PAGE_ACCESS_TOKEN, MESSENGER_APP_SECRET, "
                "MESSENGER_VERIFY_TOKEN and PUBLIC_BASE_URL, or none of the MESSENGER_ ones"
            )

        if errors:
            raise ValueError(
                "Insecure production configuration:\n- " + "\n- ".join(errors)
            )

        return self


settings = Settings()
