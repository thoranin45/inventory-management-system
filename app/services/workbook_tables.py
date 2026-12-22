"""Tables in an Excel workbook, shared by the accounting pack (F5) and the ledger reports (GL3)."""
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from openpyxl.styles import Font

FORMATS = {"money": "#,##0.00", "qty": "#,##0.000", "date": "yyyy-mm-dd", "int": "0"}
WIDE = ("party", "name", "reason", "documents", "description")


@dataclass(frozen=True)
class Col:
    key: str
    en: str
    th: str
    kind: str = "text"  # text | date | money | qty | int


def cell_value(value, kind: str):
    if value is None:
        return None
    if kind in ("money", "qty"):
        return float(Decimal(value))
    if kind == "date" and isinstance(value, str):
        return date.fromisoformat(value[:10])
    return value


def write_row(ws, number: int, values: list, kinds: list[str] | None = None, *, bold: bool = False) -> None:
    """Write row ``number``. Text stays text: a name that starts with "=" is not a formula."""
    for i, value in enumerate(values):
        kind = kinds[i] if kinds else "text"
        cell = ws.cell(row=number, column=i + 1, value=cell_value(value, kind))
        if cell.data_type == "f":
            cell.data_type = "s"
        if value is not None and kind in FORMATS:
            cell.number_format = FORMATS[kind]
        if bold:
            cell.font = Font(bold=True)


def next_row(ws) -> int:
    """The first free row. It looks at every cell, so call it once per table, not once per row."""
    return 1 if ws.max_row == 1 and ws.max_column == 1 and ws["A1"].value is None else ws.max_row + 1


def bold_row(ws, row: int) -> None:
    for cell in ws[row]:
        cell.font = Font(bold=True)


def add_table(ws, cols: list[Col], rows: list[dict], lang: str, total: Callable[[list[dict], Col], object] | None,
              total_label: str) -> None:
    """Header row, data rows and (optionally) a bold totals row, starting at the next free row."""
    number, kinds = next_row(ws), [c.kind for c in cols]
    write_row(ws, number, [getattr(c, lang) for c in cols], bold=True)
    for number, row in enumerate(rows, start=number + 1):
        write_row(ws, number, [row.get(c.key) for c in cols], kinds)
    if total is not None:
        values = [total_label] + [total(rows, c) if c.kind == "money" else None for c in cols[1:]]
        write_row(ws, number + 1, values, ["text", *kinds[1:]], bold=True)


def set_widths(ws, cols: list[Col]) -> None:
    for i, c in enumerate(cols, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = 30 if c.key in WIDE else 16
