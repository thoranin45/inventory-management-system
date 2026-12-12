"""UI pack 3b/3c: addresses kept as separate parts, printed as one line.

Customers, suppliers and the company profile store each address in part
columns next to the existing text column. 3b (h01a00000001) added the street
line, subdistrict, district, province and postal code; 3c (i01a00000001)
added house number, moo, building / village, floor, room, soi and road, in
the order of the Revenue Department and Thailand Post forms. The 3b street
line stays as "more details": it holds every address written before 3c whole,
so nothing has to be split by guessing. The text column stays the printed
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

# Detail parts (3c) come first, in printed order; then the 3b street line
# ("more details") and the area parts.
DETAIL_PARTS = ("house_no", "building", "floor", "room", "moo", "soi", "road")
ADDRESS_PARTS = DETAIL_PARTS + ("line", "subdistrict", "district", "province", "postal_code")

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
# Detail parts (3c): (printed prefix, prefixes a typed value may already carry).
_TH_DETAIL = {
    "floor": ("ชั้น ", ("ชั้น",)),
    "room": ("ห้อง ", ("ห้อง",)),
    "moo": ("หมู่ที่ ", ("หมู่", "ม.")),
    "soi": ("ซอย", ("ซอย", "ซ.", "ตรอก")),
    "road": ("ถนน", ("ถนน", "ถ.")),
}
_EN_DETAIL = {
    "floor": ("Fl. ", ("fl", "floor")),
    "room": ("Rm. ", ("rm", "room", "unit")),
    "moo": ("Moo ", ("moo", "village no")),
    "soi": ("Soi ", ("soi", "lane")),
}
_EN_ROAD_ENDINGS = ("road", "rd", "rd.", "street", "st", "st.", "avenue", "ave", "ave.", "highway", "hwy")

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

    house_no: str | None = Field(default=None, max_length=30)
    building: str | None = Field(default=None, max_length=150)
    floor: str | None = Field(default=None, max_length=20)
    room: str | None = Field(default=None, max_length=20)
    moo: str | None = Field(default=None, max_length=10)
    soi: str | None = Field(default=None, max_length=100)
    road: str | None = Field(default=None, max_length=100)
    line: str | None = Field(default=None, max_length=300)
    subdistrict: str | None = Field(default=None, max_length=100)
    district: str | None = Field(default=None, max_length=100)
    province: str | None = Field(default=None, max_length=100)
    postal_code: str | None = Field(default=None, max_length=10)

    @field_validator(*DETAIL_PARTS, "line", "subdistrict", "district", "province", mode="before")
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

    house_no: str | None = None
    building: str | None = None
    floor: str | None = None
    room: str | None = None
    moo: str | None = None
    soi: str | None = None
    road: str | None = None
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


def _detail_th(value: str, part: str) -> str:
    prefix, typed = _TH_DETAIL[part]
    return value if value.startswith(typed) else f"{prefix}{value}"


def _detail_en(value: str, part: str) -> str:
    if part == "road":
        return value if value.lower().endswith(_EN_ROAD_ENDINGS) else f"{value} Rd."
    prefix, typed = _EN_DETAIL[part]
    return value if value.lower().startswith(typed) else f"{prefix}{value}"


def _is_thai(parts: AddressParts) -> bool:
    area = (parts.subdistrict, parts.district, parts.province)
    if any(area):
        return any(_THAI_CHAR.search(v or "") for v in area)
    return any(_THAI_CHAR.search(getattr(parts, name) or "") for name in ADDRESS_PARTS)


def compose_address(parts: AddressParts | None, style: AddressStyle = "auto") -> str | None:
    """The printed one-string address, or None when every part is empty.

    Thai: "99/9 อาคารเอ็มไพร์ ชั้น 12 ห้อง 1203 หมู่ที่ 3 ซอยสุขุมวิท 21 ถนนสุขุมวิท
    ตำบลบางรัก อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50100" (Bangkok: "... แขวงคลองเตย
    เขตคลองเตย กรุงเทพมหานคร 10110"). English: "99/9 Empire Tower, Fl. 12,
    Rm. 1203, Moo 3, Soi Sukhumvit 21, Sukhumvit Rd., Khlong Toei, Khlong Toei,
    Bangkok 10110". ``auto`` prints Thai when the area names (or, without
    them, any part) contain Thai letters. A value typed with its own prefix
    ("ซ.สุขุมวิท 21", "Soi 5", "Sukhumvit Road") is printed as typed.
    """
    if parts is None or parts.is_empty():
        return None
    thai = style == "th" or (style == "auto" and _is_thai(parts))
    if thai:
        province = parts.province or ""
        bangkok = province.removeprefix("จังหวัด").removeprefix("จ.").strip() in _BANGKOK
        pieces = [parts.house_no, parts.building]
        for name in ("floor", "room", "moo", "soi", "road"):
            value = getattr(parts, name)
            if value:
                pieces.append(_detail_th(value, name))
        pieces.append(parts.line)
        for name in ("subdistrict", "district", "province"):
            value = getattr(parts, name)
            if value:
                pieces.append(_with_prefix(value, name, bangkok))
        pieces.append(parts.postal_code)
        return " ".join(p for p in pieces if p)
    street = [_detail_en(getattr(parts, n), n) for n in ("floor", "room", "moo", "soi", "road") if getattr(parts, n)]
    street += [parts.line] if parts.line else []
    if parts.building or not street:
        street.insert(0, " ".join(p for p in (parts.house_no, parts.building) if p))
    elif parts.house_no:
        # "1 Rama 4 Rd.", "7 Moo 2": the number leads the first street piece.
        street[0] = f"{parts.house_no} {street[0]}"
    pieces = street + [parts.subdistrict, parts.district, parts.province]
    head = ", ".join(p for p in pieces if p)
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
        return {name: (text if name == "line" else None) for name in ADDRESS_PARTS}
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
