"""What the shop has to send in about its employees, from the pay runs that were paid. The system sends nothing.

    PND1   tax withheld, a month by the day it was PAID         the 7th of the next month
    SSO    social security (Sor Por Sor 1-10), a month WORKED   the 15th of the month after it was withheld
    PND1A  everything paid in a tax year                        the end of February
    CERT   each employee's certificate of the year (50 bis)     15 February; one month after leaving

- The owner is never in them: they are not employed by their own shop.
- A due day on a Saturday or Sunday moves to Monday, except for certificates. Public holidays are not known here,
  and neither is the longer time for sending in online: the day shown is never later than the law's.
- What was sent in is kept with its totals. When a run is voided or paid later, the totals differ and it shows.
- The audit log names the form and the month, never an amount.
"""
import calendar
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO
from typing import NamedTuple

from fastapi import status
from openpyxl import Workbook
from sqlalchemy import extract, or_, select
from sqlalchemy.orm import Session

from app.core import batch_eligibility
from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, CompanyProfile, Employee, PayrollFiling, PayRun, PayRunItem, User
from app.schemas.payroll_schema import FilingInput
from app.services import pay_run_service, payroll_certificate_pdf, quotation_service
from app.services.workbook_tables import write_row

ZERO = Decimal("0.00")
BUDDHIST_ERA = 543
MONTHLY, YEARLY = ("PND1", "SSO"), ("PND1A", "CERT")
REMIND_DAYS = 7  # the bell shows a form this long before it is due
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEAD_OFFICE = "000000"


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


class Line(NamedTuple):
    """One person in a form. ``income``: what the form counts (for social security, without overtime and bonus)."""

    employee: Employee
    paid_on: date
    income: Decimal
    tax: Decimal
    sso: Decimal
    sso_employer: Decimal


# ================================================================ what is in a form


def _month(day: date) -> date:
    return day.replace(day=1)


def _paid_lines(db: Session, year: int) -> list:
    """Every pay of an employee that a form of this year may count: paid in it, or for a month of it."""
    return db.execute(
        select(PayRun, PayRunItem, Employee).join(PayRunItem, PayRunItem.pay_run_id == PayRun.id)
        .join(Employee, Employee.id == PayRunItem.employee_id)
        .where(PayRun.status == "PAID", PayRunItem.kind == "EMPLOYEE",
               or_(extract("year", PayRun.pay_date) == year, extract("year", PayRun.period_month) == year))
        .order_by(Employee.employee_code, PayRun.pay_date, PayRun.id)).all()


def _forms(db: Session, year: int) -> dict[tuple[str, date, int | None], list[Line]]:
    """(form, period, whose certificate) -> its lines, only where there is something to tell."""
    forms: dict[tuple[str, date, int | None], list[Line]] = {}
    january = date(year, 1, 1)
    for run, item, employee in _paid_lines(db, year):
        line = Line(employee, run.pay_date, item.gross, item.tax, item.sso_employee, item.sso_employer)
        if run.pay_date.year == year:
            forms.setdefault(("PND1", _month(run.pay_date), None), []).append(line)
            for key in (("PND1A", january, None), ("CERT", january, employee.id)):
                people = forms.setdefault(key, [])  # one line a person; the pays come sorted by person
                so_far = people.pop() if people and people[-1].employee.id == employee.id else None
                people.append(line if so_far is None else
                              Line(employee, run.pay_date, *(a + b for a, b in zip(so_far[2:], line[2:]))))
        if run.period_month.year == year and item.sso_employee > 0:
            wage = item.gross - pay_run_service.special_pay(item)
            forms.setdefault(("SSO", run.period_month, None), []).append(line._replace(income=wage))
    return forms


def _working_day(day: date) -> date:
    return day + timedelta(days=7 - day.weekday()) if day.weekday() >= 5 else day


def _next_month(month: date) -> date:
    return (month + timedelta(days=31)).replace(day=1)


def _due(form: str, period: date, lines: list[Line]) -> date:
    if form == "PND1":
        return _working_day(_next_month(period).replace(day=7))
    if form == "SSO":
        return _working_day(_next_month(_month(min(line.paid_on for line in lines))).replace(day=15))
    if form == "PND1A":
        year = period.year + 1
        return _working_day(date(year, 2, calendar.monthrange(year, 2)[1]))
    left = lines[0].employee.end_date
    if left is not None and left.year == period.year:
        following = _next_month(_month(left))
        return following.replace(day=min(left.day, calendar.monthrange(following.year, following.month)[1]))
    return date(period.year + 1, 2, 15)


def _over(form: str, period: date, lines: list[Line], today: date) -> bool:
    """Whether nothing more is expected in it."""
    if form == "CERT":
        left = lines[0].employee.end_date
        return today.year > period.year or (left is not None and left < today)
    if form == "PND1A":
        return today.year > period.year
    return today >= _next_month(period)


def _amount(form: str, lines: list[Line]) -> Decimal:
    """What goes to the office: the tax, or both sides' social security."""
    if form == "SSO":
        return sum((line.sso + line.sso_employer for line in lines), ZERO)
    return sum((line.tax for line in lines), ZERO)


def _income(lines: list[Line]) -> Decimal:
    return sum((line.income for line in lines), ZERO)


def _state(form: str, period: date, lines: list[Line], sent: PayrollFiling | None, today: date) -> str:
    if sent is not None:
        same = (sent.headcount, sent.income_total, sent.amount_total) == (len(lines), _income(lines), _amount(form, lines))
        return "SENT" if same else "CHANGED"
    if today > _due(form, period, lines):
        return "LATE"
    return "READY" if _over(form, period, lines, today) else "RUNNING"


def _problems(form: str, lines: list[Line], profile: CompanyProfile | None) -> list[dict]:
    """What the file or the certificate can't do without."""
    problems = []
    if form != "SSO" and not (profile and profile.tax_id):
        problems.append({"code": "SHOP_TAX_ID", "employee_id": None, "name": None})
    if form == "CERT" and not (profile and profile.address_th):
        problems.append({"code": "SHOP_ADDRESS", "employee_id": None, "name": None})
    seen = set()
    for person in (line.employee for line in lines):
        if person.id in seen:
            continue
        seen.add(person.id)
        parts = person.address_parts or {}
        if not person.national_id:
            problems.append({"code": "NATIONAL_ID", "employee_id": person.id, "name": person.full_name})
        if form == "PND1A" and not all(parts.get(name) for name in ("district", "province", "postal_code")) or (
                form == "CERT" and not person.address):
            problems.append({"code": "ADDRESS", "employee_id": person.id, "name": person.full_name})
    return problems


# ================================================================ reading


def _sent(db: Session, *periods: date) -> dict[tuple[str, date, int | None], PayrollFiling]:
    rows = db.execute(select(PayrollFiling).where(PayrollFiling.period.between(min(periods), max(periods)))).scalars()
    return {(row.form, row.period, row.employee_id): row for row in rows}


def year_service(db: Session, year: int) -> dict:
    today = batch_eligibility.business_today()
    profile = db.get(CompanyProfile, 1)
    forms, sent = _forms(db, year), _sent(db, date(year, 1, 1), date(year, 12, 1))
    # marked as sent in, and every pay in it was voided since
    for key in sent.keys() - forms.keys():
        forms[key] = []
    order = (*MONTHLY, *YEARLY)
    rows = []
    for key in sorted(forms, key=lambda k: (k[0] in YEARLY, k[1], order.index(k[0]), k[2] or 0)):
        (form, period, employee_id), lines, filing = key, forms[key], sent.get(key)
        rows.append({
            "form": form, "period": period, "employee_id": employee_id,
            "due_on": _due(form, period, lines) if lines else None,
            "over": _over(form, period, lines, today) if lines else True,
            "state": _state(form, period, lines, filing, today) if lines else "CHANGED",
            "headcount": len({line.employee.id for line in lines}),
            "income_total": _income(lines), "amount_total": _amount(form, lines),
            "problems": _problems(form, lines, profile),
            "filing": filing and {"id": filing.id, "submitted_on": filing.submitted_on, "reference": filing.reference,
                                  "income_total": filing.income_total, "amount_total": filing.amount_total},
            "lines": [{
                "employee_id": line.employee.id, "employee_code": line.employee.employee_code,
                "full_name": line.employee.full_name, "paid_on": line.paid_on, "income": line.income, "tax": line.tax,
                "sso_employee": line.sso, "sso_employer": line.sso_employer,
            } for line in lines],
        })
    return phase8_json({"year": year, "today": today, "items": rows})


def waiting_count(db: Session) -> int:
    """For the bell: forms due within a week or already late, and those that changed after they were sent in."""
    today = batch_eligibility.business_today()
    count = 0
    for year in (today.year - 1, today.year):
        sent = _sent(db, date(year, 1, 1), date(year, 12, 1))
        forms = _forms(db, year)
        count += len(sent.keys() - forms.keys())
        for key, lines in forms.items():
            state = _state(key[0], key[1], lines, sent.get(key), today)
            soon = _due(key[0], key[1], lines) <= today + timedelta(days=REMIND_DAYS)
            count += state in ("LATE", "CHANGED") or (state == "READY" and soon)
    return count


def _one(db: Session, form: str, period: date, employee_id: int | None = None) -> list[Line]:
    if period.day != 1 or (form in YEARLY and period.month != 1):
        _error("Send the first day of the month, or of the year", status.HTTP_422_UNPROCESSABLE_CONTENT)
    lines = _forms(db, period.year).get((form, period, employee_id))
    if not lines:
        _error("Nobody was paid anything this form is about", status.HTTP_404_NOT_FOUND)
    return lines


def _complete(form: str, lines: list[Line], profile: CompanyProfile | None) -> None:
    if problems := _problems(form, lines, profile):
        _error("Something is missing: " + ", ".join(sorted({problem["code"] for problem in problems})))


# ================================================================ the files

_NOT_ALLOWED = str.maketrans({"/": "-", **dict.fromkeys("*+\\!$%#&@,'\"|\r\n\t")})


def _word(value, limit: int) -> str:
    """Text the Revenue Department's file takes; "99/1" becomes "99-1", as "/" is not allowed in it."""
    return " ".join(str(value or "").translate(_NOT_ALLOWED).split())[:limit]


def tax_file(form: str, period: date, lines: list[Line], profile: CompanyProfile) -> tuple[bytes, str]:
    """The Revenue Department's text format V2 (16 June 2025) for PND 1 and PND 1 Kor: 22 and 26 fields, UTF-8, "|"."""
    year = f"{period.year + BUDDHIST_ERA}"
    month = "00" if form == "PND1A" else f"{period.month:02d}"
    branch = (profile.branch_code or "").zfill(6)
    income, tax = _income(lines), _amount(form, lines)
    head = ["H", "0000", profile.tax_id, branch, "1", form, profile.tax_id, branch, "สำนักงานใหญ่", "0", month, year,
            "V" if profile.vat_registered else "", "00", len(lines), income, tax, "0.00", tax, "0.00", profile.tax_id, "2"]
    rows = [head]
    for number, line in enumerate(lines, start=1):
        person, parts = line.employee, line.employee.address_parts or {}
        day = date(period.year, 12, 31) if form == "PND1A" else line.paid_on
        place = lambda name, limit: _word(parts.get(name), limit)  # noqa: E731
        rows.append([
            "D", number, branch, person.national_id, "0" * 10, _word(person.title, 100) or "-", _word(person.first_name, 100),
            _word(person.last_name, 80), f"{day:%d%m}{day.year + BUDDHIST_ERA}", "0.00", line.income, line.tax, "1", "1",
            place("building", 40), place("room", 20), place("floor", 20), "", place("house_no", 40), place("moo", 20),
            place("soi", 100), place("road", 100), place("subdistrict", 50), place("district", 50), place("province", 50),
            place("postal_code", 5)])
    text = "\r\n".join("|".join(str(value) for value in row) for row in rows) + "\r\n"
    return text.encode("utf-8"), f"{form}_{profile.tax_id}_{branch}_{year}_{month}_00_00.txt"


def sso_file(period: date, lines: list[Line]) -> tuple[bytes, str]:
    """The sheet the employers' e-Service takes: named by the branch, one insured person a row, the wage really paid."""
    book = Workbook()
    sheet = book.active
    sheet.title = HEAD_OFFICE
    write_row(sheet, 1, ["เลขประจำตัวประชาชน", "คำนำหน้าชื่อ", "ชื่อผู้ประกันตน", "นามสกุลผู้ประกันตน", "ค่าจ้าง", "จำนวนเงินสมทบ"])
    for number, line in enumerate(lines, start=2):
        person = line.employee
        write_row(sheet, number, [person.national_id, person.title, person.first_name, person.last_name, line.income, line.sso],
                  ["text", "text", "text", "text", "money", "money"])
    for column, width in zip("ABCDEF", (22, 14, 24, 24, 14, 16)):
        sheet.column_dimensions[column].width = width
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue(), f"SSO_1-10_{period.year + BUDDHIST_ERA}_{period.month:02d}.xlsx"


def file_service(db: Session, form: str, period: date) -> tuple[bytes, str, str]:
    lines, profile = _one(db, form, period), db.get(CompanyProfile, 1)
    _complete(form, lines, profile)
    if form == "SSO":
        return (*sso_file(period, lines), XLSX)
    return (*tax_file(form, period, lines, profile), "text/plain; charset=utf-8")


def certificate_service(db: Session, year: int, employee_id: int) -> tuple[bytes, str]:
    """An employee's certificate. While more may be paid in the year it is marked as a draft."""
    period = date(year, 1, 1)
    lines = _one(db, "CERT", period, employee_id)
    _complete("CERT", lines, db.get(CompanyProfile, 1))
    line = lines[0]
    person = line.employee
    number = f"{year + BUDDHIST_ERA}/{person.employee_code}"
    content = payroll_certificate_pdf.render_certificate(
        number=number, year=year, seller=quotation_service._seller_snapshot(db),
        person={"full_name": person.full_name, "national_id": person.national_id, "address": person.address},
        income=line.income, tax=line.tax, sso=line.sso,
        draft=not _over("CERT", period, lines, batch_eligibility.business_today()))
    return content, f"50tawi-{year + BUDDHIST_ERA}-{person.employee_code}.pdf"


# ================================================================ sent in


def _audit(db: Session, user: User, action: str, filing: PayrollFiling, detail: str) -> None:
    period = f"{filing.period:%Y}" if filing.form in YEARLY else f"{filing.period:%Y-%m}"
    whose = f" {db.get(Employee, filing.employee_id).employee_code}" if filing.employee_id else ""
    db.add(AuditLog(username=user.username, action=action, table_name="payroll_filings", record_id=filing.id,
                    description=f"{filing.form} {period}{whose}: {detail}"[:500]))


def submit_service(db: Session, data: FilingInput, user: User) -> dict:
    """Also for a form that changed: sent in again, with today's totals."""
    today = batch_eligibility.business_today()
    with UnitOfWork(db):
        pay_run_service.lock_payroll(db)
        lines = _one(db, data.form, data.period, data.employee_id)
        if not _over(data.form, data.period, lines, today):
            _error("The month or year isn't over yet; more may still be paid in it")
        if data.submitted_on > today:
            _error("The day it was sent in can't be in the future", status.HTTP_422_UNPROCESSABLE_CONTENT)
        if data.expected_total != _amount(data.form, lines):
            _error("The total has changed since this page was opened; check it again")
        filing = _sent(db, data.period).get((data.form, data.period, data.employee_id))
        if filing is None:
            filing = PayrollFiling(form=data.form, period=data.period, employee_id=data.employee_id)
            db.add(filing)
        filing.submitted_on, filing.reference = data.submitted_on, data.reference or None
        filing.headcount, filing.income_total = len(lines), _income(lines)
        filing.amount_total, filing.created_by_user_id = _amount(data.form, lines), user.id
        db.flush()
        _audit(db, user, "SUBMIT_PAYROLL_FORM", filing, f"sent in on {data.submitted_on}")
    return year_service(db, data.period.year)


def withdraw_service(db: Session, filing_id: int, user: User) -> dict:
    with UnitOfWork(db):
        pay_run_service.lock_payroll(db)
        filing = db.get(PayrollFiling, filing_id, populate_existing=True)
        if filing is None:
            _error("Not found", status.HTTP_404_NOT_FOUND)
        year = filing.period.year
        _audit(db, user, "UNDO_PAYROLL_FORM", filing, "no longer marked as sent in")
        db.delete(filing)
    return year_service(db, year)
