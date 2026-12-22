"""I6: reading a bank's export file, whichever bank it is from (no database)."""
import io
from datetime import date, datetime, time
from decimal import Decimal

import pytest
from openpyxl import Workbook

from app.services import bank_statement_file as files
from app.services.bank_statement_file import Layout, StatementError

TODAY = date(2027, 3, 31)
MAX = 5 * 1024 * 1024


def _csv(text: str, encoding="utf-8-sig") -> bytes:
    return text.strip("\n").encode(encoding)


def _xlsx(rows) -> bytes:
    book = Workbook()
    for row in rows:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _read(content: bytes, layout: Layout | None = None):
    grid = files.read_grid(content, MAX)
    layout = layout or files.guess_layout(grid)
    return layout, files.parse(grid, layout, TODAY)


def _short(parsed) -> list[tuple]:
    return [(r.day.isoformat(), r.direction, str(r.amount), str(r.balance)) for r in parsed.rows]


EXPECTED = [("2027-03-01", "IN", "1070.00", "11070.00"), ("2027-03-02", "OUT", "500.50", "10569.50"),
            ("2027-03-02", "OUT", "10.00", "10559.50")]

TWO_COLUMNS = """
ธนาคารตัวอย่าง จำกัด (มหาชน),,,,,
เลขที่บัญชี,xxx-x-x1234-x,,,,
วันที่,เวลา,รายการ,ถอนเงิน,ฝากเงิน,ยอดคงเหลือ,รายละเอียด
01/03/70,,ยอดยกมา,,,"10,000.00",
01/03/70,09:15,รับโอนเงิน,,"1,070.00","11,070.00",จาก SCB X9876 บจก. กรีนลีฟ
02/03/70,10:00,โอนเงิน,500.50,,"10,569.50",ไป KBANK X1111 นาย ก
02/03/70,10:00,ค่าธรรมเนียม,10.00,,"10,559.50",
,,รวม,510.50,"1,070.00",,
"""


@pytest.mark.parametrize("content", [
    _csv(TWO_COLUMNS), _csv(TWO_COLUMNS, "cp874"), _csv(TWO_COLUMNS, "utf-16"),
    _csv(TWO_COLUMNS.replace(',"10,000.00"', ";10000.00").replace(",", ";").replace('"1;070.00"', '"1,070.00"')
         .replace('"11;070.00"', '"11,070.00"').replace('"10;569.50"', '"10,569.50"')
         .replace('"10;559.50"', '"10,559.50"')),
], ids=["utf-8", "windows-874", "utf-16", "semicolons"])
def test_a_withdrawal_and_a_deposit_column(content):
    layout, parsed = _read(content)
    assert layout == Layout(header_row=3, date=0, time=1, money_out=3, money_in=4, balance=5, description=(2, 6))
    assert _short(parsed) == EXPECTED and parsed.problems == []
    assert parsed.rows[0].at == time(9, 15)
    assert parsed.rows[0].description == "รับโอนเงิน · จาก SCB X9876 บจก. กรีนลีฟ"
    assert [s["row"] for s in parsed.skipped] == [4, 8]  # brought forward, and the totals
    assert files.balance_check(parsed.rows) == {"checked": 2, "breaks": 0, "rows": [], "newest_first": False}


def test_an_excel_file_with_real_dates_and_numbers():
    _layout, parsed = _read(_xlsx([
        ["Statement"], [], ["Date/Time", "Description", "Withdrawal", "Deposit", "Balance"],
        [datetime(2027, 3, 1, 9, 15), "Transfer from X9876", None, 1070, 11070],
        [datetime(2027, 3, 2, 10, 0), "Transfer to X1111", 500.5, None, 10569.5],
        [datetime(2027, 3, 2, 10, 0), "Fee", 10.0, None, 10559.5]]))
    assert _short(parsed) == EXPECTED and parsed.rows[0].at == time(9, 15)


SIGNED = """
Date,Description,Amount,Balance
2 Mar 2027,Fee,-10.00,"10,559.50"
2 Mar 2027,Transfer to X1111,"(500.50)","10,569.50"
1 Mar 2027,Transfer from X9876,"1,070.00","11,070.00"
"""
SIDES = """
วันที่,รายละเอียด,จำนวนเงิน,DR / CR,คงเหลือ
1 มี.ค. 2570,รับโอน,1070.00,CR,11070.00
2 มีนาคม 2570,โอน,500.50,DR,10569.50
๒/๓/๒๕๗๐,ค่าธรรมเนียม,10.00,dr,10559.50
"""
UNSIGNED = """
วันที่,รายการ,ถอนเงิน / ฝากเงิน,ยอดคงเหลือ
01-03-2027,ยอดยกมา,,10000.00
01-03-2027,โอน,1070.00,11070.00
02-03-2027,โอน,500.50,10569.50
02-03-2027,โอน,10.00,10559.50
"""


@pytest.mark.parametrize("text, newest_first", [(SIGNED, True), (SIDES, False), (UNSIGNED, False)],
                         ids=["signed", "debit-credit-word", "no-sign"])
def test_one_amount_column(text, newest_first):
    _layout, parsed = _read(_csv(text))
    rows = _short(parsed)
    assert parsed.problems == []
    assert (rows[::-1] if newest_first else rows) == EXPECTED
    check = files.balance_check(parsed.rows)
    assert (check["breaks"], check["newest_first"]) == (0, newest_first)


def test_without_a_sign_or_a_balance_the_words_decide_or_a_person_does():
    _layout, parsed = _read(_csv("""
วันที่,รายการ,จำนวนเงิน
01/03/2027,รับโอนเงิน,1070.00
02/03/2027,โอนเงิน,500.50
02/03/2027,QR 12345,10.00
"""))
    assert [(r.direction, str(r.amount)) for r in parsed.rows] == [("IN", "1070.00"), ("OUT", "500.50")]
    assert [(p["row"], p["code"]) for p in parsed.problems] == [(4, "no_direction")]


def test_a_row_that_cannot_be_read_is_a_problem_not_a_gap():
    layout, parsed = _read(_csv("""
วันที่,รายการ,ถอนเงิน,ฝากเงิน,คงเหลือ
01/03/2027,ก,,"1,07O.00",1
01/03/2027,ข,5.00,5.00,1
01/04/2027,ค,,5.00,1
31/02/2027,ง,,5.00,1
วันที่,รายการ,ถอนเงิน,ฝากเงิน,คงเหลือ
01/03/2027,จ,,0.005,1
01/03/2027,ฉ,0.00,0.00,1
"""))
    assert [(p["row"], p["code"]) for p in parsed.problems] == [
        (2, "bad_amount"), (3, "bad_amount"), (4, "bad_date"), (7, "bad_amount")]
    # 31 February is no date; a repeated page header; a row that moves nothing.
    assert [s["row"] for s in parsed.skipped] == [5, 6, 8] and parsed.rows == []


def test_swapped_columns_break_every_balance():
    layout, _parsed = _read(_csv(TWO_COLUMNS))
    swapped = Layout(**{**layout.__dict__, "money_in": layout.money_out, "money_out": layout.money_in})
    _layout, parsed = _read(_csv(TWO_COLUMNS), swapped)
    check = files.balance_check(parsed.rows)
    assert check["checked"] == 2 and check["breaks"] == 2


def test_the_layout_is_remembered_by_name_and_survives_a_moved_column():
    grid = files.read_grid(_csv(TWO_COLUMNS), MAX)
    saved = files.remember(files.guess_layout(grid), grid)
    moved = files.read_grid(_csv("""
ยอดคงเหลือ,วันที่,เวลา,รายการ,ช่องทาง,ถอนเงิน,ฝากเงิน,รายละเอียด
11070.00,01/03/70,09:15,รับโอนเงิน,K PLUS,,1070.00,จาก
"""), MAX)
    assert files.recall(saved, moved) == Layout(header_row=1, date=1, time=2, money_out=5, money_in=6, balance=0,
                                                description=(3, 7))
    assert files.recall(saved, files.read_grid(_csv(SIGNED), MAX)) is None
    assert files.recall(None, moved) is None


@pytest.mark.parametrize("layout, problem", [
    (Layout(1, date=0, amount=9), "column_missing"),
    (Layout(1, date=0, amount=0), "column_twice"),
    (Layout(1, date=0), "no_amount_column"),
    (Layout(1, date=0, amount=1, money_in=2), "two_ways_to_read_amounts"),
    (Layout(1, date=0, money_in=2, side=1), "side_without_amount"),
    (Layout(1, date=0, time=0, amount=1), None),
])
def test_a_layout_that_cannot_work_is_named(layout, problem):
    assert layout.problem(5) == problem


@pytest.mark.parametrize("content, code", [
    (b"", "no_rows"), (b" , ,\n,,\n", "no_rows"), (b"%PDF-1.7 ...", "is_pdf"),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest", "old_excel"), (b"<html><table>", "old_excel"),
    (b"PK\x03\x04 broken", "not_readable"), (b"a,b\x00c\n", "not_readable"),
    (b"a,b\n" * 5100, "too_many_rows"), (_xlsx([["a", 1]] * 5100), "too_many_rows"),
    (b"x" * 101, "too_large"),
])
def test_a_file_that_cannot_be_used(content, code):
    with pytest.raises(StatementError) as error:
        files.read_grid(content, 100 if code == "too_large" else MAX)
    assert error.value.code == code


@pytest.mark.parametrize("value, expected", [
    ("1/3/70", "2027-03-01"), ("01.03.2570", "2027-03-01"), ("2027-03-01T10:00", "2027-03-01"),
    ("1 มีนาคม 2570", "2027-03-01"), ("01MAR27", "2027-03-01"), (46447, "2027-03-01"),
    (datetime(2570, 3, 1), "2027-03-01"), ("29/02/2571", "2028-02-29"), (datetime(2570, 2, 28), "2027-02-28"),
    ("12345", None), (5, None), (None, None), (True, None), ("1 xyz 27", None), ("32/01/27", None),
])
def test_dates(value, expected):
    day = files.read_day(value)
    assert (day.isoformat() if day else None) == expected


@pytest.mark.parametrize("value, expected", [
    ("฿1,234.50", "1234.50"), ("1,234.50-", "-1234.50"), ("(5)", "-5.00"), ("−5.00", "-5.00"), ("+5", "5.00"),
    (0.1 + 0.2, "0.30"), ("-", None), (" ", None), (None, None), ("๑๒.๕๐", "12.50"),
])
def test_amounts(value, expected):
    amount = files.read_amount(value)
    assert amount == (Decimal(expected) if expected else None)


@pytest.mark.parametrize("value", ["1.234,50", "abc", "1.005", "9" * 40, "5 CR"])
def test_an_unclear_amount_is_never_guessed(value):
    with pytest.raises(ValueError):
        files.read_amount(value)


@pytest.mark.parametrize("value, expected", [
    ("09:15", time(9, 15)), ("01/03/70 09:15:30", time(9, 15, 30)), ("9.15 น.", time(9, 15)), (0.5, time(12)),
    ("01.03.2570", None), ("25:00", None), (time(8, 1, 2, 3), time(8, 1, 2)), (None, None),
])
def test_times(value, expected):
    assert files.read_clock(value) == expected
