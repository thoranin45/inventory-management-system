"""GL4 step 2: the small QR printed on a Thai bank transfer slip.

It holds the sending bank and the bank's reference of the transfer, and
nothing else: no amount, no names, no day. That makes it exact for two jobs,
filling in the reference and noticing that one slip was used twice.

**It does not prove that money arrived.** The checksum catches a misread QR,
not a forged one, and nothing here asks a bank. The bank statement does
(docs/bank-statements.md).

The text is EMVCo tag-length-value, like the PromptPay QR (promptpay.py):

    00 41 [00 06 000001] [01 03 bank] [02 20 reference]  51 02 TH  91 04 CRC

A TrueMoney Wallet slip differs: ``00``/``01`` are both ``01``, ``03`` is the
transaction id, there is no ``51`` and the CRC is in lower case.
"""
import re
from dataclasses import dataclass

import zxingcpp
from PIL import Image

from app.services.promptpay import crc16

TRUEMONEY = "TMN"  # not a bank, so it has no three-digit code
REFERENCE_MAX = 99  # the length field has two digits
_REFERENCE = re.compile(r"[!-~]{6,%d}" % REFERENCE_MAX)


@dataclass(frozen=True)
class Slip:
    """``bank`` is the Bank of Thailand's three-digit code of the sending bank, or TRUEMONEY."""

    bank: str
    reference: str


def _tags(text: str) -> dict[str, str] | None:
    """One level of tag-length-value, or None when the lengths don't add up."""
    found: dict[str, str] = {}
    at = 0
    while at < len(text):
        tag, size = text[at:at + 2], text[at + 2:at + 4]
        if not (len(size) == 2 and (tag + size).isascii() and (tag + size).isdigit()):
            return None
        value = text[at + 4:at + 4 + int(size)]
        if len(value) != int(size) or tag in found:
            return None
        found[tag] = value
        at += 4 + int(size)
    return found


def parse(text: str) -> Slip | None:
    """The slip a QR's text describes; None for any other QR (a PromptPay request, a link)."""
    body, mark, crc = text.strip().rpartition("9104")
    # Some bank apps leave out the zeros in front of the checksum.
    if not mark or not body.isascii() or not re.fullmatch(r"[0-9A-Fa-f]{1,4}", crc):
        return None
    if crc16(body + mark) != crc.upper().zfill(4):
        return None
    outer = _tags(body)
    inner = _tags(outer.get("00", "")) if outer else None
    if not inner:
        return None
    if inner.get("00") == "000001":
        bank, reference = inner.get("01", ""), inner.get("02", "")
        if not re.fullmatch(r"[0-9]{3}", bank):
            return None
    elif (inner.get("00"), inner.get("01")) == ("01", "01"):
        bank, reference = TRUEMONEY, inner.get("03", "")
    else:
        return None
    return Slip(bank, reference) if _REFERENCE.fullmatch(reference) else None


def read(image: Image.Image) -> Slip | None:
    """The first slip found on a photo. Its other QR codes (an advert, the shop's PromptPay) are passed over."""
    for code in zxingcpp.read_barcodes(image.convert("L"), formats=zxingcpp.BarcodeFormat.QRCode):
        if slip := parse(code.text):
            return slip
    return None
