"""F0a: the seller's company profile (single row, id = 1).

UI pack 3b: the company logo (single row in ``company_logo``) lives here too.
"""
import hashlib
import io
from decimal import Decimal

from fastapi import HTTPException, UploadFile, status
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.thai_address import address_changes, legacy_address_values
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, CompanyLogo, CompanyProfile, User
from app.schemas.company_profile_schema import (
    CompanyLogoInfo,
    CompanyProfileResponse,
    CompanyProfileUpdate,
    PromptPayCheckResponse,
)
from app.services import promptpay

PROFILE_ID = 1
LOGO_ID = 1

# The upload may be a phone photo; what is kept is a PNG at most this size,
# which prints sharp in the ~45 mm x 16 mm logo box at 300 dpi and more.
LOGO_MAX_UPLOAD_BYTES = 2 * 1024 * 1024
LOGO_MAX_STORED_BYTES = 2 * 1024 * 1024
LOGO_MAX_SIDE = 1200
# Refuse "decompression bomb" images before decoding their pixels.
LOGO_MAX_SOURCE_PIXELS = 40_000_000
LOGO_CONTENT_TYPES = {"image/png", "image/jpeg", "image/webp"}
# MPO: a JPEG from a phone with a second picture (depth, HDR) behind it. The first one is the photo.
_LOGO_FORMATS = {"PNG", "JPEG", "MPO", "WEBP"}

_ADDRESSES = (("address_th", "th"), ("address_en", "en"))


def _logo_info(db: Session) -> CompanyLogoInfo | None:
    row = db.execute(
        select(CompanyLogo.width, CompanyLogo.height, CompanyLogo.byte_size, CompanyLogo.updated_at)
        .where(CompanyLogo.id == LOGO_ID)
    ).one_or_none()
    return CompanyLogoInfo.model_validate(row._mapping) if row is not None else None


def _response(db: Session, profile: CompanyProfile | None) -> CompanyProfileResponse:
    response = CompanyProfileResponse() if profile is None else CompanyProfileResponse.model_validate(profile)
    response.logo = _logo_info(db)
    return response


def get_company_profile_service(db: Session) -> CompanyProfileResponse:
    """The stored profile, or the defaults (VAT off) when none is saved yet."""
    return _response(db, db.get(CompanyProfile, PROFILE_ID))


def _audit_field(name: str) -> str:
    """The field an audit line names: an address part reads as its address."""
    for text_attr, _style in _ADDRESSES:
        if name.startswith(f"{text_attr}_"):
            return text_attr
    return name


def _promptpay_tail(value: str | None) -> str:
    """How the audit names a PromptPay id: its last 4 digits, enough to trace a change."""
    return f"...{value[-4:]}" if value else "none"


def update_company_profile_service(
    db: Session,
    data: CompanyProfileUpdate,
    current_user: User,
) -> CompanyProfileResponse:
    values = data.model_dump(exclude={"address_th", "address_th_parts", "address_en", "address_en_parts"})
    values["vat_rate"] = Decimal(values["vat_rate"]).quantize(Decimal("0.01"))
    # PUT replaces the whole profile: an address sent neither way is cleared.
    for text_attr, style in _ADDRESSES:
        values.update(address_changes(data, text_attr, style) or legacy_address_values(text_attr, None))

    with UnitOfWork(db) as uow:
        # Make sure the single row exists before locking it, so two concurrent
        # first saves queue on the row lock instead of racing on the INSERT.
        db.execute(text("INSERT INTO company_profile (id) VALUES (:id) ON CONFLICT (id) DO NOTHING"),
                   {"id": PROFILE_ID})
        profile = db.execute(
            select(CompanyProfile).where(CompanyProfile.id == PROFILE_ID).with_for_update()
        ).scalar_one()
        created = profile.updated_by_user_id is None

        # An address counts as one field in the audit line, however many of
        # its parts changed (3c: 13 columns per address would overflow it).
        changed = sorted({
            _audit_field(name) for name, value in values.items()
            if created or getattr(profile, name) != value
        })
        detail = ("Changed: " + ", ".join(changed)) if changed else "No field changed"
        # I3: money goes to this id, so the audit line says which way it changed
        # (first, so a long list of fields can never cut it off).
        if profile.promptpay_id != values["promptpay_id"]:
            detail = (f"PromptPay {_promptpay_tail(profile.promptpay_id)} -> "
                      f"{_promptpay_tail(values['promptpay_id'])}; {detail}")
        for name, value in values.items():
            setattr(profile, name, value)
        profile.updated_by_user_id = current_user.id
        profile.updated_at = func.now()

        db.add(AuditLog(
            username=current_user.username,
            action="CREATE_COMPANY_PROFILE" if created else "UPDATE_COMPANY_PROFILE",
            table_name="company_profile",
            record_id=PROFILE_ID,
            description=detail[:500],
        ))

    uow.refresh(profile)
    return _response(db, profile)


CHECK_AMOUNT = Decimal("1.00")


def promptpay_check_service(db: Session) -> PromptPayCheckResponse:
    """I3: a 1-baht QR for the saved PromptPay id. Scanning it in a banking app
    shows whose account receives the money; nobody needs to pay it."""
    profile = db.get(CompanyProfile, PROFILE_ID)
    if profile is None or not profile.promptpay_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No PromptPay id is saved")
    text_ = promptpay.payload(profile.promptpay_id, CHECK_AMOUNT)
    return PromptPayCheckResponse(
        promptpay_id=profile.promptpay_id,
        promptpay_id_display=promptpay.display_id(profile.promptpay_id),
        payee=profile.legal_name_th or profile.legal_name_en,
        amount=CHECK_AMOUNT,
        payload=text_,
        modules=["".join("1" if dark else "0" for dark in row) for row in promptpay.matrix(text_)],
    )


# ---------------------------------------------------------------------------
# Logo
# ---------------------------------------------------------------------------


def _bad_logo(detail: str, code: int = status.HTTP_400_BAD_REQUEST) -> HTTPException:
    return HTTPException(status_code=code, detail=detail)


def normalize_logo(raw: bytes) -> tuple[bytes, int, int]:
    """Decode an uploaded PNG/JPEG/WebP and re-encode it as a PNG.

    Re-encoding drops metadata (camera location included) and anything that
    is not pixels, applies the photo's rotation, keeps transparency, and
    shrinks the image to at most ``LOGO_MAX_SIDE`` px on its longer side.
    """
    try:
        with Image.open(io.BytesIO(raw)) as probe:
            if probe.format not in _LOGO_FORMATS:
                raise _bad_logo("The logo must be a PNG, JPEG or WebP image")
            if probe.width * probe.height > LOGO_MAX_SOURCE_PIXELS:
                raise _bad_logo("The logo image has too many pixels")
            probe.verify()
        with Image.open(io.BytesIO(raw)) as source:
            source.load()
            image = ImageOps.exif_transpose(source)
            has_alpha = image.mode in ("RGBA", "LA", "PA") or (
                image.mode == "P" and "transparency" in image.info
            )
            image = image.convert("RGBA" if has_alpha else "RGB")
            image.thumbnail((LOGO_MAX_SIDE, LOGO_MAX_SIDE), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            image.save(out, format="PNG", optimize=True)
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, SyntaxError):
        raise _bad_logo("The file is not a readable PNG, JPEG or WebP image")
    png = out.getvalue()
    if len(png) > LOGO_MAX_STORED_BYTES:
        raise _bad_logo("The logo is too detailed to store; use a smaller or simpler image",
                        status.HTTP_413_CONTENT_TOO_LARGE)
    return png, image.width, image.height


def save_company_logo_service(db: Session, file: UploadFile, current_user: User) -> CompanyProfileResponse:
    if file.content_type not in LOGO_CONTENT_TYPES:
        raise _bad_logo("The logo must be a PNG, JPEG or WebP image")
    raw = file.file.read(LOGO_MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise _bad_logo("The uploaded file is empty")
    if len(raw) > LOGO_MAX_UPLOAD_BYTES:
        raise _bad_logo(f"The logo file is larger than {LOGO_MAX_UPLOAD_BYTES // (1024 * 1024)} MB",
                        status.HTTP_413_CONTENT_TOO_LARGE)
    png, width, height = normalize_logo(raw)
    digest = hashlib.sha256(png).hexdigest()

    with UnitOfWork(db):
        logo = db.execute(
            select(CompanyLogo).where(CompanyLogo.id == LOGO_ID).with_for_update()
        ).scalar_one_or_none()
        replaced = logo is not None
        if logo is None:
            logo = CompanyLogo(id=LOGO_ID)
            db.add(logo)
        logo.content = png
        logo.content_type = "image/png"
        logo.width = width
        logo.height = height
        logo.byte_size = len(png)
        logo.sha256 = digest
        logo.updated_at = func.now()
        logo.updated_by_user_id = current_user.id
        db.add(AuditLog(
            username=current_user.username,
            action="UPDATE_COMPANY_LOGO" if replaced else "CREATE_COMPANY_LOGO",
            table_name="company_logo",
            record_id=LOGO_ID,
            description=f"PNG {width}x{height}, {len(png)} bytes, sha256 {digest[:12]}",
        ))
    return get_company_profile_service(db)


def delete_company_logo_service(db: Session, current_user: User) -> CompanyProfileResponse:
    with UnitOfWork(db):
        logo = db.execute(
            select(CompanyLogo).where(CompanyLogo.id == LOGO_ID).with_for_update()
        ).scalar_one_or_none()
        if logo is not None:
            db.delete(logo)
            db.add(AuditLog(
                username=current_user.username,
                action="DELETE_COMPANY_LOGO",
                table_name="company_logo",
                record_id=LOGO_ID,
                description=f"Removed PNG {logo.width}x{logo.height}",
            ))
    return get_company_profile_service(db)


def get_company_logo_png(db: Session) -> bytes | None:
    """The current logo as PNG bytes, or None. PDFs call this when they render."""
    return db.execute(select(CompanyLogo.content).where(CompanyLogo.id == LOGO_ID)).scalar_one_or_none()


def sender_block(db: Session) -> dict:
    """UI pack 3c: our company as the sender on a packing slip or shipping
    label (today's profile; these are warehouse papers, not tax documents)."""
    profile = db.get(CompanyProfile, PROFILE_ID)
    if profile is None:
        return {"name": None, "address": None, "phone": None}
    return {
        "name": profile.legal_name_th or profile.legal_name_en,
        "address": profile.address_th or profile.address_en,
        "phone": profile.phone,
    }
