"""Excel import, part 1: the sheet layouts, the template workbook and the cell readers.

Nothing here touches the database. ``data_import_service`` turns the parsed
rows into checks against the database and, on commit, into records.

Every problem is reported as a code with parameters (never only English text)
so the frontend can show it in Thai or English. The ``message`` beside each
code is the English fallback.
"""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from app.core.thai_address import AddressParts, part_columns

KINDS = ("products", "customers", "suppliers", "opening_stock")

MAX_ROWS = 3000
# A real 3,000-row sheet unzips to a few MB; anything far larger is not a
# plain data sheet (or is a zip bomb) and is refused before it is parsed.
MAX_UNZIPPED_BYTES = 50 * 1024 * 1024
BE_OFFSET = 543
BE_THRESHOLD = 2400  # a year at or above this is a Buddhist-era year
_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")
_EXCEL_EPOCH = date(1899, 12, 30)


# ---------------------------------------------------------------- problems


@dataclass(frozen=True)
class Problem:
    code: str
    column: str | None = None
    params: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "column": self.column, "params": dict(self.params),
                "message": english_message(self.code, self.params)}


_MESSAGES = {
    # file-level
    "empty_file": "The file is empty",
    "too_large": "The file is larger than {max_mb} MB",
    "not_xlsx": "This is not an Excel .xlsx file",
    "no_header": "The first row must hold the column names",
    "missing_columns": "Required columns are missing: {columns}",
    "duplicate_columns": "A column appears more than once: {columns}",
    "no_rows": "The file has no data rows",
    "too_many_rows": "The file has more than {max} rows; split it into smaller files",
    # cell-level
    "required": "Required",
    "too_long": "Longer than {max} characters",
    "invalid_number": "Not a number",
    "too_many_decimals": "More than {places} decimal places",
    "must_be_positive": "Must be more than 0",
    "must_not_be_negative": "Must not be negative",
    "too_big": "Too large",
    "out_of_range": "Must be from {min} to {max}",
    "not_whole_number": "Must be a whole number",
    "invalid_date": "Not a date (use 31/12/2026 or 2026-12-31)",
    "invalid_bool": "Use Yes or No",
    "invalid_customer_type": "Use Company or Individual",
    "invalid_email": "Not a valid email address",
    "invalid_tax_id": "Not a valid 13-digit Thai tax ID",
    "invalid_branch_code": "Branch code must be 5 digits (00000 = head office)",
    "branch_for_company": "Only a company has a branch code: leave it blank for an individual",
    "invalid_postal_code": "Must be 5 digits",
    "became_date": "Excel turned this into a date; format the cell as Text and type it again",
    "address_twice": "Use this one cell or the separate address columns, not both",
    "base_unit_required": "Fill in the unit the stock is counted in first",
    "factor_one": "Must not be exactly 1",
    "unit_twice": "This unit is already used on this row",
    # cross-row / database
    "duplicate_in_file": "Same as row {row}",
    "exists": "Already in the system",
    "expiry_requires_batch": "Expiry tracking needs lot tracking",
    "product_not_found": "No product with this SKU",
    "product_inactive": "This product is turned off",
    "product_has_stock": "This product already has stock movements; use Stock in or an adjustment",
    "lot_required": "This product is lot-tracked: enter a lot number",
    "lot_not_allowed": "This product is not lot-tracked: leave the lot and dates blank",
    "dates_required": "This product tracks expiry: enter both dates",
    "dates_pair": "Enter both dates or neither",
    "expiry_before_mfg": "The expiry date must be after the manufacturing date",
    "location_pair": "Enter both the warehouse code and the location code, or neither",
    "warehouse_not_found": "No active warehouse with this code",
    "location_not_found": "No active location with this code in that warehouse",
    "storage_not_usable": "This storage cannot hold stock",
    "invalid": "Invalid value",
}


def english_message(code: str, params: dict[str, Any] | None = None) -> str:
    text = _MESSAGES.get(code, "Invalid value")
    try:
        return text.format(**(params or {}))
    except (KeyError, IndexError, ValueError):
        return text


class SheetError(Exception):
    """The file as a whole cannot be read; nothing per row is reported."""

    def __init__(self, problem: Problem):
        super().__init__(problem.code)
        self.problem = problem


# ---------------------------------------------------------------- layouts


@dataclass(frozen=True)
class Column:
    key: str
    th: str
    en: str
    kind: str  # text | money | qty | cost | days | bool | date | email | tax_id | branch | part | postal | customer_type
    required: bool = False
    max_len: int | None = None
    hint_th: str = ""
    hint_en: str = ""
    example: Any = None
    # For the separate address columns: the one-cell address column they make up.
    part_of: str | None = None

    def header(self, lang: str) -> str:
        label = self.th if lang == "th" else self.en
        return f"{label} *" if self.required else label


YES_NO_HINT_TH = "ใช่ หรือ ไม่ใช่ (เว้นว่าง = ไม่ใช่)"
YES_NO_HINT_EN = "Yes or No (blank = No)"

# What a cell may say for each customer type. The first Thai and English words are the
# ones on screen, and the ones the template's list offers.
CUSTOMER_TYPES: dict[str, tuple[str, ...]] = {
    "JURISTIC": ("นิติบุคคล", "Company", "บริษัท", "juristic", "corporate"),
    "INDIVIDUAL": ("บุคคลธรรมดา", "Individual", "บุคคล", "บุคคลทั่วไป", "person"),
}

# Address part -> (Thai label, English label, example), in the order of the address form on screen.
_PART_LABELS: dict[str, tuple[str, str, Any]] = {
    "house_no": ("เลขที่", "House no.", "99/9"),
    "moo": ("หมู่ที่", "Moo", "3"),
    "floor": ("ชั้น", "Floor", "12"),
    "room": ("ห้อง", "Room", "1203"),
    "building": ("อาคาร / หมู่บ้าน", "Building / village", "อาคารตัวอย่าง"),
    "soi": ("ตรอก / ซอย", "Soi / lane", "สุขุมวิท 21"),
    "road": ("ถนน", "Road", "สุขุมวิท"),
    "line": ("รายละเอียดที่อยู่เพิ่มเติม", "More address details", ""),
    "subdistrict": ("ตำบล / แขวง", "Subdistrict", "คลองเตยเหนือ"),
    "district": ("อำเภอ / เขต", "District", "วัฒนา"),
    "province": ("จังหวัด", "Province", "กรุงเทพมหานคร"),
    "postal_code": ("รหัสไปรษณีย์", "Postal code", "10110"),
}


def _address_columns(text_attr: str, *, billing: bool = False) -> tuple[Column, ...]:
    """The separate columns of one address. Keys are the record's own column names."""
    keys = part_columns(text_attr)
    out = []
    for part, (th, en, example) in _PART_LABELS.items():
        postal = part == "postal_code"
        hint = {"postal_code": ("5 หลัก", "5 digits"),
                "line": ("จุดสังเกต หรือเลขที่กับถนนที่ยังไม่ได้แยกช่อง",
                         "Landmarks, or a number and street not split into the columns yet")}.get(part, ("", ""))
        limit = next((m.max_length for m in AddressParts.model_fields[part].metadata if hasattr(m, "max_length")), None)
        out.append(Column(
            keys[part],
            f"{th} (ออกบิล)" if billing else th,
            f"{en} (billing)" if billing else en,
            "postal" if postal else "part", False, None if postal else limit,
            hint[0], hint[1],
            "" if billing else example, part_of=text_attr))
    return tuple(out)


BIGGER_UNITS = ("unit1", "unit2")  # what one row can give; the product page takes up to ten


def _bigger_unit_columns() -> tuple[Column, ...]:
    """A pack and a carton: the name, what one holds, its price and its bar code."""
    out: list[Column] = []
    for n, key, th, en, holds, price, barcode in (
            (1, "unit1", "แพ็ก", "pack", 6, 70, ""), (2, "unit2", "ลัง", "carton", 12, 135, "18850000000014")):
        out += [
            Column(key, f"หน่วยใหญ่ {n}", f"Bigger unit {n}", "text", False, 100,
                   "ไม่บังคับ เช่น แพ็ก หรือ ลัง ถ้ายังไม่มีระบบจะสร้างให้",
                   "Optional, such as pack or carton; created if new", th),
            Column(f"{key}_factor", f"หน่วยใหญ่ {n} มีกี่หน่วยนับ", f"Bigger unit {n} holds", "qty", False, None,
                   f"เช่น 1 {th} มี {holds} ขวด ให้ใส่ {holds}", f"For a {en} of {holds} bottles, enter {holds}", holds),
            Column(f"{key}_price", f"ราคาขายหน่วยใหญ่ {n}", f"Bigger unit {n} price", "money", False, None,
                   "ไม่บังคับ เว้นว่าง = ราคาขาย × จำนวนที่บรรจุ",
                   "Optional; blank = selling price times what it holds", price),
            Column(f"{key}_barcode", f"บาร์โค้ดหน่วยใหญ่ {n}", f"Bigger unit {n} barcode", "text", False, 100,
                   "ไม่บังคับ ห้ามซ้ำกับบาร์โค้ดอื่น", "Optional, must be unique", barcode),
        ]
    return tuple(out)


ONE_CELL_HINT_TH = "ใช้เมื่อมีที่อยู่เป็นข้อความเดียว ถ้ากรอกแยกช่องด้านขวา ให้เว้นว่าง"
ONE_CELL_HINT_EN = "For an address kept as one text; leave blank when you fill in the separate columns"

LAYOUTS: dict[str, tuple[Column, ...]] = {
    "products": (
        Column("sku", "SKU", "SKU", "text", True, 50,
               "ห้ามซ้ำกับสินค้าที่มีอยู่", "Must not match an existing product", "SKU-0001"),
        Column("product_name", "ชื่อสินค้า", "Product name", "text", True, 255, "", "", "น้ำดื่ม 600 มล."),
        Column("price", "ราคาขาย", "Selling price", "money", True, None,
               "มากกว่า 0 ทศนิยมไม่เกิน 2 ตำแหน่ง", "More than 0, at most 2 decimals", 12.5),
        Column("barcode", "บาร์โค้ด", "Barcode", "text", False, 100,
               "ไม่บังคับ ห้ามซ้ำ", "Optional, must be unique", "8850000000017"),
        Column("category", "หมวดหมู่", "Category", "text", False, 255,
               "ไม่บังคับ ถ้ายังไม่มีระบบจะสร้างให้", "Optional; created if new", "เครื่องดื่ม"),
        Column("unit", "หน่วยนับ", "Unit", "text", False, 100,
               "ไม่บังคับ ถ้ายังไม่มีระบบจะสร้างให้", "Optional; created if new", "ขวด"),
        Column("brand", "ยี่ห้อ", "Brand", "text", False, 100,
               "ไม่บังคับ ถ้ายังไม่มีระบบจะสร้างให้", "Optional; created if new", "ตัวอย่าง"),
        Column("track_batch", "ติดตามล็อต", "Track lots", "bool", False, None,
               YES_NO_HINT_TH, YES_NO_HINT_EN, "ใช่"),
        Column("track_expiry", "ติดตามวันหมดอายุ", "Track expiry", "bool", False, None,
               "ใช่ หรือ ไม่ใช่ ถ้าใช่ ต้องติดตามล็อตด้วย", "Yes or No; Yes needs Track lots = Yes", "ใช่"),
        *_bigger_unit_columns(),
    ),
    "customers": (
        Column("customer_name", "ชื่อลูกค้า", "Customer name", "text", True, 255,
               "ห้ามซ้ำกับลูกค้าที่มีอยู่", "Must not match an existing customer", "บริษัท ตัวอย่าง จำกัด"),
        Column("customer_type", "ประเภทลูกค้า", "Customer type", "customer_type", False, None,
               "นิติบุคคล หรือ บุคคลธรรมดา (เว้นว่าง = นิติบุคคล)", "Company or Individual (blank = Company)",
               "นิติบุคคล"),
        Column("phone", "โทรศัพท์", "Phone", "text", False, 50, "", "", "021234567"),
        Column("email", "อีเมล", "Email", "email", False, 255, "", "", "buyer@example.com"),
        Column("tax_id", "เลขประจำตัวผู้เสียภาษี", "Tax ID", "tax_id", False, None,
               "13 หลัก", "13 digits", "0105536092641"),
        Column("branch_code", "รหัสสาขา", "Branch code", "branch", False, None,
               "5 หลัก (00000 = สำนักงานใหญ่) เฉพาะนิติบุคคล", "5 digits (00000 = head office), companies only", "00000"),
        Column("credit_term_days", "เครดิตเทอม (วัน)", "Credit term (days)", "days", False, None,
               "0–365", "0–365", 30),
        Column("address", "ที่อยู่", "Address", "text", False, 500, ONE_CELL_HINT_TH, ONE_CELL_HINT_EN, ""),
        *_address_columns("address"),
        Column("billing_address", "ที่อยู่สำหรับออกบิล", "Billing address", "text", False, 1000,
               f"เว้นว่างทุกช่อง (ออกบิล) ถ้าเหมือนที่อยู่ · {ONE_CELL_HINT_TH}",
               f"Leave every (billing) column blank if it is the same as the address. {ONE_CELL_HINT_EN}", ""),
        *_address_columns("billing_address", billing=True),
    ),
    "suppliers": (
        Column("supplier_name", "ชื่อผู้จำหน่าย", "Supplier name", "text", True, 255,
               "ห้ามซ้ำกับผู้จำหน่ายที่มีอยู่", "Must not match an existing supplier", "ห้างหุ้นส่วน ตัวอย่าง"),
        Column("contact_name", "ชื่อผู้ติดต่อ", "Contact name", "text", False, 255, "", "", "คุณสมชาย"),
        Column("phone", "โทรศัพท์", "Phone", "text", False, 50, "", "", "0812345678"),
        Column("email", "อีเมล", "Email", "email", False, 255, "", "", "sales@example.com"),
        Column("tax_id", "เลขประจำตัวผู้เสียภาษี", "Tax ID", "tax_id", False, None,
               "13 หลัก", "13 digits", "0105536092641"),
        Column("branch_code", "รหัสสาขา", "Branch code", "branch", False, None,
               "5 หลัก (00000 = สำนักงานใหญ่)", "5 digits (00000 = head office)", "00000"),
        Column("credit_term_days", "เครดิตเทอม (วัน)", "Credit term (days)", "days", False, None,
               "0–365", "0–365", 30),
        Column("address", "ที่อยู่", "Address", "text", False, 500, ONE_CELL_HINT_TH, ONE_CELL_HINT_EN, ""),
        *_address_columns("address"),
    ),
    "opening_stock": (
        Column("sku", "SKU", "SKU", "text", True, 50,
               "ต้องมีสินค้านี้ในระบบแล้ว", "The product must already exist", "SKU-0001"),
        Column("quantity", "จำนวน", "Quantity", "qty", True, None,
               "มากกว่า 0 ทศนิยมไม่เกิน 3 ตำแหน่ง", "More than 0, at most 3 decimals", 24),
        Column("lot_no", "เลขล็อต", "Lot number", "text", False, 100,
               "จำเป็นเฉพาะสินค้าที่ติดตามล็อต เรียงล็อตเก่าไว้ก่อน",
               "Only for lot-tracked products; list older lots first", "LOT-2026-01"),
        Column("mfg_date", "วันผลิต", "Manufacturing date", "date", False, None,
               "เช่น 31/12/2569 หรือ 2026-12-31", "e.g. 31/12/2026 or 2026-12-31", "01/11/2569"),
        Column("expiry_date", "วันหมดอายุ", "Expiry date", "date", False, None,
               "ต้องหลังวันผลิต", "Must be after the manufacturing date", "01/11/2570"),
        Column("unit_cost", "ต้นทุนต่อหน่วย", "Unit cost", "cost", False, None,
               "ไม่บังคับ ใช้คิดกำไรขั้นต้น", "Optional; used for gross profit", 8.75),
        Column("warehouse_code", "รหัสคลัง", "Warehouse code", "text", False, 50,
               "เว้นว่าง = คลังหลัก", "Blank = main warehouse", ""),
        Column("location_code", "รหัสตำแหน่งจัดเก็บ", "Location code", "text", False, 50,
               "ใส่คู่กับรหัสคลัง", "Fill in together with the warehouse code", ""),
    ),
}

SHEET_TITLE = {
    "products": ("สินค้า", "Products"),
    "customers": ("ลูกค้า", "Customers"),
    "suppliers": ("ผู้จำหน่าย", "Suppliers"),
    "opening_stock": ("สต็อกยกมา", "Opening stock"),
}


def _norm_header(value: Any) -> str:
    text = "" if value is None else str(value)
    text = text.replace("*", " ").strip().casefold()
    return re.sub(r"\s+", " ", text)


def _header_index(kind: str) -> dict[str, str]:
    index: dict[str, str] = {}
    for col in LAYOUTS[kind]:
        for name in (col.key, col.th, col.en):
            index[_norm_header(name)] = col.key
    return index


# ---------------------------------------------------------------- template


def template_xlsx(kind: str, lang: str) -> bytes:
    """A blank data sheet (row 1 = headers) plus an instructions sheet with an example."""
    cols = LAYOUTS[kind]
    th = lang == "th"
    wb = Workbook()
    ws = wb.active
    ws.title = SHEET_TITLE[kind][0 if th else 1][:31]
    ws.append([c.header(lang) for c in cols])
    head_font = Font(bold=True)
    required_fill = PatternFill("solid", fgColor="FFF4CC")
    # Each address keeps one tint, so 12 separate columns read as one block.
    address_fill = {"address": PatternFill("solid", fgColor="E3EEFB"),
                    "billing_address": PatternFill("solid", fgColor="E6F4EA")}
    for i, col in enumerate(cols, start=1):
        cell = ws.cell(row=1, column=i)
        cell.font = head_font
        if col.required:
            cell.fill = required_fill
        elif (col.part_of or col.key) in address_fill:
            cell.fill = address_fill[col.part_of or col.key]
        letter = get_column_letter(i)
        ws.column_dimensions[letter].width = max(16, min(40, len(cell.value) + 6))
        # Text columns keep leading zeros (phone, tax ID, branch 00000, codes)
        # and stop Excel from turning house number 12/3 into 12 March.
        # A column style, not 3,000 pre-made cells, so typed rows start at row 2.
        if col.kind in ("text", "email", "tax_id", "branch", "part", "postal"):
            ws.column_dimensions[letter].number_format = "@"
    offered = {"bool": ("ใช่", "ไม่ใช่") if th else ("Yes", "No"),
               "customer_type": tuple(words[0 if th else 1] for words in CUSTOMER_TYPES.values())}
    for i, col in enumerate(cols, start=1):
        if col.kind in offered:
            dv = DataValidation(type="list", formula1=f'"{",".join(offered[col.kind])}"', allow_blank=True,
                                showErrorMessage=False)
            letter = get_column_letter(i)
            dv.add(f"{letter}2:{letter}{MAX_ROWS + 1}")
            ws.add_data_validation(dv)
    ws.freeze_panes = "A2"

    help_ws = wb.create_sheet("คำอธิบาย" if th else "Instructions")
    intro = (
        [
            "วิธีใช้: กรอกข้อมูลในชีตแรก ตั้งแต่แถวที่ 2 ห้ามแก้ชื่อคอลัมน์ในแถวที่ 1",
            "คอลัมน์ที่มี * ต้องกรอก ถ้ามีแถวใดผิด ระบบจะไม่บันทึกทั้งไฟล์ และบอกแถวที่ต้องแก้",
            f"ไม่เกิน {MAX_ROWS:,} แถวต่อไฟล์ วันที่ใช้ปี พ.ศ. หรือ ค.ศ. ก็ได้",
        ]
        if th
        else [
            "How to use: fill in the first sheet from row 2. Do not change the column names in row 1.",
            "Columns marked * are required. If any row has a problem, nothing is saved and the rows to fix are listed.",
            f"At most {MAX_ROWS:,} rows per file. Dates may use Buddhist-era or Christian-era years.",
        ]
    )
    if kind == "opening_stock":
        intro.append(
            "สต็อกยกมาใส่ได้เฉพาะสินค้าที่ยังไม่เคยมีการเคลื่อนไหวสต็อก ระบบตัดแบบ FIFO ตามลำดับแถวในไฟล์"
            if th
            else "Opening stock is only for products with no stock movements yet. FIFO issues lots in the order of the rows."
        )
    if any(col.part_of for col in cols):
        intro.append(
            "ที่อยู่กรอกได้สองแบบ เลือกแบบเดียวต่อแถว: ข้อความเดียวในช่อง \"ที่อยู่\" หรือแยกช่องด้านขวา"
            " (ระบบเติมคำว่า ถนน ซอย ตำบล อำเภอ ให้ตอนพิมพ์เอกสาร)"
            if th
            else 'Addresses work two ways, one per row: one text in "Address", or the separate columns to its right'
                 " (documents add words such as Road and Soi for you)."
        )
    for line in intro:
        help_ws.append([line])
    help_ws.append([])
    help_ws.append(["คอลัมน์", "ต้องกรอก", "คำอธิบาย", "ตัวอย่าง"] if th else
                   ["Column", "Required", "Notes", "Example"])
    for cell in help_ws[help_ws.max_row]:
        cell.font = head_font
    for col in cols:
        help_ws.append([
            col.th if th else col.en,
            ("ใช่" if th else "Yes") if col.required else "",
            col.hint_th if th else col.hint_en,
            col.example if col.example not in (None, "") else "",
        ])
    help_ws.column_dimensions["A"].width = 26
    help_ws.column_dimensions["B"].width = 10
    help_ws.column_dimensions["C"].width = 60
    help_ws.column_dimensions["D"].width = 26
    for row in help_ws.iter_rows():
        for cell in row:
            cell.alignment = Alignment(wrap_text=True, vertical="top")

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def template_filename(kind: str, lang: str) -> str:
    return f"ims-import-{kind.replace('_', '-')}-{lang}.xlsx"


# ---------------------------------------------------------------- reading


@dataclass
class SheetRow:
    number: int  # the Excel row number, header = 1
    raw: dict[str, Any]


def read_rows(kind: str, content: bytes, max_bytes: int) -> list[SheetRow]:
    """Open the first worksheet and map row 1 to the layout's columns.

    Raises SheetError for anything that stops the whole file being read.
    Blank rows are skipped; row numbers stay the ones Excel shows.
    """
    if not content:
        raise SheetError(Problem("empty_file"))
    if len(content) > max_bytes:
        raise SheetError(Problem("too_large", params={"max_mb": max_bytes // (1024 * 1024)}))
    buffer = io.BytesIO(content)
    try:
        with zipfile.ZipFile(buffer) as archive:
            names = archive.namelist()
            if "xl/workbook.xml" not in names:
                raise SheetError(Problem("not_xlsx"))
            if sum(info.file_size for info in archive.infolist()) > MAX_UNZIPPED_BYTES:
                raise SheetError(Problem("too_large", params={"max_mb": max_bytes // (1024 * 1024)}))
    except zipfile.BadZipFile:
        raise SheetError(Problem("not_xlsx")) from None
    buffer.seek(0)
    try:
        wb = load_workbook(buffer, read_only=True, data_only=True)
    except Exception:  # openpyxl raises many types for a damaged file
        raise SheetError(Problem("not_xlsx")) from None
    try:
        ws = wb.worksheets[0] if wb.worksheets else None
        if ws is None:
            raise SheetError(Problem("no_header"))
        rows = ws.iter_rows(values_only=True)
        header = next(rows, None)
        if header is None or all(_blank(v) for v in header):
            raise SheetError(Problem("no_header"))
        index = _header_index(kind)
        positions: dict[str, int] = {}
        duplicated: list[str] = []
        for pos, value in enumerate(header):
            key = index.get(_norm_header(value))
            if key is None:
                continue  # extra columns are ignored
            if key in positions:
                duplicated.append(str(value).strip())
            positions[key] = pos
        if duplicated:
            raise SheetError(Problem("duplicate_columns", params={"columns": ", ".join(duplicated)}))
        missing = [c for c in LAYOUTS[kind] if c.required and c.key not in positions]
        if missing:
            raise SheetError(Problem("missing_columns", params={
                "columns": ", ".join(c.key for c in missing),
                "keys": [c.key for c in missing],
            }))
        out: list[SheetRow] = []
        for number, values in enumerate(rows, start=2):
            if values is None or all(_blank(v) for v in values):
                continue
            if len(out) >= MAX_ROWS:
                raise SheetError(Problem("too_many_rows", params={"max": MAX_ROWS}))
            raw = {key: (values[pos] if pos < len(values) else None) for key, pos in positions.items()}
            out.append(SheetRow(number=number, raw=raw))
        if not out:
            raise SheetError(Problem("no_rows"))
        return out
    finally:
        wb.close()


def _blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value.strip() == "")


# ---------------------------------------------------------------- cell readers


class CellError(Exception):
    def __init__(self, code: str, **params: Any):
        super().__init__(code)
        self.code = code
        self.params = params


def read_text(value: Any, max_len: int | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        text = "TRUE" if value else "FALSE"
    elif isinstance(value, float) and value.is_integer():
        text = str(int(value))
    elif isinstance(value, datetime):
        text = value.date().isoformat() if value.time() == datetime.min.time() else value.isoformat(sep=" ")
    elif isinstance(value, date):
        text = value.isoformat()
    else:
        text = str(value)
    text = text.strip()
    if text == "":
        return None
    if max_len is not None and len(text) > max_len:
        raise CellError("too_long", max=max_len)
    return text


def _decimal(value: Any, places: int) -> Decimal:
    if isinstance(value, bool):
        raise CellError("invalid_number")
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise CellError("invalid_number")
        exact = Decimal(repr(value))
        # Excel stores 2.125 as a binary float; a value that is the typed
        # number up to float noise is taken as typed, a real extra decimal is not.
        quantum = Decimal(1).scaleb(-places)
        rounded = exact.quantize(quantum)
        if abs(exact - rounded) < Decimal("1e-9"):
            return rounded.normalize() if rounded == rounded.to_integral() else rounded
        return exact
    if isinstance(value, Decimal):
        return value
    text = str(value).translate(_THAI_DIGITS).strip()
    text = text.replace(",", "").replace("฿", "").replace(" ", "").replace(" ", "")
    if text == "":
        raise CellError("required")
    try:
        number = Decimal(text)
    except InvalidOperation:
        raise CellError("invalid_number") from None
    if not number.is_finite():
        raise CellError("invalid_number")
    return number


def read_number(value: Any, *, places: int, positive: bool, max_value: Decimal) -> Decimal | None:
    if _blank(value):
        return None
    number = _decimal(value, places)
    if -number.as_tuple().exponent > places and number != number.quantize(Decimal(1).scaleb(-places)):
        raise CellError("too_many_decimals", places=places)
    number = number.quantize(Decimal(1).scaleb(-places))
    if positive and number <= 0:
        raise CellError("must_be_positive")
    if not positive and number < 0:
        raise CellError("must_not_be_negative")
    if number >= max_value:
        raise CellError("too_big")
    return number


def read_days(value: Any) -> int | None:
    if _blank(value):
        return None
    number = _decimal(value, 0)
    if number != number.to_integral_value():
        raise CellError("not_whole_number")
    days = int(number)
    if days < 0 or days > 365:
        raise CellError("out_of_range", min=0, max=365)
    return days


_TRUE = {"y", "yes", "true", "1", "ใช่", "มี", "x", "✓", "t"}
_FALSE = {"n", "no", "false", "0", "ไม่", "ไม่ใช่", "ไม่มี", "f", "-"}


def read_bool(value: Any) -> bool:
    if _blank(value):
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    text = str(value).strip().casefold()
    if text in _TRUE:
        return True
    if text in _FALSE:
        return False
    raise CellError("invalid_bool")


def read_customer_type(value: Any) -> str:
    """Blank is a company, as every imported customer was before the column existed."""
    if _blank(value):
        return "JURISTIC"
    text = fold(str(value))
    for customer_type, words in CUSTOMER_TYPES.items():
        if text in (fold(word) for word in words):
            return customer_type
    raise CellError("invalid_customer_type")


def _from_be(day: date) -> date:
    if day.year < BE_THRESHOLD:
        return day
    try:
        return day.replace(year=day.year - BE_OFFSET)
    except ValueError:  # 29 Feb in a BE year whose CE year is not a leap year
        raise CellError("invalid_date") from None


_DATE_PATTERNS = (
    re.compile(r"^(?P<y>\d{4})-(?P<m>\d{1,2})-(?P<d>\d{1,2})$"),
    re.compile(r"^(?P<d>\d{1,2})[/.-](?P<m>\d{1,2})[/.-](?P<y>\d{4})$"),
)


def read_date(value: Any) -> date | None:
    if _blank(value):
        return None
    if isinstance(value, datetime):
        return _from_be(value.date())
    if isinstance(value, date):
        return _from_be(value)
    if isinstance(value, bool):
        raise CellError("invalid_date")
    if isinstance(value, (int, float)):
        # A date typed into a cell formatted as a number arrives as an Excel serial.
        if 20000 <= value <= 80000 and float(value).is_integer():
            return _EXCEL_EPOCH + timedelta(days=int(value))
        raise CellError("invalid_date")
    text = str(value).translate(_THAI_DIGITS).strip()
    text = text.split(" ")[0] if re.match(r"^\S+ 00:00(:00)?$", text) else text
    for pattern in _DATE_PATTERNS:
        match = pattern.match(text)
        if match:
            try:
                parsed = date(int(match["y"]), int(match["m"]), int(match["d"]))
            except ValueError:
                # 29/02/2567 is a real date (2024) even though 2567 is not a leap year number.
                year = int(match["y"])
                if year >= BE_THRESHOLD:
                    try:
                        return date(year - BE_OFFSET, int(match["m"]), int(match["d"]))
                    except ValueError:
                        pass
                raise CellError("invalid_date") from None
            return _from_be(parsed)
    raise CellError("invalid_date")


def read_branch(value: Any) -> Any:
    """Excel turns 00000 into the number 0: put the zeros back."""
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, (int, float)) and float(value).is_integer() and 0 <= value <= 99999:
        return f"{int(value):05d}"
    return value


def read_part(value: Any, max_len: int | None) -> str | None:
    """One address part on one line. A date here is a house number Excel changed (12/3)."""
    if isinstance(value, (date, datetime)):
        raise CellError("became_date")
    text = read_text(value, None)
    return read_text(re.sub(r"\s+", " ", text), max_len) if text else None


def read_postal(value: Any) -> str | None:
    text = read_text(value, None)
    if text is None:
        return None
    code = text.translate(_THAI_DIGITS).replace(" ", "")
    if not re.fullmatch(r"[0-9]{5}", code):
        raise CellError("invalid_postal_code")
    return code


def read_tax_id(value: Any) -> Any:
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, (int, float)) and float(value).is_integer() and value >= 0:
        return f"{int(value):013d}"
    return value


def parse_cells(kind: str, raw: dict[str, Any]) -> tuple[dict[str, Any], list[Problem]]:
    """Convert one row's cells by column type. Returns values and per-cell problems."""
    values: dict[str, Any] = {}
    problems: list[Problem] = []
    for col in LAYOUTS[kind]:
        cell = raw.get(col.key)
        try:
            if col.kind in ("text", "email"):
                value = read_text(cell, col.max_len)
            elif col.kind == "part":
                value = read_part(cell, col.max_len)
            elif col.kind == "postal":
                value = read_postal(cell)
            elif col.kind == "tax_id":
                value = read_text(read_tax_id(cell), 20)
            elif col.kind == "branch":
                value = read_text(read_branch(cell), 5) if not _blank(cell) else None
            elif col.kind == "money":
                value = read_number(cell, places=2, positive=True, max_value=Decimal("100000000"))
            elif col.kind == "qty":
                value = read_number(cell, places=3, positive=True, max_value=Decimal("1e15"))
            elif col.kind == "cost":
                value = read_number(cell, places=4, positive=False, max_value=Decimal("1e14"))
            elif col.kind == "days":
                value = read_days(cell)
            elif col.kind == "bool":
                value = read_bool(cell)
            elif col.kind == "customer_type":
                value = read_customer_type(cell)
            elif col.kind == "date":
                value = read_date(cell)
            else:  # pragma: no cover - layouts only use the kinds above
                raise CellError("invalid")
        except CellError as exc:
            problems.append(Problem(exc.code, col.key, exc.params))
            values[col.key] = None
            continue
        if value is None and col.required:
            problems.append(Problem("required", col.key))
        values[col.key] = value
    return values, problems


def display(values: dict[str, Any]) -> dict[str, Any]:
    """JSON-safe copy of parsed values for the preview table."""
    out: dict[str, Any] = {}
    for key, value in values.items():
        if isinstance(value, Decimal):
            out[key] = format(value, "f")
        elif isinstance(value, date):
            out[key] = value.isoformat()
        else:
            out[key] = value
    return out


def fold(text: str | None) -> str:
    """Comparison key for names and codes: trimmed, single-spaced, case-folded."""
    return re.sub(r"\s+", " ", (text or "").strip()).casefold()


def iter_columns(kind: str) -> Iterable[Column]:
    return iter(LAYOUTS[kind])
