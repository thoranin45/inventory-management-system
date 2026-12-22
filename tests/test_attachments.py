"""GL4: files kept with a document (supplier bill, voucher, receipt, stock adjustment, journal entry)."""
import io
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.parse import unquote

import pytest
from PIL import Image
from sqlalchemy import func, select

from app.core.security import create_access_token
from app.models import AuditLog, DocumentAttachment
from app.services import attachment_service
from app.services.attachment_service import MAX_FILES, PHOTO_MAX_SIDE, clean_file_name
from app.services.gl_posting_service import Posting, post_entry
from tests import test_payables as payables
from tests import test_payments as payments
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_gl_manual_and_closing import _manual, books  # noqa: F401
from tests.test_invoices import _issued, customer, make_order  # noqa: F401
from tests.test_payables import supplier  # noqa: F401
from tests.test_slip_qr import slip_photo, slip_text
from tests.test_stock import _create_product
from tests.test_stock_adjustment_requests import _create_request, _mint_db_user

URL = "/api/v1/attachments"
PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
LINES = [{"description": "ค่าขนส่ง", "quantity": "1", "unit_price": "500.00"}]


def _pdf(mark: object = "") -> bytes:
    return PDF + f"% {mark}\n".encode()


def _photo(size=(60, 40), fmt="JPEG", mode="RGB", color=(200, 30, 30), **save) -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, color).save(out, format=fmt, **save)
    return out.getvalue()


def _attach(client, headers, kind, document_id, content=PDF, name="บิล.pdf", content_type="application/pdf"):
    return client.post(URL, headers=headers, data={"document_type": kind, "document_id": str(document_id)},
                       files={"file": (name, content, content_type)})


def _attached(client, headers, kind, document_id, content=PDF, **kwargs) -> dict:
    response = _attach(client, headers, kind, document_id, content, **kwargs)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _files(client, headers, kind, document_id) -> dict:
    response = client.get(URL, headers=headers, params={"document_type": kind, "document_id": document_id})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _refused(response, code: int, words: str):
    assert response.status_code == code, response.text
    assert words in response.json()["message"], response.text


def _image(client, headers, attachment) -> Image.Image:
    response = client.get(f"{URL}/{attachment['id']}/file", headers=headers)
    assert response.status_code == 200 and response.headers["content-type"] == "image/jpeg", response.text
    return Image.open(io.BytesIO(response.content))


@pytest.fixture
def bill(client, admin_headers, supplier):  # noqa: F811
    return payables._bill(client, admin_headers, supplier, LINES)


# ---------------------------------------------------------------- the file


def test_a_pdf_is_kept_as_sent(client, admin_headers, admin_user, bill, db_session):
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], name="ใบกำกับภาษี INV-6812.pdf",
                           content_type="application/octet-stream")
    assert attachment["file_name"] == "ใบกำกับภาษี INV-6812.pdf"
    assert (attachment["content_type"], attachment["byte_size"], attachment["original_size"]) == (
        "application/pdf", len(PDF), len(PDF))
    assert attachment["created_by"] == admin_user.username and attachment["also_on"] == []

    got = client.get(f"{URL}/{attachment['id']}/file", headers=admin_headers)
    assert got.status_code == 200 and got.content == PDF
    assert got.headers["content-type"] == "application/pdf"
    assert "no-store" in got.headers["cache-control"]
    disposition = got.headers["content-disposition"]
    assert disposition.startswith('inline; filename="attachment.pdf"')
    assert unquote(disposition.split("filename*=UTF-8''")[1]) == "ใบกำกับภาษี INV-6812.pdf"

    listed = _files(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    assert listed == {"items": [attachment], "can_add": True, "can_remove": True, "max_files": MAX_FILES}
    audit = db_session.execute(select(AuditLog).where(AuditLog.action == "ATTACH_FILE")
                               .order_by(AuditLog.id.desc()).limit(1)).scalar_one()
    assert (audit.table_name, audit.record_id, audit.username) == ("supplier_bills", bill["id"], admin_user.username)
    assert audit.description.startswith(f"{bill['bill_number']}: attached ใบกำกับภาษี INV-6812.pdf")


def test_a_phone_photo_is_made_smaller_upright_and_anonymous(client, admin_headers, bill):
    exif = Image.Exif()
    exif[0x0112] = 6  # taken with the phone turned
    exif[0x010F] = "PhoneMaker"
    photo = _photo((4000, 3000), exif=exif, quality=95)
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], photo, name="IMG_0001.HEIC.jpeg")
    assert attachment["file_name"] == "IMG_0001.HEIC.jpg"
    assert attachment["original_size"] == len(photo)
    stored = _image(client, admin_headers, attachment)
    assert stored.size == (PHOTO_MAX_SIDE * 3 // 4, PHOTO_MAX_SIDE)
    assert not stored.getexif() and b"PhoneMaker" not in stored.tobytes()


@pytest.mark.parametrize("content", [
    _photo(fmt="WEBP"),
    _photo(fmt="PNG", mode="RGBA", color=(200, 30, 30, 255)),
    _photo(fmt="PNG", mode="P", color=1),
    _photo(fmt="JPEG", mode="CMYK", color=(0, 200, 200, 40)),
], ids=["webp", "png", "palette-png", "cmyk-jpeg"])
def test_other_photo_kinds_become_a_jpeg(client, admin_headers, bill, content):
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], content, name="slip")
    assert attachment["file_name"] == "slip.jpg"
    assert _image(client, admin_headers, attachment).size == (60, 40)


def test_a_transparent_picture_gets_white_paper(client, admin_headers, bill):
    clear = _photo(fmt="PNG", mode="RGBA", color=(0, 0, 0, 0))
    stored = _image(client, admin_headers, _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], clear))
    assert min(stored.getpixel((5, 5))) >= 250


@pytest.mark.parametrize("content,code,words", [
    (b"", 422, "empty"),
    (b"<html><script>alert(1)</script></html>", 422, "readable PDF, JPG, PNG or WebP"),
    (_photo()[:200], 422, "readable PDF, JPG, PNG or WebP"),
    (_photo(fmt="GIF", mode="P", color=1), 422, "readable PDF, JPG, PNG or WebP"),
], ids=["empty", "html", "cut-off", "gif"])
def test_a_file_is_what_its_bytes_say(client, admin_headers, bill, content, code, words):
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], content, "x.pdf"), code, words)
    assert _files(client, admin_headers, "SUPPLIER_BILL", bill["id"])["items"] == []


def test_size_limits(client, admin_headers, bill, monkeypatch):
    largest = PDF.ljust(10 * 1024 * 1024, b" ")
    assert _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], largest)["byte_size"] == len(largest)
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], largest + b" "), 413, "larger than 10 MB")
    monkeypatch.setattr(attachment_service, "PHOTO_MAX_PIXELS", 60 * 40 - 1)
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], _photo()), 422, "too many pixels")


@pytest.mark.parametrize("name,expected", [
    ("..\\..\\C:\\bills\\ใบเสร็จ.PDF", "ใบเสร็จ.pdf"),
    ("../../etc/passwd", "passwd.pdf"),
    ('a"\r\nSet-Cookie: x=1.pdf', 'a"Set-Cookie: x=1.pdf'),
    ("บิล 1.5.2027", "บิล 1.5.pdf"),
    (".pdf", "pdf.pdf"),
    ("", "file.pdf"),
    (None, "file.pdf"),
    ("ก" * 300 + ".pdf", "ก" * 196 + ".pdf"),
], ids=["windows-path", "unix-path", "header", "dots", "only-ending", "empty", "none", "long"])
def test_file_names_are_cleaned(name, expected):
    assert clean_file_name(name, "application/pdf") == expected


# ---------------------------------------------------------------- the document


def test_the_same_file_twice_and_too_many_files(client, admin_headers, bill):
    _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf(0))
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf(0), "other name.pdf"), 409,
             "already attached")
    for i in range(1, MAX_FILES):
        _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf(i))
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf("one more")), 409, "at most 10 files")


def test_two_uploads_at_once_cannot_both_take_the_last_place(client, admin_headers, bill, monkeypatch):
    monkeypatch.setattr(attachment_service, "MAX_FILES", 1)
    with ThreadPoolExecutor(4) as pool:
        codes = sorted(pool.map(
            lambda i: _attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf(i)).status_code, range(4)))
    assert codes == [201, 409, 409, 409]


def test_the_same_file_on_another_bill_is_pointed_out(client, admin_headers, supplier):  # noqa: F811
    first, second, draft = (payables._bill(client, admin_headers, supplier, LINES, issue=issue)
                            for issue in (True, True, False))
    content = _pdf(first["bill_number"])
    for document in (first, second, draft):
        latest = _attached(client, admin_headers, "SUPPLIER_BILL", document["id"], content)
    numbers = [{"document_type": "SUPPLIER_BILL", "id": b["id"], "number": b["bill_number"]} for b in (first, second, draft)]
    assert latest["also_on"] == numbers[:2]
    assert _files(client, admin_headers, "SUPPLIER_BILL", first["id"])["items"][0]["also_on"] == numbers[1:]
    # A void bill entered again with the same paper is the right way to correct it.
    assert client.post(f"{payables.BILLS}/{first['id']}/void", headers=admin_headers,
                       json={"reason": "คีย์ผิด"}).status_code == 200
    assert _files(client, admin_headers, "SUPPLIER_BILL", second["id"])["items"][0]["also_on"] == numbers[2:]
    # Its paid slip on a voucher is a different kind of document: nothing to point out.
    voucher = payables._pay(client, admin_headers, supplier, [{"supplier_bill_id": second["id"], "amount": "500.00"}])
    assert voucher.status_code == 201, voucher.text
    assert _attached(client, admin_headers, "PAYMENT_VOUCHER", voucher.json()["data"]["id"], content)["also_on"] == []


def test_a_void_document_keeps_its_files_and_takes_no_more(client, admin_headers, bill, db_session):
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    client.post(f"{payables.BILLS}/{bill['id']}/void", headers=admin_headers, json={"reason": "ผิด"})
    _refused(_attach(client, admin_headers, "SUPPLIER_BILL", bill["id"], _pdf(2)), 409, "void")
    listed = _files(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    assert [a["id"] for a in listed["items"]] == [attachment["id"]] and listed["can_add"] is False

    removed = client.delete(f"{URL}/{attachment['id']}", headers=admin_headers)
    assert removed.status_code == 200 and removed.json()["data"] == {"id": attachment["id"], "deleted": True}
    assert client.delete(f"{URL}/{attachment['id']}", headers=admin_headers).status_code == 404
    audit = db_session.execute(select(AuditLog).where(AuditLog.action == "REMOVE_FILE")
                               .order_by(AuditLog.id.desc()).limit(1)).scalar_one()
    assert audit.record_id == bill["id"] and f"{bill['bill_number']}: removed บิล.pdf" in audit.description


def test_two_removals_at_once_remove_and_log_once(client, admin_headers, bill, db_session):
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    with ThreadPoolExecutor(3) as pool:
        codes = sorted(pool.map(
            lambda _: client.delete(f"{URL}/{attachment['id']}", headers=admin_headers).status_code, range(3)))
    assert codes == [200, 404, 404]
    assert db_session.scalar(select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "REMOVE_FILE", AuditLog.table_name == "supplier_bills",
        AuditLog.record_id == bill["id"])) == 1


def test_deleting_a_draft_bill_takes_its_files_with_it(client, admin_headers, supplier, db_session):  # noqa: F811
    draft = payables._bill(client, admin_headers, supplier, LINES, issue=False)
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", draft["id"])
    assert client.delete(f"{payables.BILLS}/{draft['id']}", headers=admin_headers).status_code == 200
    assert db_session.get(DocumentAttachment, attachment["id"]) is None
    audit = db_session.execute(select(AuditLog).where(
        AuditLog.action == "DELETE_SUPPLIER_BILL", AuditLog.record_id == draft["id"])).scalar_one()
    assert audit.description.endswith("1 attached file(s) removed with it")


def test_receipts_and_vouchers_show_how_many_files_they_have(client, admin_headers, make_order, customer,  # noqa: F811
                                                             supplier):  # noqa: F811
    invoice = _issued(client, admin_headers, make_order())
    receipt = payments._paid(client, admin_headers, customer.id, [(invoice["id"], "10.00")])
    bill = payables._bill(client, admin_headers, supplier, LINES)
    voucher = payables._pay(client, admin_headers, supplier,
                            [{"supplier_bill_id": bill["id"], "amount": "100.00"}]).json()["data"]
    for kind, url, document, files in (("PAYMENT_RECEIPT", payments.RC, receipt, 2),
                                       ("PAYMENT_VOUCHER", payables.PV, voucher, 1),
                                       ("SUPPLIER_BILL", payables.BILLS, bill, 0)):
        for i in range(files):
            _attached(client, admin_headers, kind, document["id"], _pdf(i))
        rows = client.get(url, headers=admin_headers, params={"page_size": 100}).json()["data"]["items"]
        assert {r["id"]: r["attachment_count"] for r in rows}[document["id"]] == files


def test_an_entry_made_by_hand_holds_files_but_a_document_entry_does_not(client, admin_headers, books,  # noqa: F811
                                                                         db_session, admin_user):
    entry = _manual(client, admin_headers, books).json()["data"]
    attachment = _attached(client, admin_headers, "JOURNAL_ENTRY", entry["id"])
    again = _manual(client, admin_headers, books).json()["data"]
    assert _attached(client, admin_headers, "JOURNAL_ENTRY", again["id"])["also_on"] == [
        {"document_type": "JOURNAL_ENTRY", "id": entry["id"], "number": entry["entry_number"]}]
    # Taken back and entered again with the same receipt: nothing to point out.
    assert client.post(f"/api/v1/gl/journal-entries/{entry['id']}/reverse", headers=admin_headers,
                       json={"entry_date": "2027-01-31", "reason": "ผิดบัญชี"}).status_code in (200, 201)
    assert _files(client, admin_headers, "JOURNAL_ENTRY", again["id"])["items"][0]["also_on"] == []
    assert _files(client, admin_headers, "JOURNAL_ENTRY", entry["id"])["items"][0]["id"] == attachment["id"]
    rows = client.get("/api/v1/gl/journal-entries", headers=admin_headers).json()["data"]["items"]
    assert sorted(r["attachment_count"] for r in rows) == [0, 1, 1]

    from_document = post_entry(db_session, entry_date=date(2027, 1, 31), description="INV", source_type="INVOICE",
                               source_id=1, user=admin_user, lines=[
                                   Posting(account_id=books["1103"], debit=1), Posting(account_id=books["3001"], credit=1)])
    db_session.commit()
    _refused(_attach(client, admin_headers, "JOURNAL_ENTRY", from_document.id), 409, "attach the file to that document")
    assert _files(client, admin_headers, "JOURNAL_ENTRY", from_document.id)["can_add"] is False


# ---------------------------------------------------------------- transfer slips


def _slip(reference, *, size=(1170, 2532), fmt="PNG", bank="014") -> bytes:
    out = io.BytesIO()
    slip_photo(slip_text(bank, reference), size=size).save(out, format=fmt)
    return out.getvalue()


def _money_documents(client, headers, make_order, customer, supplier, books, *, reference=None):  # noqa: F811
    invoice = _issued(client, headers, make_order())
    receipt = client.post(payments.RC, headers=headers, json={
        "customer_id": customer.id, "received_date": invoice["issue_date"], "method": "TRANSFER", "reference": reference,
        "client_request_id": uuid.uuid4().hex, "allocations": [{"invoice_id": invoice["id"], "amount": "10.00"}]})
    assert receipt.status_code == 201, receipt.text
    bill = payables._bill(client, headers, supplier, LINES)
    voucher = payables._pay(client, headers, supplier, [{"supplier_bill_id": bill["id"], "amount": "100.00"}])
    entry = _manual(client, headers, books)
    return receipt.json()["data"], voucher.json()["data"], entry.json()["data"], bill


def test_one_slip_is_recognised_on_every_money_document(client, admin_headers, make_order, customer,  # noqa: F811
                                                        supplier, books, db_session):  # noqa: F811
    reference = f"SCB{uuid.uuid4().hex[:17].upper()}"
    receipt, voucher, entry, bill = _money_documents(client, admin_headers, make_order, customer, supplier, books)
    slip = {"bank": "014", "reference": reference}

    # A bill may hold the slip that paid it: it isn't read there and warns nobody.
    on_bill = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"], _slip(reference), name="slip.png")
    assert on_bill["slip"] is None
    first = _attached(client, admin_headers, "PAYMENT_VOUCHER", voucher["id"], _slip(reference), name="slip.png")
    assert (first["slip"], first["also_on"]) == (slip, [])
    # Another photo of the same slip, so another file.
    again = _attached(client, admin_headers, "JOURNAL_ENTRY", entry["id"], _slip(reference, size=(720, 1500), fmt="JPEG"),
                      name="again.jpg")
    pv = {"document_type": "PAYMENT_VOUCHER", "id": voucher["id"], "number": voucher["voucher_number"]}
    jv = {"document_type": "JOURNAL_ENTRY", "id": entry["id"], "number": entry["entry_number"]}
    assert (again["slip"], again["also_on"]) == (slip, [pv])
    assert _files(client, admin_headers, "PAYMENT_VOUCHER", voucher["id"])["items"][0]["also_on"] == [jv]
    # The very same file on a third document names each document once.
    same = _attached(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"], _slip(reference), name="slip.png")
    assert same["also_on"] == [pv, jv]
    audit = db_session.execute(select(AuditLog).where(AuditLog.action == "ATTACH_FILE")
                               .order_by(AuditLog.id.desc()).limit(1)).scalar_one()
    assert audit.description.endswith(f", slip 014 {reference}")

    # A void document no longer counts.
    assert client.post(f"{payables.PV}/{voucher['id']}/void", headers=admin_headers,
                       json={"reason": "ผิด"}).status_code == 200
    assert _files(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"])["items"][0]["also_on"] == [jv]


def test_a_slip_is_read_before_the_document_exists(client, admin_headers, make_order, customer, supplier,  # noqa: F811
                                                   books, db_session):  # noqa: F811
    reference = f"kb{uuid.uuid4().hex[:18]}"

    def read(content, name="slip.png"):
        response = client.post(f"{URL}/slip", headers=admin_headers, files={"file": (name, content, "image/png")})
        assert response.status_code == 200, response.text
        return response.json()["data"]

    before = db_session.scalar(select(func.count()).select_from(DocumentAttachment))
    assert read(_slip(reference)) == {"slip": {"bank": "014", "reference": reference}, "also_on": []}
    # Someone typed the reference in and attached nothing.
    receipt, *_ = _money_documents(client, admin_headers, make_order, customer, supplier, books,
                                   reference=f" {reference.upper()} ")
    rc = {"document_type": "PAYMENT_RECEIPT", "id": receipt["id"], "number": receipt["receipt_number"]}
    assert read(_slip(reference))["also_on"] == [rc]
    assert _attached(client, admin_headers, "PAYMENT_RECEIPT", receipt["id"], _slip(reference))["also_on"] == []
    for content in (_photo(), PDF):
        assert read(content) == {"slip": None, "also_on": []}
    assert db_session.scalar(select(func.count()).select_from(DocumentAttachment)) == before + 1


def test_reading_a_slip_is_admin_only_and_checks_the_file(client, admin_headers, warehouse_headers):
    def read(headers, content):
        return client.post(f"{URL}/slip", headers=headers, files={"file": ("x.jpg", content, "image/jpeg")})

    assert read(warehouse_headers, _photo()).status_code == 403
    assert read({}, _photo()).status_code == 401
    _refused(read(admin_headers, b"not a photo"), 422, "readable PDF, JPG, PNG or WebP")
    _refused(read(admin_headers, b""), 422, "empty")


# ---------------------------------------------------------------- who


def test_finance_files_are_admin_only(client, admin_headers, warehouse_headers, bill):
    attachment = _attached(client, admin_headers, "SUPPLIER_BILL", bill["id"])
    for response in (
        _attach(client, warehouse_headers, "SUPPLIER_BILL", bill["id"], _pdf(1)),
        client.get(URL, headers=warehouse_headers, params={"document_type": "SUPPLIER_BILL", "document_id": bill["id"]}),
        client.get(f"{URL}/{attachment['id']}/file", headers=warehouse_headers),
        client.delete(f"{URL}/{attachment['id']}", headers=warehouse_headers),
    ):
        assert response.status_code == 403, response.text
    assert client.get(f"{URL}/{attachment['id']}/file").status_code == 401


def test_a_stock_adjustment_is_open_to_its_requester_and_admins(client, admin_headers, warehouse_headers, db_session):
    product = _create_product(client, admin_headers)
    created = _create_request(client, warehouse_headers, product_id=product["id"], observed="0.000", requested="5.000")
    assert created.status_code == 201, created.text
    request = created.json()["data"]
    photo = _attached(client, warehouse_headers, "STOCK_ADJUSTMENT", request["id"], _photo(), name="ของเสีย.jpg")
    assert photo["also_on"] == []
    assert _image(client, admin_headers, photo).size == (60, 40)
    mine = _files(client, warehouse_headers, "STOCK_ADJUSTMENT", request["id"])
    assert (len(mine["items"]), mine["can_add"], mine["can_remove"]) == (1, True, False)
    assert client.delete(f"{URL}/{photo['id']}", headers=warehouse_headers).status_code == 403

    other = _mint_db_user(db_session, "other")
    other_headers = {"Authorization": f"Bearer {create_access_token({'sub': str(other.id)})}"}
    _refused(client.get(f"{URL}/{photo['id']}/file", headers=other_headers), 403, "your own requests")
    _refused(_attach(client, other_headers, "STOCK_ADJUSTMENT", request["id"]), 403, "your own requests")

    rows = client.get("/api/v1/stock-adjustment-requests", headers=warehouse_headers,
                      params={"page_size": 100}).json()["data"]["items"]
    assert {r["id"]: r["attachment_count"] for r in rows}[request["id"]] == 1
    client.post(f"/api/v1/stock-adjustment-requests/{request['id']}/reject", headers=admin_headers,
                json={"rejection_reason": "นับใหม่"})
    _refused(_attach(client, warehouse_headers, "STOCK_ADJUSTMENT", request["id"]), 409, "no longer pending")
    assert _files(client, warehouse_headers, "STOCK_ADJUSTMENT", request["id"])["can_add"] is False


@pytest.mark.parametrize("kind", attachment_service.OWNERS)
def test_missing_documents_and_files(client, admin_headers, kind):
    missing = 2147483647
    _refused(client.get(URL, headers=admin_headers, params={"document_type": kind, "document_id": missing}), 404,
             "not found")
    _refused(_attach(client, admin_headers, kind, missing), 404, "not found")
    assert client.get(URL, headers=admin_headers, params={"document_type": "INVOICE", "document_id": 1}).status_code == 422
