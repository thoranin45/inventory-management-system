"""An employee's yearly certificate of tax withheld (section 50 bis), two copies, for the shop to sign.

The words are those of the form of the Revenue Department (Notification of the Director-General on Income Tax,
no. 100); every row of it is printed, and only the one about wages is filled in.
"""
from decimal import Decimal
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, SimpleDocTemplate, Spacer, Table, TableStyle

from app.core.pdf_fonts import build_document, thai_style
from app.services.quotation_pdf import BUDDHIST_ERA_OFFSET, _money, _p, baht_text, document_marks

COPIES = ("ฉบับที่ 1 (สำหรับผู้ถูกหักภาษี ณ ที่จ่าย ใช้แนบพร้อมกับแบบแสดงรายการภาษี)",
          "ฉบับที่ 2 (สำหรับผู้ถูกหักภาษี ณ ที่จ่าย เก็บไว้เป็นหลักฐาน)")
FORMS = ("ภ.ง.ด.1ก", "ภ.ง.ด.1ก พิเศษ", "ภ.ง.ด.2", "ภ.ง.ด.3", "ภ.ง.ด.2ก", "ภ.ง.ด.3ก", "ภ.ง.ด.53")
WAGES = "1. เงินเดือน ค่าจ้าง เบี้ยเลี้ยง โบนัส ฯลฯ ตามมาตรา 40 (1)"
OTHER_ROWS = (
    "2. ค่าธรรมเนียม ค่านายหน้า ฯลฯ ตามมาตรา 40 (2)",
    "3. ค่าแห่งลิขสิทธิ์ ฯลฯ ตามมาตรา 40 (3)",
    "4. (ก) ดอกเบี้ย ฯลฯ ตามมาตรา 40 (4) (ก)",
    "    (ข) เงินปันผล เงินส่วนแบ่งกำไร ฯลฯ ตามมาตรา 40 (4) (ข)",
    "5. การจ่ายเงินได้ที่ต้องหักภาษี ณ ที่จ่าย ตามคำสั่งกรมสรรพากรที่ออกตามมาตรา 3 เตรส เช่น รางวัล ส่วนลดหรือประโยชน์ใด ๆ "
    "เนื่องจากการส่งเสริมการขาย รางวัลในการประกวด การแข่งขัน การชิงโชค ค่าแสดงของนักแสดงสาธารณะ ค่าจ้างทำของ ค่าโฆษณา ค่าเช่า "
    "ค่าขนส่ง ค่าบริการ ค่าเบี้ยประกันวินาศภัย ฯลฯ",
    "6. อื่น ๆ (ระบุ) ..............................",
)
WARNING = ("คำเตือน ผู้มีหน้าที่ออกหนังสือรับรองการหักภาษี ณ ที่จ่าย ฝ่าฝืนไม่ปฏิบัติตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร "
           "ต้องรับโทษทางอาญาตามมาตรา 35 แห่งประมวลรัษฎากร")
_LINE = colors.HexColor("#777777")


def _box(rows: list, widths: list, *extra) -> Table:
    table = Table(rows, colWidths=widths)
    table.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, _LINE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                               ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2), *extra]))
    return table


def _id(value: str | None) -> str:
    return f"{value[0]}-{value[1:5]}-{value[5:10]}-{value[10:12]}-{value[12]}" if value else "-"


def _party(label: str, name: str, tax_id: str | None, address: str | None, s: dict) -> Table:
    return _box([[_p(label, s["bold"]), _p(f"เลขประจำตัวผู้เสียภาษีอากร (13 หลัก) {_id(tax_id)}", s["right"])],
                 [_p(f"ชื่อ {name}", s["body"]), ""], [_p(f"ที่อยู่ {address or '-'}", s["body"]), ""]],
                [75 * mm, 105 * mm], ("SPAN", (0, 1), (1, 1)), ("SPAN", (0, 2), (1, 2)))


def render_certificate(*, number: str, year: int, seller: dict, person: dict, income: Decimal, tax: Decimal,
                       sso: Decimal, draft: bool) -> bytes:
    s = {"body": thai_style("cert-body", fontSize=9, leading=13), "bold": thai_style("cert-bold", bold=True, fontSize=9, leading=13),
         "small": thai_style("cert-small", fontSize=8, leading=11), "right": thai_style("cert-right", fontSize=9, leading=13, alignment=2),
         "head": thai_style("cert-head", bold=True, fontSize=9, leading=13, alignment=1),
         "center": thai_style("cert-center", fontSize=9, leading=13, alignment=1),
         "title": thai_style("cert-title", bold=True, fontSize=13, leading=19, alignment=1)}
    thai_year = year + BUDDHIST_ERA_OFFSET
    story = []
    for copy in COPIES:
        ticks = [f"[{'X' if i == 1 else ' '}] ({i}) {form}" for i, form in enumerate(FORMS, start=1)]
        ticks = [_p(text, s["body"]) for text in ("ลำดับที่ .......... ในแบบ", *ticks)]
        rows = [[_p("ประเภทเงินได้พึงประเมินที่จ่าย", s["head"]), _p("วัน เดือน หรือปีภาษีที่จ่าย", s["head"]),
                 _p("จำนวนเงินที่จ่าย", s["head"]), _p("ภาษีที่หักและนำส่งไว้", s["head"])],
                [_p(WAGES, s["body"]), _p(thai_year, s["center"]), _p(_money(income), s["right"]), _p(_money(tax), s["right"])],
                *([_p(words, s["body"]), "", "", ""] for words in OTHER_ROWS),
                [_p("รวมเงินที่จ่ายและภาษีที่หักนำส่ง", s["right"]), "", _p(_money(income), s["right"]), _p(_money(tax), s["right"])]]
        signature = _box(
            [[_p("ขอรับรองว่าข้อความและตัวเลขดังกล่าวข้างต้นถูกต้องตรงกับความจริงทุกประการ", s["center"])], [Spacer(1, 22)],
             [_p("ลงชื่อ ........................................................... ผู้จ่ายเงิน", s["center"])],
             [_p("........ / ........................ / ............  (วัน เดือน ปี ที่ออกหนังสือรับรองฯ)", s["center"])]], [180 * mm])
        story += [
            _p(copy, s["small"]), Spacer(1, 3), _p("หนังสือรับรองการหักภาษี ณ ที่จ่าย", s["title"]),
            _p("ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร", s["center"]), _p(f"เลขที่ {number}", s["right"]), Spacer(1, 3),
            _party("ผู้มีหน้าที่หักภาษี ณ ที่จ่าย", seller.get("legal_name_th") or seller.get("legal_name_en") or "-",
                   seller.get("tax_id"), seller.get("address_th"), s), Spacer(1, 4),
            _party("ผู้ถูกหักภาษี ณ ที่จ่าย", person["full_name"], person["national_id"], person["address"], s), Spacer(1, 4),
            _box([ticks[:4], ticks[4:]], [45 * mm] * 4), Spacer(1, 4),
            _box(rows, [78 * mm, 34 * mm, 30 * mm, 38 * mm], ("INNERGRID", (0, 0), (-1, -1), 0.4, _LINE),
                 ("VALIGN", (0, 1), (-1, -1), "TOP")),
            _box([[_p(f"รวมเงินภาษีที่หักนำส่ง (ตัวอักษร)  {baht_text(tax)}", s["bold"])]], [180 * mm]), Spacer(1, 4),
            _box([[_p("เงินที่จ่ายเข้า  กบข./กสจ./กองทุนสงเคราะห์ครูโรงเรียนเอกชน - บาท    "
                      f"กองทุนประกันสังคม {_money(sso)} บาท    กองทุนสำรองเลี้ยงชีพ - บาท", s["body"])]], [180 * mm]), Spacer(1, 4),
            _box([[_p(text, s["body"]) for text in (
                "ผู้จ่ายเงิน", "[X] (1) หัก ณ ที่จ่าย", "[ ] (2) ออกให้ตลอดไป", "[ ] (3) ออกให้ครั้งเดียว",
                "[ ] (4) อื่น ๆ (ระบุ) ..........")]], [22 * mm, 35 * mm, 37 * mm, 38 * mm, 48 * mm]), Spacer(1, 4),
            signature, Spacer(1, 4), _p(WARNING, s["small"])]
        if copy is not COPIES[-1]:
            story.append(PageBreak())
    buffer = BytesIO()
    template = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=10 * mm,
                                 bottomMargin=10 * mm, title=f"Withholding certificate {number}",
                                 author=seller.get("legal_name_en") or "")
    build_document(template, story, *document_marks(draft))
    return buffer.getvalue()
