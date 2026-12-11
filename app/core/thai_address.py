"""UI pack 3b: addresses kept as separate parts, printed as one line.

Customers, suppliers and the company profile store each address in five
columns (house number and street, subdistrict, district, province, postal
code) next to the existing text column. The text column stays the printed
address: the service writes it from the parts with ``compose_address`` on
every save, so documents, snapshots, exports and search keep reading one
string and nothing downstream changed.

Older writers that only know the text column (the Excel import, scripts,
API clients from before 3b) still work: their text becomes the street line
and the other parts stay empty, and ``address_parts_of`` reads a row that has
text but no parts the same way.

The subdistrict/district/province suggestions on screen come from the
thai-address-universal dataset (ISC, Owner approved 2026-12-11). The server
does not check names against it: a missing or renamed area must never block
saving a customer, so every part is free text.
"""
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

ADDRESS_PARTS = ("line", "subdistrict", "district", "province", "postal_code")

_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")
_THAI_CHAR = re.compile(r"[฀-๿]")
_BANGKOK = {"กรุงเทพมหานคร", "กรุงเทพฯ", "กรุงเทพ", "กทม.", "กทม"}

# Printed prefixes. Bangkok uses แขวง / เขต and no province prefix.
_TH_PREFIXES = {
    "subdistrict": ("ตำบล", "แขวง"),
    "district": ("อำเภอ", "เขต"),
    "province": ("จังหวัด", ""),
}
# A part the user already typed with a prefix ("ต.บางรัก", "อำเภอเมือง") keeps it.
_TYPED_PREFIXES = {
    "subdistrict": ("ตำบล", "ต.", "แขวง"),
    "district": ("อำเภอ", "อ.", "เขต", "กิ่งอำเภอ"),
    "province": ("จังหวัด", "จ."),
}

AddressStyle = Literal["auto", "th", "en"]


def _blank_to_none(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        value = " ".join(value.split()) if "\n" not in value else value.strip()
        return value or None
    return value


class AddressParts(BaseModel):
    """One address as separate parts. Every part is optional free text."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    line: str | None = Field(default=None, max_length=300)
    subdistrict: str | None = Field(default=None, max_length=100)
    district: str | None = Field(default=None, max_length=100)
    province: str | None = Field(default=None, max_length=100)
    postal_code: str | None = Field(default=None, max_length=10)

    @field_validator("line", "subdistrict", "district", "province", mode="before")
    @classmethod
    def _strip(cls, value: Any) -> Any:
        return _blank_to_none(value)

    @field_validator("postal_code", mode="before")
    @classmethod
    def _postal_code(cls, value: Any) -> Any:
        value = _blank_to_none(value)
        if value is None:
            return None
        code = str(value).translate(_THAI_DIGITS).replace(" ", "")
        if not re.fullmatch(r"[0-9]{5}", code):
            raise ValueError("postal_code must be 5 digits")
        return code

    def is_empty(self) -> bool:
        return all(getattr(self, name) is None for name in ADDRESS_PARTS)


class AddressPartsOut(BaseModel):
    """The stored parts as the API returns them (no input limits: an old
    free-text address can sit whole in ``line``)."""

    line: str | None = None
    subdistrict: str | None = None
    district: str | None = None
    province: str | None = None
    postal_code: str | None = None


def _with_prefix(value: str, part: str, bangkok: bool) -> str:
    if value.startswith(_TYPED_PREFIXES[part]):
        return value
    prefix = _TH_PREFIXES[part][1 if bangkok else 0]
    return f"{prefix}{value}"


def _is_thai(parts: AddressParts) -> bool:
    return any(_THAI_CHAR.search(v or "") for v in (parts.subdistrict, parts.district, parts.province))


def compose_address(parts: AddressParts | None, style: AddressStyle = "auto") -> str | None:
    """The printed one-string address, or None when every part is empty.

    Thai: "99 ถนนสุขุมวิท ตำบลบางรัก อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50100"
    (Bangkok: "... แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110").
    English: "99 Sukhumvit Rd, Khlong Toei, Khlong Toei, Bangkok 10110".
    ``auto`` prints Thai when the area names contain Thai letters.
    """
    if parts is None or parts.is_empty():
        return None
    thai = style == "th" or (style == "auto" and _is_thai(parts))
    if thai:
        province = parts.province or ""
        bangkok = province.removeprefix("จังหวัด").removeprefix("จ.").strip() in _BANGKOK
        pieces = [parts.line]
        for name in ("subdistrict", "district", "province"):
            value = getattr(parts, name)
            if value:
                pieces.append(_with_prefix(value, name, bangkok))
        pieces.append(parts.postal_code)
        return " ".join(p for p in pieces if p)
    head = ", ".join(p for p in (parts.line, parts.subdistrict, parts.district, parts.province) if p)
    return " ".join(p for p in (head, parts.postal_code) if p)


def part_columns(text_attr: str) -> dict[str, str]:
    """Part name -> column name, e.g. "address" -> {"line": "address_line", ...}."""
    return {name: f"{text_attr}_{name}" for name in ADDRESS_PARTS}


def address_parts_of(row: Any, text_attr: str) -> dict[str, str | None] | None:
    """The stored parts of one address, for API responses.

    A row with printed text but no parts (written before 3b, or by a writer
    that only knows the text column) reads as that text in the street line.
    """
    columns = part_columns(text_attr)
    values = {name: getattr(row, column, None) for name, column in columns.items()}
    if any(v is not None for v in values.values()):
        return values
    text = getattr(row, text_attr, None)
    if text:
        return {"line": text, "subdistrict": None, "district": None, "province": None, "postal_code": None}
    return None


def address_values(text_attr: str, parts: AddressParts | None, style: AddressStyle = "auto") -> dict[str, Any]:
    """Column values for saving one address from its parts (text included)."""
    parts = parts or AddressParts()
    values: dict[str, Any] = {column: getattr(parts, name) for name, column in part_columns(text_attr).items()}
    values[text_attr] = compose_address(parts, style)
    return values


def legacy_address_values(text_attr: str, text: str | None) -> dict[str, Any]:
    """Column values for a writer that only sends the printed text.

    The text is kept exactly as sent and becomes the street line.
    """
    values: dict[str, Any] = {column: None for column in part_columns(text_attr).values()}
    values[f"{text_attr}_line"] = text if text else None
    values[text_attr] = text
    return values


def checked_length(text_attr: str, parts: AddressParts | None, limit: int, style: AddressStyle = "auto") -> None:
    """Raise ValueError when the printed address would not fit its column."""
    text = compose_address(parts, style)
    if text is not None and len(text) > limit:
        raise ValueError(f"{text_attr} is too long when printed ({len(text)} > {limit} characters)")


def address_changes(data: BaseModel, text_attr: str, style: AddressStyle = "auto") -> dict[str, Any]:
    """Column values for one address from a create/update request.

    ``<text_attr>_parts`` sent -> saved from the parts (printed text composed);
    only ``<text_attr>`` sent -> the old one-string way; neither -> no change.
    """
    sent = data.model_fields_set
    parts_attr = f"{text_attr}_parts"
    if parts_attr in sent:
        return address_values(text_attr, getattr(data, parts_attr), style)
    if text_attr in sent:
        return legacy_address_values(text_attr, getattr(data, text_attr))
    return {}


def check_address_request(data: BaseModel, text_attr: str, limit: int, style: AddressStyle = "auto") -> None:
    """Request validation shared by the customer, supplier and company schemas."""
    parts_attr = f"{text_attr}_parts"
    sent = data.model_fields_set
    if parts_attr in sent and text_attr in sent:
        raise ValueError(f"send {text_attr} or {parts_attr}, not both")
    if parts_attr in sent:
        checked_length(text_attr, getattr(data, parts_attr), limit, style)
