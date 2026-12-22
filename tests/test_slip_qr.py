"""GL4 step 2: the QR of a transfer slip, as text and on photos."""
import io
from decimal import Decimal

import pytest
import qrcode
from PIL import Image, ImageFilter

from app.services.promptpay import crc16, payload
from app.services.slip_qr import TRUEMONEY, Slip, parse, read

# From the README of nuttakulsv/promptpay-slip-parser: someone else's code made it, so it checks ours.
EXAMPLE = "004100060000010103014022000111222233344ABCD125102TH910417DF"


def slip_text(bank="004", reference="015356123456BPP01234", api="000001") -> str:
    inner = f"0006{api}0103{bank}02{len(reference):02d}{reference}"
    body = f"00{len(inner):02d}{inner}5102TH9104"
    return body + crc16(body)


def truemoney_text(reference="50001234567890") -> str:
    inner = f"0002010102010203P2P03{len(reference):02d}{reference}040822122026"
    body = f"00{len(inner):02d}{inner}9104"
    return body + crc16(body).lower()


def slip_photo(*texts: str, size=(1170, 2532), box=5) -> Image.Image:
    """A phone screenshot with these QR codes under each other, bottom right."""
    photo = Image.new("RGB", size, (225, 245, 235))
    top = size[1] - 60
    for text in reversed(texts):
        code = qrcode.make(text, box_size=box, border=3).convert("RGB")
        top -= code.height + 40
        photo.paste(code, (size[0] - code.width - 60, top))
    return photo


# ---------------------------------------------------------------- the text


def test_bank_and_reference():
    assert parse(EXAMPLE) == Slip("014", "00111222233344ABCD12")
    assert parse(f"  {slip_text()}\n") == Slip("004", "015356123456BPP01234")
    assert parse(truemoney_text()) == Slip(TRUEMONEY, "50001234567890")


def test_a_checksum_printed_without_its_leading_zeros():
    for number in range(400):
        text = slip_text(reference=f"REF{number:08d}")
        if text[-4] == "0":
            assert parse(text[:-4] + text[-4:].lstrip("0")) == Slip("004", f"REF{number:08d}")
            break
    else:
        pytest.fail("no example found")


@pytest.mark.parametrize("text", [
    "", "9104", "https://example.com/slip", "0" * 60,
    payload("0812345678", Decimal("100.00")),    # a request to be paid, not a slip
    EXAMPLE.replace("ABCD", "ABCE"),             # misread or edited
    EXAMPLE[:-4] + "ZZZZ", EXAMPLE[:-4],
    slip_text(bank="14A"), slip_text(reference="AB"), slip_text().replace("BPP", "ก๒๓"),
    slip_text(api="000009"),
], ids=range(12))
def test_anything_else_is_not_a_slip(text):
    assert parse(text) is None


def test_lengths_that_do_not_add_up_are_refused():
    body = "0041000600000101030140230011122223334" + "5102TH9104"
    assert parse(body + crc16(body)) is None
    twice = "0006000001" * 2
    body = f"00{len(twice)}{twice}5102TH9104"
    assert parse(body + crc16(body)) is None


# ---------------------------------------------------------------- the photo


def _sent_again(photo: Image.Image, width: int, quality: int) -> Image.Image:
    """As a chat app passes it on: smaller and compressed harder."""
    out = io.BytesIO()
    photo.resize((width, photo.height * width // photo.width), Image.Resampling.BILINEAR).save(
        out, format="JPEG", quality=quality)
    return Image.open(io.BytesIO(out.getvalue()))


@pytest.mark.parametrize("change", [
    lambda p: p,
    lambda p: _sent_again(p, 720, 50),
    lambda p: p.rotate(90, expand=True),
    lambda p: p.rotate(7, expand=True, fillcolor="white").filter(ImageFilter.GaussianBlur(1)),
    lambda p: p.convert("L"),
], ids=["screenshot", "chat", "sideways", "tilted-blurred", "grey"])
def test_reads_the_slip_from_a_photo(change):
    assert read(change(slip_photo(EXAMPLE))) == parse(EXAMPLE)


def test_other_codes_on_the_photo_are_passed_over():
    advert, request = "https://example.com/promotion", payload("0812345678", Decimal("100.00"))
    assert read(slip_photo(advert, EXAMPLE, request)) == parse(EXAMPLE)
    assert read(slip_photo(advert, request)) is None
    assert read(Image.new("RGB", (40, 30), "white")) is None
