"""GL3: every ledger report of one period in a single workbook, for the accountant."""
from datetime import date, datetime, timezone
from decimal import Decimal
from io import BytesIO

from fastapi import status
from openpyxl import Workbook
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppException
from app.models import CompanyProfile
from app.services import gl_report_service, gl_tax_report_service
from app.services.accounting_pack_service import company_name, period_filename
from app.services.workbook_tables import Col, add_table, next_row, set_widths, write_row

MAX_LINES = 50_000
ZERO = Decimal("0.00")

TEXT = {
    "en": {"title": "Accounting reports", "company": "Company", "tax_id": "Tax ID", "period": "Period",
           "exported": "Exported at", "version": "System version", "total": "Total", "cover": "Cover",
           "draft": "These figures have not been checked by an accountant.",
           "posting_off": "Automatic posting is off: documents are not in the ledger reports.",
           "no_opening": "No opening balances have been entered.",
           "missing": "Documents dated in or before this period that are not in the ledger",
           "trial_balance": "Trial balance", "profit_and_loss": "Profit and loss", "balance_sheet": "Balance sheet",
           "ledger": "General ledger", "sales": "Sales VAT", "purchases": "Purchase VAT", "wht": "Withholding tax",
           "earlier_profit": "Profit of earlier years", "current_profit": "Profit of this year",
           "revenue": "Revenue", "expense": "Expenses", "gross_profit": "Gross profit", "net_profit": "Net profit",
           "asset": "Assets", "liability": "Liabilities", "equity": "Equity", "as_of": "As at",
           "liabilities_and_equity": "Liabilities and equity", "year_from": "This year is counted from",
           "brought": "Brought forward", "reversal": "Reversal of", "payable": "VAT payable (below zero: claim back)",
           "not_claimable": "VAT on supplier bills that cannot be claimed (not in the list)",
           "wht_paid": "Tax we withheld from suppliers", "wht_received": "Tax customers withheld from us",
           "ISSUED": "Issued", "VOID": "Void", "VOID_LATER": "Voided in a later month",
           "PND3": "PND 3", "PND53": "PND 53"},
    "th": {"title": "รายงานบัญชี", "company": "บริษัท", "tax_id": "เลขประจำตัวผู้เสียภาษี", "period": "ช่วงเวลา",
           "exported": "ส่งออกเมื่อ", "version": "เวอร์ชันระบบ", "total": "รวม", "cover": "หน้าปก",
           "draft": "ตัวเลขชุดนี้ยังไม่ผ่านการตรวจจากนักบัญชี",
           "posting_off": "ยังไม่ได้เปิดลงบัญชีอัตโนมัติ เอกสารในระบบจึงไม่อยู่ในรายงานจากบัญชีแยกประเภท",
           "no_opening": "ยังไม่ได้บันทึกยอดยกมา",
           "missing": "เอกสารถึงสิ้นช่วงนี้ที่ยังไม่ได้ลงบัญชี",
           "trial_balance": "งบทดลอง", "profit_and_loss": "งบกำไรขาดทุน", "balance_sheet": "งบดุล",
           "ledger": "บัญชีแยกประเภท", "sales": "ภาษีขาย", "purchases": "ภาษีซื้อ", "wht": "ภาษีหัก ณ ที่จ่าย",
           "earlier_profit": "กำไร(ขาดทุน)ของปีก่อน ๆ", "current_profit": "กำไร(ขาดทุน)ของปีนี้",
           "revenue": "รายได้", "expense": "ค่าใช้จ่าย", "gross_profit": "กำไรขั้นต้น", "net_profit": "กำไร(ขาดทุน)สุทธิ",
           "asset": "สินทรัพย์", "liability": "หนี้สิน", "equity": "ส่วนของเจ้าของ", "as_of": "ณ วันที่",
           "liabilities_and_equity": "หนี้สินและส่วนของเจ้าของ", "year_from": "ยอดสะสมปีนี้นับจาก",
           "brought": "ยอดยกมา", "reversal": "กลับรายการของ", "payable": "ภาษีที่ต้องชำระ (ติดลบ = ขอคืน)",
           "not_claimable": "ภาษีซื้อในบิลผู้จำหน่ายที่ขอคืนไม่ได้ (ไม่อยู่ในรายการ)",
           "wht_paid": "ภาษีที่เราหักจากผู้จำหน่าย", "wht_received": "ภาษีที่ลูกค้าหักเราไว้",
           "ISSUED": "ออกแล้ว", "VOID": "ยกเลิก", "VOID_LATER": "ยกเลิกในเดือนหลัง",
           "PND3": "ภ.ง.ด.3", "PND53": "ภ.ง.ด.53"},
}

_CODE, _NAME = Col("code", "Code", "รหัสบัญชี"), Col("name", "Account", "ชื่อบัญชี")
_PARTY = [Col("party", "Name", "ชื่อ"), Col("tax_id", "Tax ID", "เลขประจำตัวผู้เสียภาษี"), Col("branch", "Branch", "สาขา")]
TRIAL_BALANCE = [
    _CODE, _NAME, Col("brought_debit", "Brought forward debit", "ยกมา เดบิต", "money"),
    Col("brought_credit", "Brought forward credit", "ยกมา เครดิต", "money"),
    Col("debit", "Debit in the period", "เดบิตในช่วงนี้", "money"),
    Col("credit", "Credit in the period", "เครดิตในช่วงนี้", "money"),
    Col("closing_debit", "Closing debit", "คงเหลือ เดบิต", "money"),
    Col("closing_credit", "Closing credit", "คงเหลือ เครดิต", "money")]
PROFIT_AND_LOSS = [_CODE, _NAME, Col("period", "This period", "ช่วงนี้", "money"),
                   Col("year", "Year to date", "สะสมปีนี้", "money")]
BALANCE_SHEET = [_CODE, _NAME, Col("amount", "Amount", "จำนวนเงิน", "money")]
LEDGER = [
    _CODE, _NAME, Col("entry_date", "Date", "วันที่", "date"), Col("entry_number", "Entry", "เลขที่รายการ"),
    Col("document_number", "Document", "เอกสาร"), Col("description", "Description", "คำอธิบาย"),
    Col("party", "Customer or supplier", "ลูกค้า/ผู้จำหน่าย"), Col("debit", "Debit", "เดบิต", "money"),
    Col("credit", "Credit", "เครดิต", "money"), Col("balance", "Balance (debit - credit)", "คงเหลือ (เดบิต - เครดิต)", "money")]
SALES_VAT = [
    Col("date", "Date", "วันที่", "date"), Col("number", "Number", "เลขที่"),
    Col("refers_to", "Refers to invoice", "อ้างถึงใบแจ้งหนี้"), *_PARTY,
    Col("base", "Before VAT", "มูลค่าก่อนภาษี", "money"), Col("vat", "VAT", "ภาษีมูลค่าเพิ่ม", "money"),
    Col("state", "Status", "สถานะ")]
PURCHASE_VAT = [
    Col("date", "Date", "วันที่", "date"), Col("number", "Our number", "เลขที่ในระบบ"),
    Col("tax_invoice_number", "Supplier's tax invoice", "เลขที่ใบกำกับภาษี"),
    Col("tax_invoice_date", "Tax invoice date", "วันที่ใบกำกับภาษี", "date"), *_PARTY,
    Col("base", "Before VAT", "มูลค่าก่อนภาษี", "money"), Col("vat", "VAT", "ภาษีมูลค่าเพิ่ม", "money"),
    Col("state", "Status", "สถานะ")]
WHT = [
    Col("date", "Date", "วันที่", "date"), Col("number", "Number", "เลขที่"), *_PARTY,
    Col("document", "Document paid", "เอกสารที่ชำระ"), Col("base", "Before VAT", "มูลค่าก่อนภาษี", "money"),
    Col("wht", "Tax withheld", "ภาษีที่หัก", "money"), Col("certificate", "Certificate no.", "เลขที่หนังสือรับรอง"),
    Col("form_name", "Form", "แบบยื่น"), Col("state", "Status", "สถานะ")]


class _Sheet:
    """Rows written one under another. Asking openpyxl for the last row each time is slow on a long sheet."""

    def __init__(self, wb: Workbook, title: str, cols: list[Col], lang: str):
        self.ws, self.cols, self.kinds, self.row = wb.create_sheet(title), cols, [c.kind for c in cols], 0
        set_widths(self.ws, cols)
        self.values([getattr(c, lang) for c in cols], kinds=["text"] * len(cols), bold=True)
        self.ws.freeze_panes = "A2"

    def values(self, values: list, *, kinds: list[str] | None = None, bold: bool = False) -> None:
        self.row += 1
        write_row(self.ws, self.row, values, kinds or self.kinds, bold=bold)

    def add(self, row: dict, *, bold: bool = False) -> None:
        self.values([row.get(c.key) for c in self.cols], bold=bold)


def _name(account: dict, lang: str) -> str:
    return account["name_th"] if lang == "th" else account["name_en"] or account["name_th"]


def _statement(sheet: _Sheet, rows: list[dict], lang: str) -> None:
    for row in rows:
        sheet.add({**row, "name": "    " * row["level"] + _name(row, lang)}, bold=row["is_group"])


def _trial_balance(wb: Workbook, report: dict, text: dict, lang: str) -> None:
    sheet = _Sheet(wb, text["trial_balance"], TRIAL_BALANCE, lang)
    for row in report["rows"]:
        sheet.add({**row, "name": _name(row, lang)})
    if report["earlier_profit"]:
        sheet.add({**report["earlier_profit"], "name": text["earlier_profit"]})
    sheet.add({**report["totals"], "name": text["total"]}, bold=True)


def _profit_and_loss(wb: Workbook, report: dict, text: dict, lang: str) -> None:
    sheet = _Sheet(wb, text["profit_and_loss"], PROFIT_AND_LOSS, lang)
    for section in ("revenue", "expense"):
        _statement(sheet, report[section]["rows"], lang)
        sheet.add({**report[section]["total"], "name": f"{text['total']}{' ' if lang == 'en' else ''}"
                                                       f"{text[section].lower()}"}, bold=True)
        sheet.values([])
    if report["gross_profit"]:
        sheet.add({**report["gross_profit"], "name": text["gross_profit"]}, bold=True)
    sheet.add({**report["net_profit"], "name": text["net_profit"]}, bold=True)
    sheet.values([])
    sheet.values([None, text["year_from"], report["year_start"]], kinds=["text", "text", "date"])


def _balance_sheet(wb: Workbook, report: dict, text: dict, lang: str) -> None:
    sheet = _Sheet(wb, text["balance_sheet"], BALANCE_SHEET, lang)
    sheet.values([None, text["as_of"], report["as_of"]], kinds=["text", "text", "date"])
    for section in ("asset", "liability", "equity"):
        _statement(sheet, report[section]["rows"], lang)
        if section == "equity":
            for key in ("earlier_profit", "current_profit"):
                sheet.add({"name": text[key], "amount": report[key]})
        sheet.add({"name": f"{text['total']}{' ' if lang == 'en' else ''}{text[section].lower()}",
                   "amount": report[section]["total"]}, bold=True)
        sheet.values([])
    sheet.add({"name": text["liabilities_and_equity"], "amount": report["liabilities_and_equity"]}, bold=True)


def _ledger(wb: Workbook, trial_balance: dict, lines: list, text: dict, lang: str) -> None:
    """Every account under the other: what was brought forward, then its lines."""
    sheet = _Sheet(wb, text["ledger"], LEDGER, lang)
    by_account: dict[int, list] = {}
    for line in lines:
        by_account.setdefault(line["account_id"], []).append(line)
    for account in trial_balance["rows"]:
        name = _name(account, lang)
        balance = account["brought_debit"] - account["brought_credit"]
        sheet.add({"code": account["code"], "name": name, "description": text["brought"], "balance": balance}, bold=True)
        for line in by_account.get(account["id"], ()):
            balance += line["debit"] - line["credit"]
            description = line["description"]
            if line["reverses_entry_number"]:  # the posting service writes these in English
                description = description.replace("Reversal of", text["reversal"], 1).removesuffix(": no reason given")
            sheet.add({**line, "code": account["code"], "name": name, "balance": balance,
                       "description": description + (f" ({line['note']})" if line["note"] else "")})


def _documents(rows: list[dict], text: dict) -> list[dict]:
    return [{**row, "state": text[row["status"]], "form_name": text.get(row.get("form"))} for row in rows]


def _sum(rows: list[dict], col: Col) -> Decimal:
    return sum((row[col.key] for row in rows), ZERO)


def _tax(wb: Workbook, vat: dict, wht: dict, text: dict, lang: str) -> None:
    for side, cols in (("sales", SALES_VAT), ("purchases", PURCHASE_VAT)):
        ws = wb.create_sheet(text[side])
        add_table(ws, cols, _documents(vat[side]["rows"], text), lang, _sum, text["total"])
        set_widths(ws, cols)
        ws.freeze_panes = "A2"
    ws = wb.create_sheet(text["wht"])
    for i, side in enumerate(("paid", "received")):
        write_row(ws, next_row(ws) + i, [text[f"wht_{side}"]], bold=True)  # a blank row between the two tables
        add_table(ws, WHT if side == "paid" else [c for c in WHT if c.key != "form_name"],
                  _documents(wht[side]["rows"], text), lang, _sum, text["total"])
    set_widths(ws, WHT)


def reports_xlsx(db: Session, date_from: date | None, date_to: date | None, lang: str) -> tuple[str, bytes]:
    """(file name, workbook)."""
    trial_balance = gl_report_service.trial_balance(db, date_from, date_to)
    date_from, date_to = trial_balance["date_from"], trial_balance["date_to"]
    lines = gl_report_service.ledger_lines(db, date_from, date_to, MAX_LINES + 1)
    if len(lines) > MAX_LINES:
        raise AppException(message=f"Export too large ({len(lines)} rows > {MAX_LINES}); narrow the filters and retry",
                           status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)
    vat = gl_tax_report_service.vat_report(db, date_from, date_to)
    wht = gl_tax_report_service.withholding_tax_report(db, date_from, date_to)
    text, profile, basis = TEXT[lang], db.get(CompanyProfile, 1), trial_balance["basis"]

    wb = Workbook()
    cover = wb.active
    cover.title = text["cover"]
    rows: list[tuple[list, list[str] | None]] = [
        ([text["company"], company_name(profile, lang)], None),
        ([text["tax_id"], profile.tax_id if profile else None], None),
        ([text["period"], date_from, date_to], ["text", "date", "date"]),
        ([text["exported"], datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")], None),
        ([text["version"], settings.app_version], None),
        ([], None),
        ([text["payable"], vat["payable"]], ["text", "money"]),
        ([text["not_claimable"], vat["not_claimable"]["vat"]], ["text", "money"]),
        ([text["missing"], basis["missing_documents"]], ["text", "int"]),
        ([], None),
        ([text["draft"]], None),
        *([] if basis["posting_enabled"] else [([text["posting_off"]], None)]),
        *([] if basis["opening_balances"] else [([text["no_opening"]], None)]),
    ]
    write_row(cover, 1, [text["title"]], bold=True)
    for number, (values, kinds) in enumerate(rows, start=2):
        write_row(cover, number, values, kinds)
    for letter, width in (("A", 48), ("B", 30), ("C", 14)):
        cover.column_dimensions[letter].width = width

    _trial_balance(wb, trial_balance, text, lang)
    _profit_and_loss(wb, gl_report_service.profit_and_loss(db, date_from, date_to), text, lang)
    _balance_sheet(wb, gl_report_service.balance_sheet(db, date_to), text, lang)
    _ledger(wb, trial_balance, lines, text, lang)
    _tax(wb, vat, wht, text, lang)

    buffer = BytesIO()
    wb.save(buffer)
    return period_filename("accounting_reports", date_from, date_to), buffer.getvalue()
