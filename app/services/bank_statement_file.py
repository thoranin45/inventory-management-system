"""I6: read a bank statement export (.xlsx or .csv) into rows, without knowing the bank.

Every bank names and orders its columns differently and changes them without
notice, so nothing here is tied to one bank. The header row and the meaning
of each column are guessed from their names; the user sees the guess, can
change it, and it is remembered for the bank account.

Two checks make a wrong guess visible before anything is saved:

- a dated row whose amount can't be read stops the import, and rows that are
  left out (opening balance, totals, page headers) are listed;
- when the file has a balance column, each balance must be the one before it
  plus or minus the amount. Swapped columns break that on every row.

Some banks print withdrawals and deposits in one column without a sign. The
direction then comes from how the balance moved, or else from the row's own
words; a row that says neither stops the import instead of being guessed.
"""
import csv
import io
import re
import zipfile
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import load_workbook

MAX_ROWS = 5000
MAX_COLUMNS = 40
MAX_UNZIPPED_BYTES = 50 * 1024 * 1024
HEADER_SEARCH_ROWS = 60
MAX_AMOUNT = Decimal("999999999999.99")
CENT = Decimal("0.01")

_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")
_EXCEL_EPOCH = datetime(1899, 12, 30)
_MONTHS = {name: number for number, names in enumerate((
    ("ม.ค.", "มกราคม", "jan", "january"), ("ก.พ.", "กุมภาพันธ์", "feb", "february"),
    ("มี.ค.", "มีนาคม", "mar", "march"), ("เม.ย.", "เมษายน", "apr", "april"),
    ("พ.ค.", "พฤษภาคม", "may"), ("มิ.ย.", "มิถุนายน", "jun", "june"),
    ("ก.ค.", "กรกฎาคม", "jul", "july"), ("ส.ค.", "สิงหาคม", "aug", "august"),
    ("ก.ย.", "กันยายน", "sep", "september"), ("ต.ค.", "ตุลาคม", "oct", "october"),
    ("พ.ย.", "พฤศจิกายน", "nov", "november"), ("ธ.ค.", "ธันวาคม", "dec", "december"),
), start=1) for name in names}

# One column each; checked in this order, so "ถอนเงิน / ฝากเงิน" is one signed column, not a withdrawal.
SINGLE_COLUMNS = ("date", "time", "money_out", "money_in", "amount", "side", "balance")
_WORDS = {
    "date": ("วันที่", "วันเดือนปี", "วัน/เดือน/ปี", "date"),
    "time": ("เวลา", "time"),
    "money_out": ("ถอน", "เงินออก", "จ่ายออก", "หักบัญชี", "withdraw", "debit", "paid out", "money out"),
    "money_in": ("ฝาก", "เงินเข้า", "รับเข้า", "deposit", "credit", "paid in", "money in"),
    "balance": ("คงเหลือ", "balance"),
    "amount": ("จำนวนเงิน", "จํานวนเงิน", "amount"),
}
_SIDE_HEADERS = {"dr/cr", "cr/dr", "d/c", "c/d", "debit/credit", "credit/debit", "เดบิต/เครดิต"}
_TEXT_WORDS = ("รายการ", "รายละเอียด", "ช่องทาง", "หมายเหตุ", "คำอธิบาย", "จาก", "ถึง", "ผู้โอน", "ชื่อ", "description",
               "detail", "channel", "note", "memo", "remark", "transaction", "reference", "from", "to", "name")
# In a row's own text, when an amount column has no sign and there is no balance to tell the direction from.
_IN_TEXT = ("รับโอน", "ฝาก", "เงินเข้า", "ดอกเบี้ยรับ", "deposit", "received", "transfer in", "refund")
_OUT_TEXT = ("ถอน", "จ่าย", "ชำระ", "หักบัญชี", "ค่าธรรมเนียม", "โอนออก", "โอนไป", "โอนเงิน", "withdraw", "payment", "fee",
             "transfer out")
_IN_WORDS = {"cr", "c", "credit", "in", "+", "ฝาก", "เข้า", "เงินเข้า", "รับ", "รับโอน", "เครดิต"}
_OUT_WORDS = {"dr", "d", "debit", "out", "-", "ถอน", "ออก", "เงินออก", "จ่าย", "โอนออก", "เดบิต"}


class StatementError(Exception):
    """The whole file can't be used. ``code`` is what the page translates."""

    def __init__(self, code: str, **params: Any):
        super().__init__(code)
        self.code, self.params = code, params


@dataclass(frozen=True)
class Layout:
    """Which row holds the column names (1 = first row) and which column (0 = first) holds what."""

    header_row: int
    date: int
    time: int | None = None
    money_in: int | None = None
    money_out: int | None = None
    amount: int | None = None
    side: int | None = None
    balance: int | None = None
    description: tuple[int, ...] = ()

    def problem(self, width: int) -> str | None:
        single = [getattr(self, key) for key in SINGLE_COLUMNS]
        used = [c for c in (*single, *self.description) if c is not None]
        if any(c < 0 or c >= width for c in used):
            return "column_missing"
        chosen = [c for c in single if c is not None]
        # The date and time may share a cell.
        if len(chosen) - (self.time == self.date) != len(set(chosen)):
            return "column_twice"
        if self.amount is None and self.money_in is None and self.money_out is None:
            return "no_amount_column"
        if self.amount is not None and (self.money_in is not None or self.money_out is not None):
            return "two_ways_to_read_amounts"
        if self.side is not None and self.amount is None:
            return "side_without_amount"
        return None


@dataclass(frozen=True)
class StatementRow:
    number: int                 # the row in the file, 1 = first
    day: date
    at: time | None
    direction: str              # IN or OUT
    amount: Decimal             # always above zero
    balance: Decimal | None
    description: str


@dataclass
class Statement:
    rows: list[StatementRow] = field(default_factory=list)
    problems: list[dict] = field(default_factory=list)   # {"row", "code", "text"}: these stop the import
    skipped: list[dict] = field(default_factory=list)    # {"row", "text"}: no date or no amount


# ================================================================ opening the file


def _blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _csv_grid(content: bytes) -> list[list[Any]]:
    if content[:2] in (b"\xff\xfe", b"\xfe\xff"):
        encodings = ("utf-16",)
    else:
        encodings = ("utf-8-sig", "cp874")
    text = None
    for encoding in encodings:
        try:
            text = content.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None or "\x00" in text:
        raise StatementError("not_readable")
    head = text[:20000]
    delimiter = max(",;\t|", key=head.count)
    try:
        return [list(row) for row in csv.reader(io.StringIO(text), delimiter=delimiter)]
    except csv.Error:
        raise StatementError("not_readable") from None


def _xlsx_grid(content: bytes) -> list[list[Any]]:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            if "xl/workbook.xml" not in archive.namelist():
                raise StatementError("not_readable")
            if sum(info.file_size for info in archive.infolist()) > MAX_UNZIPPED_BYTES:
                raise StatementError("too_large")
        book = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except StatementError:
        raise
    except Exception:  # openpyxl raises many types for a damaged or protected file
        raise StatementError("not_readable") from None
    try:
        for sheet in book.worksheets:
            grid = []
            for values in sheet.iter_rows(values_only=True, max_col=MAX_COLUMNS):
                grid.append(list(values))
                if len(grid) > MAX_ROWS + HEADER_SEARCH_ROWS:
                    raise StatementError("too_many_rows", max=MAX_ROWS)
            if any(not _blank(v) for row in grid for v in row):
                return grid
    finally:
        book.close()
    raise StatementError("no_rows")


def read_grid(content: bytes, max_bytes: int) -> list[list[Any]]:
    """Every cell of the file, rows first. What the file is comes from its bytes, not its name."""
    if not content:
        raise StatementError("no_rows")
    if len(content) > max_bytes:
        raise StatementError("too_large", max_mb=max_bytes // (1024 * 1024))
    if content[:4] == b"%PDF":
        raise StatementError("is_pdf")
    if content[:4] == b"\xd0\xcf\x11\xe0" or content[:200].lstrip().lower().startswith((b"<html", b"<!doctype", b"<table")):
        raise StatementError("old_excel")  # .xls, a workbook with a password, or a web page named .xls
    grid = _xlsx_grid(content) if content[:2] == b"PK" else _csv_grid(content)
    if len(grid) > MAX_ROWS + HEADER_SEARCH_ROWS:
        raise StatementError("too_many_rows", max=MAX_ROWS)
    grid = [row[:MAX_COLUMNS] for row in grid]
    width = max((len(row) for row in grid), default=0)
    if width == 0 or all(_blank(v) for row in grid for v in row):
        raise StatementError("no_rows")
    return [row + [None] * (width - len(row)) for row in grid]


# ================================================================ which column is what


def header_label(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value if value is not None else "")).strip()


def _guess_columns(labels: list[str]) -> dict[str, Any]:
    found: dict[str, Any] = {}
    texts: list[int] = []
    for position, raw in enumerate(labels):
        label = raw.lower()
        if not label:
            continue
        if re.sub(r"\s*/\s*", "/", label) in _SIDE_HEADERS:
            found.setdefault("side", position)
            continue
        hits = {key for key, words in _WORDS.items() if any(word in label for word in words)}
        if {"money_in", "money_out"} <= hits:
            hits = {"amount"}
        for key in ("date", "time", "balance", "money_out", "money_in", "amount"):
            if key in hits and key not in found:
                found[key] = position
                break
        else:
            if not hits and any(word in label for word in _TEXT_WORDS):
                texts.append(position)
    if "date" in found and "time" not in found and re.search(r"เวลา|time", labels[found["date"]].lower()):
        found["time"] = found["date"]
    if "money_in" in found or "money_out" in found:
        found.pop("amount", None)
        found.pop("side", None)
    found["description"] = tuple(texts)
    return found


def guess_layout(grid: list[list[Any]]) -> Layout | None:
    """The first row that names a date and an amount, or None."""
    for number, row in enumerate(grid[:HEADER_SEARCH_ROWS], start=1):
        found = _guess_columns([header_label(v) for v in row])
        if "date" in found and ({"money_in", "money_out", "amount"} & found.keys()):
            layout = Layout(header_row=number, **found)
            if layout.problem(len(row)) is None:
                return layout
    return None


def remember(layout: Layout, grid: list[list[Any]]) -> dict:
    """The layout by column name, so it still fits when the bank moves a column."""
    labels = [header_label(v) for v in grid[layout.header_row - 1]]
    out: dict[str, Any] = {key: labels[getattr(layout, key)] for key in SINGLE_COLUMNS
                           if getattr(layout, key) is not None}
    out["description"] = [labels[c] for c in layout.description]
    return out


def recall(saved: dict | None, grid: list[list[Any]]) -> Layout | None:
    """The remembered layout found again in this file, or None when a column is gone."""
    if not saved or any(not label for label in (*(saved.get(k, "?") for k in SINGLE_COLUMNS),
                                                *saved.get("description", []))):
        return None
    for number, row in enumerate(grid[:HEADER_SEARCH_ROWS], start=1):
        labels = [header_label(v) for v in row]
        try:
            columns = {key: labels.index(saved[key]) for key in SINGLE_COLUMNS if key in saved}
            texts = tuple(labels.index(label) for label in saved.get("description", []))
            layout = Layout(header_row=number, description=texts, **columns)
        except (ValueError, TypeError):
            continue
        if layout.problem(len(row)) is None:
            return layout
    return None


# ================================================================ reading cells


def _year(text: str) -> int:
    year = int(text)
    if len(text) == 2:
        # 69 is 2569, 26 is 2026: two-digit Buddhist years are above 60 until 2643.
        year += 2500 if year > 60 else 2000
    return year - 543 if year >= 2400 else year


def _build_day(day: str, month: int, year: str) -> date | None:
    try:
        return date(_year(year), month, int(day))
    except ValueError:
        return None


def read_day(value: Any) -> date | None:
    """Day first, as Thai banks write it. Buddhist or Christian years, two or four digits."""
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        if value.year < 2400:
            return value
        try:
            return value.replace(year=value.year - 543)
        except ValueError:
            return None
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return (_EXCEL_EPOCH + timedelta(days=float(value))).date() if 20000 <= value <= 80000 else None
    text = str(value).translate(_THAI_DIGITS).strip().lower()
    match = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)", text)
    if match:
        return _build_day(match[3], int(match[2]), match[1])
    match = re.match(r"^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4}|\d{2})(?!\d)", text)
    if match:
        return _build_day(match[1], int(match[2]), match[3])
    match = re.match(r"^(\d{1,2})[\s\-/]*([^\d\s\-/]+)[\s\-/]*(\d{4}|\d{2})(?!\d)", text)
    if match:
        name = match[2]
        month = _MONTHS.get(name) or _MONTHS.get(name.rstrip(".")) or _MONTHS.get(name + ".")
        return _build_day(match[1], month, match[3]) if month else None
    return None


def read_clock(value: Any) -> time | None:
    if isinstance(value, datetime):
        return value.time().replace(microsecond=0)
    if isinstance(value, time):
        return value.replace(microsecond=0)
    if isinstance(value, float) and 0 <= value < 1:  # Excel keeps a time as a part of a day
        return (_EXCEL_EPOCH + timedelta(seconds=round(value * 86400))).time()
    match = re.search(r"(?<!\d)(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?!\d)(?!\s*[/.\-]\s*\d)",
                      str(value or "").translate(_THAI_DIGITS))
    if not match:
        return None
    try:
        return time(int(match[1]), int(match[2]), int(match[3] or 0))
    except ValueError:
        return None


def read_amount(value: Any) -> Decimal | None:
    """A signed amount; None for an empty cell or a dash. Raises ValueError for anything else."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        number = Decimal(str(value)).quantize(CENT) if isinstance(value, float) else Decimal(value)
    else:
        text = re.sub(r"[\s,฿\u200b]|บาท|thb", "", str(value).translate(_THAI_DIGITS), flags=re.IGNORECASE)
        text = text.replace("\u2212", "-").replace("\u2013", "-")
        if text in ("", "-", "--"):
            return None
        negative = text.startswith("(") and text.endswith(")")
        text = text.strip("()")
        if text.endswith("-"):
            negative, text = True, text[:-1]
        if not re.fullmatch(r"[+-]?\d+(\.\d+)?", text):
            raise ValueError(str(value))
        number = -Decimal(text) if negative else Decimal(text)
    try:
        exact = number.quantize(CENT)
    except InvalidOperation:
        raise ValueError(str(value)) from None
    if exact != number or abs(exact) > MAX_AMOUNT:
        raise ValueError(str(value))
    return exact


def _signed_amount(row: list[Any], layout: Layout) -> Decimal | None:
    """Money in above zero, money out below; None when the row moves no money."""
    if layout.amount is None:
        into = read_amount(row[layout.money_in]) if layout.money_in is not None else None
        out = read_amount(row[layout.money_out]) if layout.money_out is not None else None
        # Some banks write withdrawals with a minus sign in their own column.
        into, out = into or None, abs(out) if out else None
        if into is not None and out is not None:
            raise ValueError("both")
        if into is not None and into < 0:
            raise ValueError(str(into))
        return into if out is None else -out
    amount = read_amount(row[layout.amount]) or None
    if amount is None or layout.side is None:
        return amount
    side = header_label(row[layout.side]).lower()
    if side in _IN_WORDS:
        return abs(amount)
    if side in _OUT_WORDS:
        return -abs(amount)
    raise ValueError(side)


def _row_text(row: list[Any], columns) -> str:
    parts: list[str] = []
    for column in columns:
        text = header_label(row[column])
        if text and text not in ("-", "--") and text not in parts:
            parts.append(text)
    return " · ".join(parts)[:500]


def _has_signs(grid: list[list[Any]], layout: Layout) -> bool:
    """Is the one amount column signed? A file of plain numbers doesn't say which way money moved."""
    for row in grid[layout.header_row:]:
        value = row[layout.amount]
        if isinstance(value, str) and value.strip().startswith("+") and read_day(row[layout.date]):
            return True
        try:
            if (read_amount(value) or 0) < 0 and read_day(row[layout.date]):
                return True
        except ValueError:
            continue
    return False


def parse(grid: list[list[Any]], layout: Layout, today: date) -> Statement:
    result = Statement()
    unsigned = layout.amount is not None and layout.side is None and not _has_signs(grid, layout)
    # Every balance in file order, those of rows without an amount (the opening balance) too.
    balances: list[tuple[int, Decimal]] = []
    for number, row in enumerate(grid[layout.header_row:], start=layout.header_row + 1):
        if all(_blank(v) for v in row):
            continue
        everything = _row_text(row, range(len(row)))[:200]
        day = read_day(row[layout.date])
        try:
            balance = read_amount(row[layout.balance]) if layout.balance is not None else None
            signed = _signed_amount(row, layout)
        except ValueError:
            if day is None:  # a page header repeated in the middle
                result.skipped.append({"row": number, "text": everything})
            else:
                result.problems.append({"row": number, "code": "bad_amount", "text": everything})
            continue
        if balance is not None and (signed is None or day is not None):
            balances.append((number, balance))
        if day is None or signed is None:
            result.skipped.append({"row": number, "text": everything})
            continue
        if day > today or day.year < 2000:
            result.problems.append({"row": number, "code": "bad_date", "text": everything})
            continue
        if len(result.rows) >= MAX_ROWS:
            raise StatementError("too_many_rows", max=MAX_ROWS)
        result.rows.append(StatementRow(
            number=number, day=day, at=read_clock(row[layout.time]) if layout.time is not None else None,
            direction="IN" if signed > 0 else "OUT", amount=abs(signed), balance=balance,
            description=_row_text(row, layout.description)))
    if unsigned:
        _find_directions(grid, result, balances)
    return result


def _find_directions(grid: list[list[Any]], result: Statement, balances: list[tuple[int, Decimal]]) -> None:
    """Give each row of an unsigned amount column its direction, or a problem."""
    position = {number: at for at, (number, _) in enumerate(balances)}

    def moved(row: StatementRow, step: int) -> str | None:
        at = position.get(row.number)
        if at is None or not 0 <= at + step < len(balances):
            return None
        change = balances[at][1] - balances[at + step][1]
        return "IN" if change == row.amount else "OUT" if change == -row.amount else None

    # The balance before a row is the row above it (oldest first) or below it (newest first).
    ways = {step: [moved(row, step) for row in result.rows] for step in (-1, 1)}
    best = max(ways, key=lambda step: sum(way is not None for way in ways[step]))
    kept = []
    for row, way in zip(result.rows, ways[best]):
        if way is None:
            text = row.description.lower()
            into = any(w in text for w in _IN_TEXT)
            for word in _IN_TEXT:  # "รับโอนเงิน" also holds the words for a transfer out
                text = text.replace(word, " ")
            out = any(w in text for w in _OUT_TEXT)
            way = "IN" if into and not out else "OUT" if out and not into else None
        if way is None:
            result.problems.append({"row": row.number, "code": "no_direction",
                                    "text": _row_text(grid[row.number - 1], range(len(grid[0])))[:200]})
        else:
            kept.append(replace(row, direction=way))
    result.rows = kept
    result.problems.sort(key=lambda p: p["row"])


def _signed(row: StatementRow) -> Decimal:
    return row.amount if row.direction == "IN" else -row.amount


def balance_check(rows: list[StatementRow]) -> dict | None:
    """Does each balance follow from the one before? None without a balance on every row.

    Statements run oldest first or newest first; whichever fits better is used.
    ``newest_first`` also says which end of the file holds the closing balance.
    """
    if len(rows) < 2 or any(r.balance is None for r in rows):
        return None
    pairs = list(zip(rows, rows[1:]))
    oldest_first = [b.number for a, b in pairs if a.balance + _signed(b) != b.balance]
    newest_first = [b.number for a, b in pairs if b.balance + _signed(a) != a.balance]
    reverse = len(newest_first) < len(oldest_first)
    breaks = newest_first if reverse else oldest_first
    return {"checked": len(pairs), "breaks": len(breaks), "rows": breaks[:10], "newest_first": reverse}
