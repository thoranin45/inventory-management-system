"""I3: PromptPay payment QR (Thai QR Payment, EMVCo merchant-presented mode).

The payload is the text a banking app reads from the QR: a list of
``ID + length + value`` fields with a CRC-16 at the end. A QR with an amount
("dynamic", point of initiation 12) makes the app fill in the amount; the app
then shows the name the bank account is registered under, which the payer
should check before paying.

Field layout follows the open-source ``promptpay-qr`` library (MIT,
github.com/dtinth/promptpay-qr); its published test vectors are in
tests/test_promptpay.py.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from io import BytesIO

import qrcode
from qrcode.constants import ERROR_CORRECT_M

GUID_PROMPTPAY = "A000000677010111"
_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")
# Field 54 (amount) holds at most 13 characters: up to 9,999,999,999.99.
MAX_AMOUNT = Decimal("9999999999.99")
SATANG = Decimal("0.01")


def to_satang(amount) -> Decimal:
    return Decimal(amount).quantize(SATANG, rounding=ROUND_HALF_UP)


def _tax_id_is_valid(value: str) -> bool:
    total = sum(int(digit) * (13 - index) for index, digit in enumerate(value[:12]))
    return (11 - total % 11) % 10 == int(value[12])


def normalize_promptpay_id(value: str | None) -> str | None:
    """Blank -> None; otherwise the digits of a 13-digit tax id or a 10-digit mobile number.

    Spaces, dashes and Thai digits are accepted as typed. A 13-digit id must
    pass the Revenue Department check digit, so a typo cannot send money to
    someone else's PromptPay.
    """
    if value is None:
        return None
    digits = value.translate(_THAI_DIGITS).replace("-", "").replace(" ", "")
    if digits == "":
        return None
    if re.fullmatch(r"0[0-9]{9}", digits):
        return digits
    if re.fullmatch(r"[0-9]{13}", digits) and _tax_id_is_valid(digits):
        return digits
    raise ValueError("promptpay_id must be a valid 13-digit tax ID or a 10-digit mobile number starting with 0")


def display_id(target: str) -> str:
    """How the id is printed: 0-1055-36000-31-5 or 081-234-5678."""
    if len(target) == 13:
        return f"{target[0]}-{target[1:5]}-{target[5:10]}-{target[10:12]}-{target[12]}"
    if len(target) == 10:
        return f"{target[:3]}-{target[3:6]}-{target[6:]}"
    return target


def _field(tag: str, value: str) -> str:
    return f"{tag}{len(value):02d}{value}"


def crc16(data: str) -> str:
    """CRC-16/CCITT-FALSE (poly 0x1021, start 0xFFFF), four upper-case hex digits."""
    crc = 0xFFFF
    for byte in data.encode("ascii"):
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) if crc & 0x8000 else (crc << 1)
            crc &= 0xFFFF
    return f"{crc:04X}"


def payload(target: str, amount: Decimal | None = None) -> str:
    """The QR text for a PromptPay id (digits as stored), with the amount when given."""
    digits = re.sub(r"[^0-9]", "", target)
    if len(digits) >= 15:
        account = _field("03", digits)  # e-wallet id
    elif len(digits) >= 13:
        account = _field("02", digits)  # tax id / national id
    else:
        account = _field("01", ("0" * 13 + re.sub(r"^0", "66", digits))[-13:])  # mobile: 0066 + 9 digits
    parts = [
        _field("00", "01"),
        _field("01", "12" if amount is not None else "11"),
        _field("29", _field("00", GUID_PROMPTPAY) + account),
        _field("58", "TH"),
        _field("53", "764"),
    ]
    if amount is not None:
        parts.append(_field("54", f"{to_satang(amount)}"))
    body = "".join(parts) + "6304"
    return body + crc16(body)


def matrix(text: str) -> list[list[bool]]:
    """The QR modules (True = dark), without the quiet zone."""
    code = qrcode.QRCode(error_correction=ERROR_CORRECT_M, border=0)
    code.add_data(text)
    code.make(fit=True)
    return [list(row) for row in code.get_matrix()]


def png(text: str) -> bytes:
    """The QR as a picture a phone can save and a bank app can open."""
    code = qrcode.QRCode(error_correction=ERROR_CORRECT_M, border=4, box_size=10)
    code.add_data(text)
    out = BytesIO()
    code.make_image().save(out)
    return out.getvalue()


@dataclass(frozen=True)
class PromptPayRequest:
    """What a PDF needs to print a payment QR."""

    target: str
    amount: Decimal
    payee: str | None
    payload: str

    @property
    def target_display(self) -> str:
        return display_id(self.target)


def request_for(target: str | None, amount: Decimal | None, payee: str | None) -> PromptPayRequest | None:
    """A payment QR for ``amount`` baht, or None when there is nothing to pay or no PromptPay id."""
    if not target or amount is None:
        return None
    amount = to_satang(amount)
    if amount <= 0 or amount > MAX_AMOUNT:
        return None
    return PromptPayRequest(target=target, amount=amount, payee=payee, payload=payload(target, amount))
