"""UI pack 3b: company logo upload (stored in the database) and printed on documents."""
import io
import random
import re
from decimal import Decimal
from uuid import uuid4

import pytest
from PIL import Image
from sqlalchemy import text

from app.models import Customer, Product
from app.services.company_profile_service import LOGO_MAX_SIDE, normalize_logo
from app.services.quotation_pdf import LOGO_MAX_HEIGHT, LOGO_MAX_WIDTH, logo_flowable, logo_for_print
from tests.conftest import TestingSessionLocal

LOGO = "/api/v1/company-profile/logo"
PROFILE = "/api/v1/company-profile"


def _image(fmt: str = "PNG", size=(400, 120), mode="RGBA", color=(29, 88, 214, 255), **save) -> bytes:
    image = Image.new(mode, size, color if mode != "RGB" else color[:3])
    out = io.BytesIO()
    image.save(out, format=fmt, **save)
    return out.getvalue()


def _upload(client, headers, content: bytes, content_type: str = "image/png", name: str = "logo.png"):
    return client.put(LOGO, headers=headers, files={"file": (name, content, content_type)})


@pytest.fixture(autouse=True)
def no_logo():
    """The logo is a single row shared by the whole test session: start and end without one."""
    def clear():
        with TestingSessionLocal() as db:
            db.execute(text("DELETE FROM company_logo"))
            db.commit()
    clear()
    yield
    clear()


def test_admin_uploads_logo_and_signed_in_users_can_read_it(client, admin_headers, warehouse_headers, db_session):
    response = _upload(client, admin_headers, _image())
    assert response.status_code == 200, response.text
    logo = response.json()["data"]["logo"]
    assert (logo["width"], logo["height"]) == (400, 120)
    assert logo["byte_size"] > 0 and logo["updated_at"]

    for headers in (admin_headers, warehouse_headers):
        got = client.get(LOGO, headers=headers)
        assert got.status_code == 200
        assert got.headers["content-type"] == "image/png"
        assert "no-store" in got.headers["cache-control"]
        assert got.content.startswith(b"\x89PNG\r\n\x1a\n")

    assert client.get(PROFILE, headers=warehouse_headers).json()["data"]["logo"]["width"] == 400
    audit = db_session.execute(text(
        "SELECT action, description FROM audit_logs WHERE table_name = 'company_logo' ORDER BY id DESC LIMIT 1"
    )).one()
    assert audit.action == "CREATE_COMPANY_LOGO"
    assert audit.description.startswith("PNG 400x120")


def test_logo_needs_sign_in(client):
    assert client.get(LOGO).status_code == 401


def test_replacing_and_removing_the_logo(client, admin_headers, db_session):
    assert _upload(client, admin_headers, _image()).status_code == 200
    replaced = _upload(client, admin_headers, _image(size=(200, 200)))
    assert replaced.json()["data"]["logo"]["width"] == 200
    assert db_session.execute(text("SELECT count(*) FROM company_logo")).scalar() == 1

    removed = client.delete(LOGO, headers=admin_headers)
    assert removed.status_code == 200
    assert removed.json()["data"]["logo"] is None
    assert client.get(LOGO, headers=admin_headers).status_code == 404
    # Removing again is harmless.
    assert client.delete(LOGO, headers=admin_headers).status_code == 200

    actions = db_session.execute(text(
        "SELECT action FROM audit_logs WHERE table_name = 'company_logo' ORDER BY id DESC LIMIT 3"
    )).scalars().all()
    assert actions == ["DELETE_COMPANY_LOGO", "UPDATE_COMPANY_LOGO", "CREATE_COMPANY_LOGO"]


def test_warehouse_users_cannot_change_the_logo(client, warehouse_headers):
    assert _upload(client, warehouse_headers, _image()).status_code == 403
    assert client.delete(LOGO, headers=warehouse_headers).status_code == 403


def test_jpeg_and_webp_are_stored_as_png(client, admin_headers):
    for fmt, content_type in (("JPEG", "image/jpeg"), ("WEBP", "image/webp")):
        response = _upload(client, admin_headers, _image(fmt, mode="RGB"), content_type, f"logo.{fmt.lower()}")
        assert response.status_code == 200, response.text
        stored = client.get(LOGO, headers=admin_headers).content
        with Image.open(io.BytesIO(stored)) as image:
            assert image.format == "PNG"
            assert image.mode == "RGB"


def test_a_phone_photo_with_a_second_picture_is_accepted(client, admin_headers):
    """Phones save some JPEGs with a depth or HDR picture behind the photo; Pillow calls the file MPO."""
    out = io.BytesIO()
    Image.new("RGB", (300, 100), (200, 30, 30)).save(
        out, format="MPO", save_all=True, append_images=[Image.new("RGB", (30, 10), (0, 0, 200))])
    with Image.open(io.BytesIO(out.getvalue())) as photo:
        assert photo.format == "MPO"
    response = _upload(client, admin_headers, out.getvalue(), "image/jpeg", "logo.jpg")
    assert response.status_code == 200, response.text
    with Image.open(io.BytesIO(client.get(LOGO, headers=admin_headers).content)) as image:
        assert image.format == "PNG" and image.size == (300, 100)
        assert image.getpixel((150, 50))[0] > 150


def test_large_logo_is_shrunk_and_transparency_kept():
    png, width, height = normalize_logo(_image(size=(3000, 1000), color=(0, 0, 0, 0)))
    assert (width, height) == (LOGO_MAX_SIDE, 400)
    with Image.open(io.BytesIO(png)) as image:
        assert image.mode == "RGBA"
        assert image.getpixel((10, 10))[3] == 0


def test_photo_rotation_is_applied_and_metadata_dropped():
    image = Image.new("RGB", (300, 100), (200, 30, 30))
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees when shown
    exif[0x010F] = "PhoneMaker"
    out = io.BytesIO()
    image.save(out, format="JPEG", exif=exif.tobytes())
    png, width, height = normalize_logo(out.getvalue())
    assert (width, height) == (100, 300)
    with Image.open(io.BytesIO(png)) as stored:
        assert not stored.getexif()


@pytest.mark.parametrize("content,content_type,status", [
    (b"not an image at all", "image/png", 400),
    (b"", "image/png", 400),
    (b"%PDF-1.7", "application/pdf", 400),
    (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml", 400),
])
def test_unusable_files_are_refused(client, admin_headers, content, content_type, status):
    assert _upload(client, admin_headers, content, content_type).status_code == status
    assert client.get(LOGO, headers=admin_headers).status_code == 404


def test_gif_with_an_image_content_type_is_refused(client, admin_headers):
    response = _upload(client, admin_headers, _image("GIF", mode="RGB"), "image/png")
    assert response.status_code == 400
    assert "PNG, JPEG or WebP" in response.text


def test_file_over_two_megabytes_is_refused(client, admin_headers, monkeypatch):
    import app.services.company_profile_service as service

    monkeypatch.setattr(service, "LOGO_MAX_UPLOAD_BYTES", 1000)
    response = _upload(client, admin_headers, _image(size=(800, 800), mode="RGB", color=(1, 2, 3)) + b"\0" * 2000)
    assert response.status_code == 413


def test_too_many_pixels_is_refused_before_decoding(monkeypatch):
    import app.services.company_profile_service as service
    from fastapi import HTTPException

    monkeypatch.setattr(service, "LOGO_MAX_SOURCE_PIXELS", 100)
    with pytest.raises(HTTPException) as caught:
        normalize_logo(_image(size=(20, 20)))
    assert caught.value.status_code == 400


# ---------------------------------------------------------------- printed on documents


def _image_count(pdf: bytes) -> int:
    return len(re.findall(rb"/Subtype\s*/Image", pdf))


def test_logo_box_keeps_proportions_and_ignores_broken_bytes():
    wide = logo_flowable(_image(size=(1200, 100)))
    assert wide.drawWidth == pytest.approx(LOGO_MAX_WIDTH)
    assert wide.drawHeight == pytest.approx(LOGO_MAX_WIDTH / 12)
    tall = logo_flowable(_image(size=(100, 400)))
    assert tall.drawHeight == pytest.approx(LOGO_MAX_HEIGHT)
    assert logo_flowable(b"broken") is None
    assert logo_flowable(None) is None


def _detailed_logo(size=(1200, 1200), patch=480) -> bytes:
    """A 1200 px RGBA logo of about 1 MB (a detailed patch that does not compress), like the Owner's on UAT."""
    image = Image.new("RGBA", size, (29, 88, 214, 255))
    noise = Image.frombytes("RGBA", (patch, patch), random.Random(7).randbytes(patch * patch * 4))
    image.paste(noise, (100, 100))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def test_logo_is_shrunk_to_the_printed_box_before_it_is_embedded():
    """UAT rc.14: a 1200 px logo made every PDF about 1.4 MB. The box needs at most ~531 x 189 px."""
    big = _detailed_logo()
    printed, width, height = logo_for_print(big)
    assert (width, height) == (1200, 1200)
    with Image.open(io.BytesIO(printed)) as small:
        assert small.size == (189, 189)  # 16 mm at 300 dpi; square logo, so the height decides
        assert small.mode == "RGBA"  # transparency kept
    assert len(big) > 800_000
    assert len(printed) < len(big) / 4
    wide, _, _ = logo_for_print(_image(size=(1200, 100)))
    with Image.open(io.BytesIO(wide)) as small:
        assert small.size == (531, 44)  # 45 mm at 300 dpi; proportions kept
    already_small = _image(size=(120, 40))
    assert logo_for_print(already_small)[0] is already_small
    # the drawn size in the PDF does not change
    image = logo_flowable(big)
    assert image.drawHeight == pytest.approx(LOGO_MAX_HEIGHT)
    assert image.drawWidth == pytest.approx(LOGO_MAX_HEIGHT)


def test_a_large_logo_keeps_the_pdf_small(client, admin_headers, db_session):
    customer = Customer(customer_name=f"ลูกค้าโลโก้ใหญ่ {uuid4().hex[:6]}", address="1 ถนนสุขุมวิท")
    product = Product(sku=f"LG-{uuid4().hex[:10]}", product_name="สินค้า", price=Decimal("10.00"), stock_qty=0)
    db_session.add_all([customer, product])
    db_session.commit()
    draft = client.post("/api/v1/quotations", json={
        "customer_id": customer.id, "items": [{"product_id": product.id, "quantity": "1", "unit_price": "10"}],
    }, headers=admin_headers).json()["data"]
    assert _upload(client, admin_headers, _detailed_logo()).status_code == 200
    pdf = client.get(f"/api/v1/quotations/{draft['id']}/pdf", headers=admin_headers)
    assert pdf.status_code == 200
    assert _image_count(pdf.content) >= 1
    widths = [int(w) for w in re.findall(rb"/Width (\d+)", pdf.content)]
    assert widths and max(widths) <= 531
    assert len(pdf.content) < 400_000


def test_quotation_pdf_prints_the_current_logo(client, admin_headers, db_session):
    customer = Customer(customer_name=f"ลูกค้าโลโก้ {uuid4().hex[:6]}", address="1 ถนนสุขุมวิท")
    product = Product(sku=f"LG-{uuid4().hex[:10]}", product_name="สินค้า", price=Decimal("10.00"), stock_qty=0)
    db_session.add_all([customer, product])
    db_session.commit()
    draft = client.post("/api/v1/quotations", json={
        "customer_id": customer.id, "items": [{"product_id": product.id, "quantity": "1", "unit_price": "10"}],
    }, headers=admin_headers).json()["data"]
    assert client.post(f"/api/v1/quotations/{draft['id']}/issue", headers=admin_headers).status_code == 200

    without = client.get(f"/api/v1/quotations/{draft['id']}/pdf", headers=admin_headers)
    assert without.status_code == 200
    assert _image_count(without.content) == 0

    assert _upload(client, admin_headers, _image()).status_code == 200
    with_logo = client.get(f"/api/v1/quotations/{draft['id']}/pdf", headers=admin_headers)
    assert with_logo.status_code == 200
    # The document was issued before the logo existed; a reprint shows today's logo.
    assert _image_count(with_logo.content) >= 1
