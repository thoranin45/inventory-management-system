"""GL4: files kept with a document, as its evidence.

A supplier's bill, a transfer slip, a photo of damaged goods: a PDF or a
photo, kept with the supplier bill, payment voucher, receipt, stock
adjustment request, sales order or hand-made journal entry it belongs to.

- Files live in the database (like the company logo), so the nightly database
  backup covers them. PDFs are kept as sent; a photo is stored as a smaller
  JPEG, upright and without its metadata (location included).
- What a file is comes from its bytes, never from its name or from what the
  browser says it is.
- Whoever may open the document may open its files: finance documents and the
  journal are Admin only; a stock adjustment request is open to an Admin and
  to whoever asked for it.
- Files can be added while the document counts: not once it is void (or the
  request is decided). They stay with it after that, and only an Admin can
  remove one. Both are written to the audit log.
- The same file on two bills usually means one bill entered twice, so the list
  names the other documents of the same kind that hold it. It is a warning,
  not a block: one slip can pay for two things.
- The QR of a transfer slip is read from a photo on a receipt, a voucher or a
  hand-made entry (slip_qr.py). Two photos of one slip are different files but
  the same transfer, so the slip is compared across all three. On a sales order
  it is also compared with the other orders: one slip shown for two orders. The
  receipt that later records the same money for the order is no sign of that.
"""
import hashlib
import io
import re
from dataclasses import dataclass
from typing import Any, Callable, Literal

from fastapi import UploadFile, status
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.core.unit_of_work import UnitOfWork
from app.models import (
    ATTACHMENT_MAX_BYTES,
    ATTACHMENT_OWNER_COLUMNS,
    AuditLog,
    DocumentAttachment,
    Invoice,
    JournalEntry,
    PaymentReceipt,
    PaymentReceiptAllocation,
    PaymentVoucher,
    SalesOrder,
    StockAdjustmentRequest,
    SupplierBill,
    User,
)
from app.services import slip_qr
from app.services.adjustment_visibility import can_view_private, is_admin
from app.services.gl_posting_service import in_effect
from app.services.slip_qr import Slip

AttachmentDocument = Literal["SUPPLIER_BILL", "PAYMENT_VOUCHER", "PAYMENT_RECEIPT", "STOCK_ADJUSTMENT",
                             "JOURNAL_ENTRY", "SALES_ORDER"]

# Where money is recorded. A slip kept with a supplier bill as well is no sign of a mistake.
MONEY_DOCUMENTS = ("PAYMENT_RECEIPT", "PAYMENT_VOUCHER", "JOURNAL_ENTRY")
SLIP_DOCUMENTS = (*MONEY_DOCUMENTS, "SALES_ORDER")

MAX_FILES = 10
MAX_MB = ATTACHMENT_MAX_BYTES // (1024 * 1024)
PDF, JPEG = "application/pdf", "image/jpeg"
EXTENSIONS = {PDF: ".pdf", JPEG: ".jpg"}
PHOTO_FORMATS = ("JPEG", "PNG", "WEBP")
# An A4 page this tall is about 190 dpi: small print stays readable.
PHOTO_MAX_SIDE = 2200
PHOTO_QUALITY = 82
# Above any phone camera; refuses "decompression bombs" before decoding them.
PHOTO_MAX_PIXELS = 64_000_000


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


@dataclass(frozen=True)
class Owner:
    """One kind of document that can hold files."""

    model: Any
    column: str
    name: str
    number: Callable[[Any], str | None]
    #: why no more files can be added, or None
    closed: Callable[[Any], str | None]
    #: SQL: a document that still counts, for "the same file is also on ..."; None = never compared
    counts: Callable[[], Any] | None


def _void(kind: str) -> Callable[[Any], str | None]:
    return lambda doc: f"This {kind} is void, so files can't be added to it" if doc.status == "VOID" else None


OWNERS: dict[str, Owner] = {
    "SUPPLIER_BILL": Owner(SupplierBill, "supplier_bill_id", "Supplier bill",
                           lambda doc: doc.bill_number, _void("supplier bill"),
                           lambda: SupplierBill.status != "VOID"),
    "PAYMENT_VOUCHER": Owner(PaymentVoucher, "payment_voucher_id", "Payment voucher",
                             lambda doc: doc.voucher_number, _void("payment voucher"),
                             lambda: PaymentVoucher.status != "VOID"),
    "PAYMENT_RECEIPT": Owner(PaymentReceipt, "payment_receipt_id", "Receipt",
                             lambda doc: doc.receipt_number, _void("receipt"),
                             lambda: PaymentReceipt.status != "VOID"),
    # Never compared: another user's requests are private.
    "STOCK_ADJUSTMENT": Owner(StockAdjustmentRequest, "stock_adjustment_request_id", "Stock adjustment request",
                              lambda doc: doc.reference_number,
                              lambda doc: None if doc.status == "PENDING" else
                              "This request is no longer pending, so files can't be added to it", None),
    "JOURNAL_ENTRY": Owner(JournalEntry, "journal_entry_id", "Journal entry",
                           lambda doc: doc.entry_number,
                           lambda doc: None if doc.source_id is None else
                           "This entry comes from a document: attach the file to that document", in_effect),
    "SALES_ORDER": Owner(SalesOrder, "sales_order_id", "Sales order",
                         lambda doc: doc.so_number,
                         lambda doc: "This sales order is cancelled, so files can't be added to it"
                         if doc.status == "CANCELLED" else None,
                         lambda: SalesOrder.status != "CANCELLED"),
}


# ================================================================ the document


def _document(db: Session, document_type: str, document_id: int, viewer: User, *, lock: bool = False):
    owner = OWNERS[document_type]
    if document_type != "STOCK_ADJUSTMENT" and not is_admin(viewer):
        _error("Only an administrator can open the files of this document", status.HTTP_403_FORBIDDEN)
    query = select(owner.model).where(owner.model.id == document_id)
    document = db.execute(query.with_for_update() if lock else query).scalar_one_or_none()
    if document is None:
        _error(f"{owner.name} not found", status.HTTP_404_NOT_FOUND)
    if document_type == "STOCK_ADJUSTMENT" and not can_view_private(viewer, document):
        _error("You can only open the files of your own requests", status.HTTP_403_FORBIDDEN)
    return owner, document


def _owner_of(attachment: DocumentAttachment) -> tuple[str, int]:
    for document_type, owner in OWNERS.items():
        document_id = getattr(attachment, owner.column)
        if document_id is not None:
            return document_type, document_id
    raise AssertionError("ck_document_attachments_one_owner")  # pragma: no cover


def _find(db: Session, attachment_id: int, viewer: User, *, lock: bool = False):
    attachment = db.get(DocumentAttachment, attachment_id)
    if attachment is None:
        _error("Attached file not found", status.HTTP_404_NOT_FOUND)
    owner, document = _document(db, *_owner_of(attachment), viewer, lock=lock)
    # Someone else may have removed it while this waited for the lock.
    if lock and db.scalar(select(DocumentAttachment.id).where(DocumentAttachment.id == attachment_id)) is None:
        _error("Attached file not found", status.HTTP_404_NOT_FOUND)
    return attachment, owner, document


# ================================================================ the file


def bare_file_name(name: str | None) -> str:
    """The name a browser sent, without folders and control characters; may be empty."""
    base = re.split(r"[\\/]", name or "")[-1]
    return "".join(ch for ch in base if ch.isprintable()).strip().strip(".")


def clean_file_name(name: str | None, content_type: str) -> str:
    """The name to show and to save as: no folders or control characters, and the ending of what is stored."""
    stem = re.sub(r"\.[A-Za-z0-9]{1,5}$", "", bare_file_name(name)).strip() or "file"
    extension = EXTENSIONS[content_type]
    return stem[:200 - len(extension)] + extension


def _photo(raw: bytes) -> Image.Image:
    """The photo's pixels and nothing else: upright, on white, and no larger than needed."""
    try:
        with Image.open(io.BytesIO(raw), formats=PHOTO_FORMATS) as image:
            if image.width * image.height > PHOTO_MAX_PIXELS:
                _error("The photo has too many pixels", status.HTTP_422_UNPROCESSABLE_CONTENT)
            # A JPEG can be decoded straight to about the size needed.
            image.draft("RGB", (PHOTO_MAX_SIDE, PHOTO_MAX_SIDE))
            image = ImageOps.exif_transpose(image)
            if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
                image = image.convert("RGBA")
                paper = Image.new("RGBA", image.size, "white")
                paper.alpha_composite(image)
                image = paper
            image = image.convert("RGB")
            image.thumbnail((PHOTO_MAX_SIDE, PHOTO_MAX_SIDE), Image.Resampling.LANCZOS)
            return image
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        _error("The file must be a readable PDF, JPG, PNG or WebP", status.HTTP_422_UNPROCESSABLE_CONTENT)


def _jpeg(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=PHOTO_QUALITY, optimize=True)
    return out.getvalue()


def _read(file: UploadFile) -> tuple[bytes, Image.Image | None]:
    """The file as sent, and its picture unless it is a PDF."""
    raw = file.file.read(ATTACHMENT_MAX_BYTES + 1)
    if not raw:
        _error("The file is empty", status.HTTP_422_UNPROCESSABLE_CONTENT)
    if len(raw) > ATTACHMENT_MAX_BYTES:
        _error(f"The file is larger than {MAX_MB} MB", status.HTTP_413_CONTENT_TOO_LARGE)
    if b"%PDF-" in raw[:1024]:
        return raw, None
    return raw, _photo(raw)


def stored_file(file: UploadFile, *, slips: bool) -> dict:
    """What is kept of an uploaded file: the columns a table of files has. ``slips``: read a slip's QR."""
    raw, picture = _read(file)
    content, content_type = (_jpeg(picture), JPEG) if picture else (raw, PDF)
    slip = slip_qr.read(picture) if picture and slips else None
    return {"file_name": clean_file_name(file.filename, content_type), "content_type": content_type,
            "original_size": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "content": content,
            "slip_bank": slip and slip.bank, "slip_reference": slip and slip.reference}


# ================================================================ reading


def _same_file(db: Session, owner: Owner, document_type: str, document_id: int,
               hashes: set[str]) -> dict[str, list[dict]]:
    """hash -> the other documents of this kind that still count and hold the same file."""
    if owner.counts is None or not hashes:
        return {}
    column = getattr(DocumentAttachment, owner.column)
    found: dict[str, list[dict]] = {}
    for sha256, other in db.execute(
        select(DocumentAttachment.sha256, owner.model).join(owner.model, owner.model.id == column)
        .where(DocumentAttachment.sha256.in_(hashes), column != document_id, owner.counts())
        .order_by(owner.model.id)
    ):
        found.setdefault(sha256, []).append(
            {"document_type": document_type, "id": other.id, "number": owner.number(other)})
    return found


def _receipts_of_order(order_id: int):
    """SQL: the receipts that settle this order's invoices."""
    return (select(PaymentReceiptAllocation.payment_receipt_id)
            .join(Invoice, Invoice.id == PaymentReceiptAllocation.invoice_id)
            .where(Invoice.sales_order_id == order_id))


def _same_slip(db: Session, slip: Slip, seen_from: str | None = None, document_id: int | None = None) -> list[dict]:
    """The documents that still count and record this transfer: they hold its slip, or name its reference."""
    found = []
    of_order = seen_from == "SALES_ORDER"
    for document_type in SLIP_DOCUMENTS if of_order else MONEY_DOCUMENTS:
        owner = OWNERS[document_type]
        column = getattr(DocumentAttachment, owner.column)
        mentions = owner.model.id.in_(select(column).where(
            column.is_not(None), DocumentAttachment.slip_bank == slip.bank,
            DocumentAttachment.slip_reference == slip.reference))
        if hasattr(owner.model, "reference"):  # typed in without attaching the slip
            mentions |= func.upper(func.btrim(owner.model.reference)) == slip.reference.upper()
        if of_order and document_type == "PAYMENT_RECEIPT" and document_id is not None:
            mentions &= owner.model.id.not_in(_receipts_of_order(document_id))
        found += [{"document_type": document_type, "id": document.id, "number": owner.number(document)}
                  for document in db.execute(select(owner.model).where(owner.counts(), mentions)
                                             .order_by(owner.model.id)).scalars()]
    return found


def _slip_of(attachment: DocumentAttachment) -> Slip | None:
    return Slip(attachment.slip_bank, attachment.slip_reference) if attachment.slip_reference else None


def _views(db: Session, owner: Owner, document_type: str, document_id: int, *where) -> list[dict]:
    rows = db.execute(
        select(DocumentAttachment, User.username).join(User, User.id == DocumentAttachment.created_by_user_id)
        .where(getattr(DocumentAttachment, owner.column) == document_id, *where).order_by(DocumentAttachment.id)
    ).all()
    files = _same_file(db, owner, document_type, document_id, {a.sha256 for a, _ in rows})

    def also_on(attachment: DocumentAttachment) -> list[dict]:
        slip = _slip_of(attachment)
        others = files.get(attachment.sha256, []) + (
            _same_slip(db, slip, document_type, document_id) if slip else [])
        unique = {(o["document_type"], o["id"]): o for o in others}
        unique.pop((document_type, document_id), None)
        return list(unique.values())

    return phase8_json([{
        "id": a.id,
        "document_type": document_type,
        "document_id": document_id,
        "file_name": a.file_name,
        "content_type": a.content_type,
        "byte_size": a.byte_size,
        "original_size": a.original_size,
        "created_at": a.created_at,
        "created_by": username,
        "slip": _slip_of(a),
        "also_on": also_on(a),
    } for a, username in rows])


def list_attachments_service(db: Session, document_type: AttachmentDocument, document_id: int, viewer: User) -> dict:
    owner, document = _document(db, document_type, document_id, viewer)
    return {
        "items": _views(db, owner, document_type, document_id),
        "can_add": owner.closed(document) is None,
        "can_remove": is_admin(viewer),
        "max_files": MAX_FILES,
    }


def read_slip_service(db: Session, file: UploadFile, sales_order_id: int | None = None) -> dict:
    """What the QR of a slip says and which documents have it already. Keeps nothing.

    For a form that is not saved yet; ``slip`` is null when the photo shows no slip QR.
    With a sales order, the other orders are looked at too.
    """
    _, picture = _read(file)
    slip = slip_qr.read(picture) if picture else None
    seen_from = "SALES_ORDER" if sales_order_id is not None else None
    others = _same_slip(db, slip, seen_from, sales_order_id) if slip else []
    return phase8_json({"slip": slip, "also_on": [
        o for o in others if (o["document_type"], o["id"]) != ("SALES_ORDER", sales_order_id)]})


def attachment_file_service(db: Session, attachment_id: int, viewer: User) -> tuple[bytes, str, str]:
    """(bytes, content type, file name)"""
    attachment, *_ = _find(db, attachment_id, viewer)
    return attachment.content, attachment.content_type, attachment.file_name


# ================================================================ writing


def _audit(db: Session, owner: Owner, document, attachment: DocumentAttachment, action: str, user: User) -> None:
    label = owner.number(document) or f"draft #{document.id}"
    done = "attached" if action == "ATTACH_FILE" else "removed"
    db.add(AuditLog(
        username=user.username, action=action, table_name=owner.model.__tablename__, record_id=document.id,
        description=f"{label}: {done} {attachment.file_name} "
                    f"({attachment.byte_size} bytes, sha256 {attachment.sha256[:12]})"
                    + (f", slip {attachment.slip_bank} {attachment.slip_reference}" if attachment.slip_reference else "")))


def _attach(db: Session, document_type: str, document, kept: dict, user: User) -> DocumentAttachment:
    owner = OWNERS[document_type]
    attachment = DocumentAttachment(**{owner.column: document.id}, **kept, byte_size=len(kept["content"]),
                                    created_by_user_id=user.id)
    db.add(attachment)
    db.flush()
    _audit(db, owner, document, attachment, "ATTACH_FILE", user)
    return attachment


def attach_customer_slip(db: Session, document_type: str, document, kept: dict, user: User) -> None:
    """The slip a customer sent (payment_notice_service), on the document that records the money. The caller
    holds the document and owns the transaction. Nothing when a person attached the same file already."""
    column = getattr(DocumentAttachment, OWNERS[document_type].column)
    if db.scalar(select(DocumentAttachment.id).where(column == document.id,
                                                     DocumentAttachment.sha256 == kept["sha256"])) is None:
        _attach(db, document_type, document, kept, user)


def slip_is_on(db: Session, sha256: str, slip: Slip | None, sales_order_id: int | None = None) -> list[dict]:
    """The documents that already hold this file as a customer's payment, or record this transfer. The
    order it was sent for doesn't count as another one."""
    found = {(o["document_type"], o["id"]): o for document_type in ("PAYMENT_RECEIPT", "SALES_ORDER")
             for o in _same_file(db, OWNERS[document_type], document_type, 0, {sha256}).get(sha256, [])}
    if slip:
        found.update({(o["document_type"], o["id"]): o for o in _same_slip(db, slip, "SALES_ORDER")})
    found.pop(("SALES_ORDER", sales_order_id), None)
    return list(found.values())


def add_attachment_service(db: Session, document_type: AttachmentDocument, document_id: int, file: UploadFile,
                           user: User) -> dict:
    owner, document = _document(db, document_type, document_id, user)
    if reason := owner.closed(document):
        _error(reason)
    kept = stored_file(file, slips=document_type in SLIP_DOCUMENTS)
    column = getattr(DocumentAttachment, owner.column)
    with UnitOfWork(db):
        # Under the document's lock: it is still open, and two uploads can't both take the last place.
        owner, document = _document(db, document_type, document_id, user, lock=True)
        db.refresh(document)
        if reason := owner.closed(document):
            _error(reason)
        held = set(db.execute(select(DocumentAttachment.sha256).where(column == document_id)).scalars())
        if kept["sha256"] in held:
            _error("This file is already attached to this document")
        if len(held) >= MAX_FILES:
            _error(f"A document can hold at most {MAX_FILES} files")
        attachment = _attach(db, document_type, document, kept, user)
        attachment_id = attachment.id
    return _views(db, owner, document_type, document_id, DocumentAttachment.id == attachment_id)[0]


def remove_attachment_service(db: Session, attachment_id: int, user: User) -> dict:
    with UnitOfWork(db):
        attachment, owner, document = _find(db, attachment_id, user, lock=True)
        _audit(db, owner, document, attachment, "REMOVE_FILE", user)
        db.delete(attachment)
    return {"id": attachment_id, "deleted": True}


assert set(ATTACHMENT_OWNER_COLUMNS) == {owner.column for owner in OWNERS.values()}
