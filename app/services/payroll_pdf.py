"""The pay slip of one person (A4, Thai with English labels), made on the fly from the run's own copies."""
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Spacer, Table, TableStyle

from app.core.pdf_fonts import build_document
from app.models import PayRun, PayRunItem
from app.services.invoice_pdf import _LINE_STYLE, _styles
from app.services.payment_pdf import METHOD_LABELS
from app.services.quotation_pdf import BUDDHIST_ERA_OFFSET, _date, _money, _p, baht_text, document_marks, seller_lines

THAI_MONTHS = ("มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน",
               "ตุลาคม", "พฤศจิกายน", "ธันวาคม")
OWNER_NOTE = ("เงินของเจ้าของกิจการ ระบบบันทึกเป็นถอนใช้ส่วนตัว ไม่ใช่หลักฐานเงินได้จากการจ้างแรงงาน / "
              "Owner's drawings. This is not proof of income from employment.")


def month_label(month) -> str:
    return f"{THAI_MONTHS[month.month - 1]} {month.year + BUDDHIST_ERA_OFFSET}"


def _days(value) -> str:
    return f"{value.normalize():f}"


def pay_label(item: PayRunItem) -> str:
    if item.pay_basis == "DAILY":
        return f"ค่าจ้างรายวัน / Daily pay {_money(item.rate)} x {_days(item.days)} วัน / days"
    if item.days is not None:
        return f"เงินเดือน / Salary {_money(item.rate)} x {_days(item.days)}/30 วัน / days"
    return "เงินเดือน / Salary"


def render_pay_slip(run: PayRun, item: PayRunItem, person: dict, seller: dict, logo: bytes | None = None) -> bytes:
    s = _styles("slip")
    paid = run.status == "PAID"
    head = [f"เลขที่ / No. {run.run_number or '-'}", f"เดือน / Month {month_label(run.period_month)}",
            f"วันที่จ่าย / Paid {_date(run.pay_date)}"]
    if run.method:
        head.append(f"จ่ายโดย / Paid by {METHOD_LABELS[run.method]}")
    if run.status == "VOID":
        head.append("ยกเลิกแล้ว / VOID")
    header = Table([[seller_lines(seller, s["body"], s["small"], s["seller"], logo),
                     [_p("สลิปเงินเดือน / PAY SLIP", s["title"]), Spacer(1, 4), *(_p(text, s["right"]) for text in head)]]],
                   colWidths=[95 * mm, 85 * mm])
    header.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    who = [[_p("ชื่อ / Name", s["small"]), _p(f"{person['full_name']} ({person['employee_code']})", s["bold"])],
           [_p("ตำแหน่ง / Position", s["small"]), _p(person.get("position") or "-", s["body"])]]
    if person.get("bank_account_no"):
        who.append([_p("บัญชีรับเงิน / Account", s["small"]),
                    _p(" ".join(filter(None, (person.get("bank_name"), person["bank_account_no"]))), s["body"])])
    person_box = Table(who, colWidths=[40 * mm, 140 * mm])
    person_box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#BBBBBB")),
                                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    earnings = [[_p("รายได้ / Earnings", s["bold"]), _p("จำนวนเงิน / Amount", s["right"])],
                [_p(pay_label(item), s["body"]), _p(_money(item.gross), s["right"])]]
    lines = Table(earnings, colWidths=[140 * mm, 40 * mm])
    lines.setStyle(_LINE_STYLE)
    totals = Table([[_p("รวมรายได้ / Total earnings", s["right"]), _p(_money(item.gross), s["right"])],
                    [_p("รวมรายการหัก / Total deductions", s["right"]), _p(_money(item.gross - item.net), s["right"])],
                    [_p("รับจริง / Net pay (THB)", s["right_bold"]), _p(_money(item.net), s["right_bold"])]],
                   colWidths=[140 * mm, 40 * mm])
    totals.setStyle(TableStyle([("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black),
                                ("LINEBELOW", (0, -1), (-1, -1), 1.2, colors.black)]))
    story = [header, Spacer(1, 8), person_box, Spacer(1, 8), lines, Spacer(1, 4), totals, Spacer(1, 4),
             _p(f"({baht_text(item.net)})", s["right"]), Spacer(1, 10)]
    if item.kind == "OWNER":
        story.append(_p(OWNER_NOTE, s["small"]))
    buffer = BytesIO()
    template = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm,
                                 bottomMargin=15 * mm, title=f"Pay slip {run.run_number or 'draft'}",
                                 author=seller.get("legal_name_en") or "")
    build_document(template, story, *document_marks(not paid and run.status != "VOID"))
    return buffer.getvalue()
