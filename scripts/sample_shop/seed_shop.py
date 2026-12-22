"""UAT ONLY - fill an EMPTY test database with a made-up shop from 1 October 2026 until today.

Every record goes through the public API of the app (inside this process, see
sim_clock.py), as the first active ADMIN and the first active WAREHOUSE user of
the database. No password is read, made or changed. Names, tax IDs, phone
numbers and bank rows are invented.

Refuses to run unless SAMPLE_CONFIRM=1, SAMPLE_DB names a database with
"sample" in its name, PDF_TEST_WATERMARK is on, OUTBOUND_MODE is not live, and
the database holds no business rows.

  python seed_shop.py /out        (files to try out by hand are written to /out)
  python seed_shop.py --units     (after an upgrade from rc.17 to rc.18: adds the units and brands,
                                   which rc.17 could not store, to the products made before)
"""
import io
import json
import os
import random
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from uuid import uuid4

sys.path[:0] = [str(Path(__file__).parent), os.environ.get("APP_ROOT", "/app")]
UNITS_ONLY = sys.argv[1:] == ["--units"]
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/out")
DB_NAME = os.environ.get("SAMPLE_DB", "")


def refuse(why):
    print("REFUSED:", why, file=sys.stderr)
    raise SystemExit(2)


if os.environ.get("SAMPLE_CONFIRM") != "1" or not re.fullmatch(r"[a-z0-9_]+", DB_NAME) or (
        "sample" not in DB_NAME and not UNITS_ONLY):
    refuse("set SAMPLE_CONFIRM=1 and SAMPLE_DB to a database whose name contains 'sample'")
base, _, query = os.environ["DATABASE_URL"].partition("?")
os.environ["DATABASE_URL"] = base.rsplit("/", 1)[0] + "/" + DB_NAME + ("?" + query if query else "")
os.environ["RATE_LIMIT_MAX_REQUESTS"] = "10000000"

from sqlalchemy import text  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.database import SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Base, User  # noqa: E402

import sim_clock  # noqa: E402
from sim_clock import clock  # noqa: E402

if not settings.pdf_test_watermark or settings.outbound_mode == "live":
    refuse("this is not a test system (PDF_TEST_WATERMARK must be on, OUTBOUND_MODE must not be live)")

with SessionLocal() as db:
    if db.execute(text("select current_database()")).scalar() != DB_NAME:
        refuse("connected to another database")
    for table in ("products", "customers", "suppliers", "sales_orders", "purchase_orders", "invoices",
                  "supplier_bills", "journal_entries", "gl_accounts", "bank_accounts", "inventory_movements"):
        if not UNITS_ONLY and db.execute(text(f"select exists(select 1 from {table})")).scalar():
            refuse(f"{table} is not empty")
    tokens = {}
    for role in ("ADMIN", "WAREHOUSE"):
        user = db.query(User).filter(User.role == role, User.is_active.is_(True)).order_by(User.id).first()
        if user is None or user.must_change_password:
            refuse(f"no active {role} user")
        tokens[role] = create_access_token({"sub": str(user.id), "tv": int(user.token_version or 0)},
                                           timedelta(hours=6))

REAL_START = datetime.now(timezone.utc)
sim_clock.install(engine, Base)
client = TestClient(app, base_url="http://localhost", raise_server_exceptions=False)
random.seed(20261001)
R = random
D = Decimal
ADMIN, WH = "ADMIN", "WAREHOUSE"
calls = 0


def money(x):
    return D(x).quantize(D("0.01"), ROUND_HALF_UP)


def call(method, path, who=ADMIN, ok=(200, 201), raw=False, **kw):
    global calls
    calls += 1
    headers = {"Authorization": f"Bearer {tokens[who]}", "Idempotency-Key": uuid4().hex}
    r = client.request(method, "/api/v1" + path, headers=headers, **kw)
    if r.status_code not in ok:
        print(f"FAILED at {clock.today()}: {method} {path} -> {r.status_code} {r.text[:600]}", file=sys.stderr)
        print("request:", json.dumps(kw.get("json"), ensure_ascii=False, default=str)[:900], file=sys.stderr)
        raise SystemExit(1)
    clock.tick(R.uniform(0.3, 1.2))
    if raw:
        return r
    body = r.json() if r.content else {}
    return body.get("data", body) if isinstance(body, dict) else body


BILL_HAS_ACCOUNT = "expense_account_id" in json.dumps(app.openapi()["components"]["schemas"]["BillLineInput"])


# ------------------------------------------------------------------ who and what
def tax_id(first12):
    total = sum(int(c) * (13 - i) for i, c in enumerate(first12))
    return first12 + str((11 - total % 11) % 10)


def ean(n):
    body = f"200{n:09d}"                      # 200... is the range for codes a shop makes itself
    total = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(body))
    return body + str((10 - total % 10) % 10)


# sku, name, category, unit, brand, price, cost, sold per month, tracking (- none, L lot, E lot and expiry), supplier, shape
PRODUCTS = [
    ("CUP-08", "แก้วกระดาษ 8 ออนซ์ (50 ใบ)", "แก้วและฝา", "แพ็ก", "กรีนแพ็ก", 55, 38, 500, "-", "PACK", "cup"),
    ("CUP-12", "แก้วกระดาษ 12 ออนซ์ (50 ใบ)", "แก้วและฝา", "แพ็ก", "กรีนแพ็ก", 65, 45, 600, "-", "PACK", "cup"),
    ("CUP-16", "แก้วพลาสติก PET 16 ออนซ์ (50 ใบ)", "แก้วและฝา", "แพ็ก", "กรีนแพ็ก", 72, 50, 350, "-", "PACK", "cup"),
    ("LID-90", "ฝาแก้ว 90 มม. (100 ชิ้น)", "แก้วและฝา", "แพ็ก", "กรีนแพ็ก", 60, 40, 450, "-", "PACK", "lid"),
    ("STR-06", "หลอดกระดาษ 6 มม. (200 เส้น)", "แก้วและฝา", "กล่อง", "กรีนแพ็ก", 85, 58, 120, "-", "PACK", "box"),
    ("BOX-750", "กล่องอาหารกระดาษ 750 มล. (50 ใบ)", "บรรจุภัณฑ์", "แพ็ก", "กรีนแพ็ก", 145, 98, 160, "-", "PACK", "box"),
    ("BAG-KR", "ถุงกระดาษคราฟท์ (100 ใบ)", "บรรจุภัณฑ์", "แพ็ก", "กรีนแพ็ก", 120, 82, 90, "-", "PACK", "bag"),
    ("NAP-24", "กระดาษเช็ดปาก (ลัง 24 ห่อ)", "ของใช้ในร้าน", "ลัง", "นุ่มนิ่ม", 260, 185, 30, "-", "PACK", "box"),
    ("GLV-M", "ถุงมือยาง ไซซ์ M (100 ชิ้น)", "ของใช้ในร้าน", "กล่อง", "นุ่มนิ่ม", 110, 74, 40, "-", "PACK", "box"),
    ("COF-ARB", "เมล็ดกาแฟอาราบิก้า คั่วกลาง 1 กก.", "กาแฟและชา", "ถุง", "ดอยหมอก", 520, 360, 45, "E", "COFFEE", "bag"),
    ("COF-ROB", "เมล็ดกาแฟโรบัสต้า คั่วเข้ม 1 กก.", "กาแฟและชา", "ถุง", "ดอยหมอก", 380, 255, 50, "E", "COFFEE", "bag"),
    ("TEA-TH", "ชาไทย 400 กรัม", "กาแฟและชา", "ถุง", "ดอยหมอก", 150, 102, 60, "E", "COFFEE", "bag"),
    ("MAT-100", "ผงมัทฉะ 100 กรัม", "กาแฟและชา", "กระป๋อง", "ดอยหมอก", 240, 165, 30, "E", "COFFEE", "can"),
    ("WAT-600", "น้ำดื่ม 600 มล. (ลัง 12 ขวด)", "เครื่องดื่ม", "ลัง", "น้ำใส", 55, 38, 250, "E", "WATER", "bottle"),
    ("SOD-325", "โซดา 325 มล. (ลัง 24 ขวด)", "เครื่องดื่ม", "ลัง", "น้ำใส", 210, 152, 45, "E", "WATER", "bottle"),
    ("MIL-1L", "นมสด UHT 1 ลิตร (ลัง 12 กล่อง)", "วัตถุดิบ", "ลัง", "บ้านนม", 560, 450, 45, "E", "BAKERY", "milk"),
    ("MIL-CON", "นมข้นหวาน 2 กก.", "วัตถุดิบ", "ถุง", "บ้านนม", 165, 125, 40, "E", "BAKERY", "bag"),
    ("COC-500", "ผงโกโก้ 500 กรัม", "วัตถุดิบ", "ถุง", "บ้านนม", 195, 132, 40, "E", "BAKERY", "bag"),
    ("SYR-VAN", "ไซรัปวานิลลา 750 มล.", "วัตถุดิบ", "ขวด", "หวานดี", 230, 155, 30, "E", "BAKERY", "bottle"),
    ("SYR-CAR", "ไซรัปคาราเมล 750 มล.", "วัตถุดิบ", "ขวด", "หวานดี", 230, 155, 30, "E", "BAKERY", "bottle"),
    ("CKE-24", "คุกกี้ช็อกโกแลตชิป (24 ชิ้น)", "ขนม", "กล่อง", "หวานดี", 290, 198, 22, "E", "BAKERY", "box"),
    ("CRO-20", "ครัวซองต์แช่แข็ง (20 ชิ้น)", "ขนม", "กล่อง", "หวานดี", 420, 300, 20, "E", "BAKERY", "box"),
    ("CLN-DSH", "น้ำยาล้างจาน 3.6 ลิตร", "ของใช้ในร้าน", "แกลลอน", "สะอาดใส", 120, 82, 25, "L", "BAKERY", "gallon"),
    ("CLN-FLR", "น้ำยาถูพื้น 3.6 ลิตร", "ของใช้ในร้าน", "แกลลอน", "สะอาดใส", 135, 90, 15, "L", "BAKERY", "gallon"),
    ("LID-DOM", "ฝาโดม 98 มม. (100 ชิ้น) สินค้าใหม่", "แก้วและฝา", "แพ็ก", "กรีนแพ็ก", 78, 52, 0, "-", "PACK", "lid"),
]
KEYS = "sku name category unit brand price cost monthly track supplier shape".split()
PRODUCTS = {row[0]: dict(zip(KEYS, row), n=i) for i, row in enumerate(PRODUCTS, 1)}
SHELF_DAYS = {"COF-ARB": 270, "COF-ROB": 270, "TEA-TH": 540, "MAT-100": 365, "WAT-600": 540, "SOD-325": 365,
              "MIL-1L": 120, "MIL-CON": 365, "COC-500": 540, "SYR-VAN": 540, "SYR-CAR": 540, "CKE-24": 120,
              "CRO-20": 100}


def addr(no, road, sub, dist, prov, post):
    return {"house_no": no, "road": road, "subdistrict": sub, "district": dist, "province": prov, "postal_code": post}


SUPPLIERS = {
    "PACK": ("บริษัท โรงงานบรรจุภัณฑ์ตัวอย่าง จำกัด", "คุณนภา", 30, "099900000011", addr("88/1", "ถนนพระราม 2", "แสมดำ", "บางขุนเทียน", "กรุงเทพมหานคร", "10150"), "PK"),
    "COFFEE": ("บริษัท ไร่ดอยหมอก (ตัวอย่าง) จำกัด", "คุณคำปัน", 30, "099900000012", addr("12", "ถนนเชียงใหม่-ฝาง", "แม่ริม", "แม่ริม", "เชียงใหม่", "50180"), "DM"),
    "WATER": ("ห้างหุ้นส่วนจำกัด น้ำใสตัวอย่าง", "คุณสายชล", 15, "099900000013", addr("5/9", "ถนนรังสิต-นครนายก", "ประชาธิปัตย์", "ธัญบุรี", "ปทุมธานี", "12130"), "NS"),
    "BAKERY": ("บริษัท วัตถุดิบเบเกอรี่ตัวอย่าง จำกัด", "คุณอรทัย", 30, "099900000014", addr("199", "ถนนบางนา-ตราด", "บางแก้ว", "บางพลี", "สมุทรปราการ", "10540"), "BK"),
    "TRUCK": ("บริษัท ขนส่งทันใจตัวอย่าง จำกัด", "คุณอนันต์", 15, "099900000015", addr("41", "ถนนเพชรเกษม", "หลักสอง", "บางแค", "กรุงเทพมหานคร", "10160"), "TR"),
    "RENT": ("นายวิชัย ให้เช่าตัวอย่าง", "คุณวิชัย", 5, "999990000016", addr("7", "ถนนสุขุมวิท", "พระโขนงเหนือ", "วัฒนา", "กรุงเทพมหานคร", "10110"), "RT"),
    "ADS": ("บริษัท สื่อออนไลน์ตัวอย่าง จำกัด", "คุณพลอย", 15, "099900000017", addr("250", "ถนนรัชดาภิเษก", "ห้วยขวาง", "ห้วยขวาง", "กรุงเทพมหานคร", "10310"), "AD"),
}
# key: name, type, credit, channel, weight, size, pays (days after due), WHT, address, line
CUSTOMERS = {
    "MORNING": ("บริษัท กาแฟยามเช้า จำกัด", "JURISTIC", 30, "DIRECT", 8, 1.0, 2, addr("21", "ถนนพหลโยธิน", "สามเสนใน", "พญาไท", "กรุงเทพมหานคร", "10400")),
    "HOTEL": ("บริษัท โรงแรมริมน้ำตัวอย่าง จำกัด", "JURISTIC", 30, "PHONE", 6, 1.5, 0, addr("300", "ถนนเจริญกรุง", "บางรัก", "บางรัก", "กรุงเทพมหานคร", "10500")),
    "BAKE": ("ห้างหุ้นส่วนจำกัด ขนมอบบ้านสวน", "JURISTIC", 15, "LINE", 6, 0.9, 1, addr("55/2", "ถนนติวานนท์", "บางกระสอ", "เมืองนนทบุรี", "นนทบุรี", "11000")),
    "NOODLE": ("บริษัท ครัวริมคลอง จำกัด", "JURISTIC", 30, "PHONE", 5, 0.9, 25, addr("9", "ถนนอ่อนนุช", "สวนหลวง", "สวนหลวง", "กรุงเทพมหานคร", "10250")),
    "OFFICE": ("บริษัท สำนักงานสุขใจ จำกัด", "JURISTIC", 30, "DIRECT", 4, 0.8, 3, addr("1168", "ถนนพระราม 4", "ทุ่งมหาเมฆ", "สาทร", "กรุงเทพมหานคร", "10120")),
    "SCHOOL": ("โรงเรียนตัวอย่างวิทยา", "JURISTIC", 30, "DIRECT", 3, 1.1, 5, addr("77", "ถนนลาดพร้าว", "จันทรเกษม", "จตุจักร", "กรุงเทพมหานคร", "10900")),
    "SLOW": ("บริษัท ร้านอาหารเดือนเต็ม จำกัด", "JURISTIC", 15, "PHONE", 4, 0.9, 999, addr("18", "ถนนนวมินทร์", "คลองกุ่ม", "บึงกุ่ม", "กรุงเทพมหานคร", "10240")),
    "LEAF": ("ร้านกรีนลีฟคาเฟ่ (คุณมินตรา)", "INDIVIDUAL", 0, "LINE", 5, 0.35, 0, addr("4/12", "ถนนนิมมานเหมินท์", "สุเทพ", "เมืองเชียงใหม่", "เชียงใหม่", "50200")),
    "SOMYING": ("คุณสมหญิง ใจดี", "INDIVIDUAL", 0, "LINE", 4, 0.15, 0, addr("102/7", "ถนนรามคำแหง", "หัวหมาก", "บางกะปิ", "กรุงเทพมหานคร", "10240")),
    "PRASERT": ("คุณประเสริฐ ค้าขาย", "INDIVIDUAL", 0, "FACEBOOK", 4, 0.2, 0, addr("33", "ถนนมิตรภาพ", "ในเมือง", "เมืองขอนแก่น", "ขอนแก่น", "40000")),
    "WALKIN": ("ลูกค้าหน้าร้าน", "INDIVIDUAL", 0, "STORE", 7, 0.12, 0, None),
}


# ------------------------------------------------------------------ the calendar
START, TODAY = date(2026, 10, 1), clock.today()
HOLIDAYS = {date(2026, 10, 13), date(2026, 10, 23), date(2026, 12, 7), date(2026, 12, 10)}


def workday(d):
    return d.weekday() < 6 and d not in HOLIDAYS


def next_workday(d):
    while not workday(d):
        d += timedelta(days=1)
    return d


tasks = {}


def at(d, hour, fn):
    """Do ``fn`` on this day (or the next working day); days after today never come."""
    tasks.setdefault(next_workday(d), []).append((hour, len(tasks.get(next_workday(d), ())), fn))


def thai(d):
    return f"{d.day:02d}/{d.month:02d}/{d.year + 543}"


# ------------------------------------------------------------------ the bank account
bank_rows, bank_entries = [], []


def bank(d, hour, kind, amount, channel, detail):
    """One row of the made-up statement; a minus amount is money out."""
    bank_rows.append((d, hour * 60 + R.randint(0, 50), kind, money(amount), channel, detail))


OPENING_BANK = D("450000.00")


def statement(first, last):
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    for row in (["รายการเดินบัญชีเงินฝาก (ข้อมูลสมมติสำหรับทดสอบ)"], ["เลขที่บัญชี", "xxx-x-x1234-x"], []):
        ws.append(row)
    ws.append(["วันที่", "เวลา", "รายการ", "ถอนเงิน", "ฝากเงิน", "ยอดคงเหลือ", "ช่องทาง", "รายละเอียด"])
    rows = sorted(bank_rows, key=lambda r: r[:2])
    balance = OPENING_BANK + sum((r[3] for r in rows if r[0] < first), D(0))
    ws.append([thai(first), None, "ยอดยกมา", None, None, float(balance), None, None])
    count = 0
    for d, minute, kind, amount, channel, detail in rows:
        if not first <= d <= last:
            continue
        balance += amount
        count += 1
        ws.append([thai(d), f"{minute // 60:02d}:{minute % 60:02d}", kind, float(-amount) if amount < 0 else None,
                   float(amount) if amount > 0 else None, float(balance), channel, detail])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue(), count


# ------------------------------------------------------------------ pictures
def icon(shape, tone):
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (600, 600), (246, 245, 241))
    d = ImageDraw.Draw(im)
    dark = tuple(int(c * 0.72) for c in tone)
    if shape == "cup":
        d.polygon([(190, 170), (410, 170), (370, 480), (230, 480)], fill=tone)
        d.rounded_rectangle((170, 135, 430, 180), 14, fill=dark)
        d.polygon([(203, 270), (397, 270), (384, 370), (216, 370)], fill=(255, 255, 255))
    elif shape == "lid":
        d.ellipse((140, 230, 460, 400), fill=dark)
        d.ellipse((140, 205, 460, 370), fill=tone)
        d.ellipse((285, 265, 335, 295), fill=dark)
    elif shape == "bottle":
        d.rounded_rectangle((265, 110, 335, 165), 10, fill=dark)
        d.rounded_rectangle((215, 180, 385, 490), 46, fill=tone)
        d.rectangle((215, 290, 385, 390), fill=(255, 255, 255))
    elif shape == "can":
        d.rounded_rectangle((200, 180, 400, 460), 24, fill=tone)
        d.rounded_rectangle((190, 150, 410, 195), 16, fill=dark)
        d.rectangle((200, 270, 400, 370), fill=(255, 255, 255))
    elif shape == "milk":
        d.polygon([(220, 220), (300, 130), (380, 220)], fill=dark)
        d.rectangle((220, 220, 380, 480), fill=tone)
        d.rectangle((220, 300, 380, 390), fill=(255, 255, 255))
    elif shape == "gallon":
        d.rounded_rectangle((270, 110, 330, 160), 10, fill=dark)
        d.rounded_rectangle((180, 170, 420, 490), 40, fill=tone)
        d.rounded_rectangle((335, 210, 385, 300), 18, fill=(246, 245, 241))
        d.rectangle((210, 330, 390, 430), fill=(255, 255, 255))
    elif shape == "bag":
        d.rounded_rectangle((185, 160, 415, 490), 20, fill=tone)
        d.rectangle((185, 160, 415, 205), fill=dark)
        d.rounded_rectangle((230, 270, 370, 400), 12, fill=(255, 255, 255))
    else:
        d.polygon([(150, 230), (300, 170), (450, 230), (300, 290)], fill=dark)
        d.polygon([(150, 230), (300, 290), (300, 480), (150, 415)], fill=tone)
        d.polygon([(450, 230), (300, 290), (300, 480), (450, 415)], fill=tuple(int(c * 0.86) for c in tone))
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


TONES = {"แก้วและฝา": (64, 145, 120), "บรรจุภัณฑ์": (178, 132, 84), "ของใช้ในร้าน": (94, 124, 168),
         "กาแฟและชา": (133, 92, 66), "เครื่องดื่ม": (74, 150, 186), "วัตถุดิบ": (204, 146, 66), "ขนม": (190, 104, 96)}


def paper(title, rows):
    """A made-up supplier document, as a PDF, to attach."""
    import app as app_package
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    if "SampleSarabun" not in pdfmetrics.getRegisteredFontNames():
        font = next(p for p in sorted(Path(app_package.__path__[0]).rglob("*.ttf")) if p.name == "Sarabun-Regular.ttf")
        pdfmetrics.registerFont(TTFont("SampleSarabun", str(font)))
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=(595, 842))
    c.setFont("SampleSarabun", 20)
    c.drawString(60, 770, title)
    c.setFont("SampleSarabun", 13)
    c.setFillGray(0.45)
    c.drawString(60, 745, "เอกสารสมมติสำหรับทดสอบระบบ ไม่ใช่เอกสารจริง")
    c.setFillGray(0.1)
    for i, (left, right) in enumerate(rows):
        c.drawString(60, 700 - i * 24, left)
        c.drawRightString(535, 700 - i * 24, right)
    c.save()
    return out.getvalue()


# ================================================================== set-up, 1 October
stock, on_order, ids, accounts = {}, {}, {}, {}
suppliers, customers = {}, {}


def import_sheet(kind, columns, rows):
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(call("GET", f"/imports/{kind}/template?lang=th", raw=True).content))
    ws = wb.worksheets[0]
    head = {str(c.value).replace("*", "").strip(): c.column for c in ws[1] if c.value}
    for i, row in enumerate(rows, 2):
        for name, value in zip(columns, row):
            if value is not None and name in head:                               # rc.17 has no unit and brand columns
                ws.cell(i, head[name], value)
    out = io.BytesIO()
    wb.save(out)
    files = {"file": (f"{kind}.xlsx", out.getvalue(),
                      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    call("POST", f"/imports/{kind}/commit", files=files)
    return out.getvalue()


def set_up():
    clock.set(START, 7, 30)
    # The company page keeps what its owner typed; only empty fields are filled, and VAT is turned on.
    mine = call("GET", "/company-profile") or {}
    keep = {k: mine.get(k) for k in ("legal_name_th", "legal_name_en", "tax_id", "branch_code", "address_th",
                                     "address_en", "phone", "email", "prices_include_vat", "promptpay_id",
                                     "vat_rate", "default_credit_days", "address_th_parts", "address_en_parts") if mine.get(k)}
    fake_id = tax_id("099999999999")
    body = {"legal_name_th": "บริษัท ตัวอย่างการค้า จำกัด", "tax_id": fake_id, "branch_code": "00000",
            "phone": "02-000-0001", "promptpay_id": fake_id, "vat_rate": "7.00", "default_credit_days": 30, **keep,
            "vat_registered": True}
    if not body.get("address_th") and not body.get("address_th_parts"):
        body["address_th_parts"] = addr("99", "ถนนพระราม 9", "ห้วยขวาง", "ห้วยขวาง", "กรุงเทพมหานคร", "10310")
    for lang in ("th", "en"):                       # the API takes one form of an address, not both
        if body.get(f"address_{lang}") and body.get(f"address_{lang}_parts"):
            body.pop(f"address_{lang}")
    call("PUT", "/company-profile", json=body)

    call("POST", "/gl/accounts/template", json={"template": "thai_sme"})
    accounts.update({a["code"]: a["id"] for a in call("GET", "/gl/accounts")})
    call("POST", "/gl/fiscal-years", json={"start_date": "2026-01-01", "months": 12, "name": "ปี 2569"})
    call("POST", "/gl/posting-setup/default-rules")
    call("PUT", "/gl/posting-setup/settings", json={"enabled": True, "start_date": str(START)})
    call("PUT", "/gl/opening-balances", json={"replaces_entry_id": None, "lines": [
        {"account_id": accounts["1101"], "debit": "15000.00"},
        {"account_id": accounts["1103"], "debit": str(OPENING_BANK)},
        {"account_id": accounts["1203"], "debit": "72000.00"},
        {"account_id": accounts["1210"], "debit": "30000.00"},
        {"account_id": accounts["3001"], "credit": "567000.00"}]})
    call("POST", "/gl/quick-entries/suggested")
    ids["bank"] = call("POST", "/bank/accounts", json={
        "name": "บัญชีร้าน (ตัวอย่าง)", "number_tail": "1234", "gl_account_id": accounts["1103"], "is_active": True})["id"]

    yes = {"-": ("ไม่ใช่", "ไม่ใช่"), "L": ("ใช่", "ไม่ใช่"), "E": ("ใช่", "ใช่")}
    import_sheet("products", ("SKU", "ชื่อสินค้า", "ราคาขาย", "บาร์โค้ด", "หมวดหมู่", "หน่วยนับ", "ยี่ห้อ",
                              "ติดตามล็อต", "ติดตามวันหมดอายุ"),
                 [(p["sku"], p["name"], p["price"], ean(p["n"]), p["category"], p["unit"], p["brand"], *yes[p["track"]])
                  for p in PRODUCTS.values()])
    listed = call("GET", "/products?page=1&page_size=100")
    listed = listed["items"] if isinstance(listed, dict) else listed
    for row in listed:
        PRODUCTS[row["sku"]].update(id=row["id"], barcode=row["barcode"])
        stock[row["sku"]], on_order[row["sku"]] = D(0), D(0)
    for p in PRODUCTS.values():
        call("POST", f"/products/{p['id']}/upload-image", ok=(200, 201),
             files={"file": (f"{p['sku']}.png", icon(p["shape"], TONES[p["category"]]), "image/png")})
    for i, (key, (name, contact, credit, tax, address, _)) in enumerate(SUPPLIERS.items(), 1):
        suppliers[key] = call("POST", "/suppliers", json={
            "supplier_name": name, "contact_name": contact, "phone": f"02-000-01{i:02d}",
            "email": f"supplier{i}@example.com", "tax_id": tax_id(tax), "credit_term_days": credit,
            "branch_code": None if key == "RENT" else "00000", "address_parts": address})["id"]
    for i, (key, (name, kind, credit, _, _, _, _, address)) in enumerate(CUSTOMERS.items(), 1):
        customers[key] = call("POST", "/customers", json={
            "customer_name": name, "customer_type": kind, "phone": f"08-0000-00{i:02d}",
            "email": None if key == "WALKIN" else f"customer{i}@example.com", "credit_term_days": credit,
            "tax_id": tax_id(f"0999000001{i:02d}") if kind == "JURISTIC" else None,
            "branch_code": "00000" if kind == "JURISTIC" else None,
            **({"address_parts": address} if address else {})})["id"]


# ================================================================== buying
bill_no = {}
NO_REORDER_AFTER = {"SYR-CAR": TODAY - timedelta(days=24), "GLV-M": TODAY - timedelta(days=22),
                    "STR-06": TODAY - timedelta(days=16), "CUP-16": TODAY - timedelta(days=12)}
STOP_SELLING = {"CKE-24": date(2026, 11, 12)}       # what is left of it runs out of date in December


def buy(key, wanted, day, lead, partial=False, receive=True):
    """Order today, receive ``lead`` days later, enter the bill the day after, pay when due."""
    lines = [{"product_id": PRODUCTS[s]["id"], "quantity": str(q), "unit_price": str(PRODUCTS[s]["cost"])}
             for s, q in wanted.items()]
    po = call("POST", "/purchase-orders", json={"supplier_id": suppliers[key], "items": lines})
    call("POST", f"/purchase-orders/{po['id']}/confirm")
    for s, q in wanted.items():
        on_order[s] += q
    if receive:
        arrives = next_workday(day + timedelta(days=lead))
        first = {s: (q // 2 if partial else q) for s, q in wanted.items()}
        at(arrives, 10, lambda: take_in(key, po["id"], first))
        at(arrives + timedelta(days=1), 14, lambda: supplier_bill(key, po["id"], first))
        if partial:
            rest = {s: q - first[s] for s, q in wanted.items()}
            later = next_workday(arrives + timedelta(days=5))
            at(later, 10, lambda: take_in(key, po["id"], rest))
            at(later + timedelta(days=1), 14, lambda: supplier_bill(key, po["id"], rest))
    return po["id"]


def take_in(key, po, lines):
    day, items = clock.today(), []
    for s, q in lines.items():
        p, item = PRODUCTS[s], {"product_id": PRODUCTS[s]["id"], "quantity": str(q)}
        if p["track"] != "-":
            item["lot_no"] = f"{SUPPLIERS[key][5]}{day:%y%m%d}-{p['n']:02d}"
            item["mfg_date"] = str(day - timedelta(days=9))
        if p["track"] == "E":
            life = 66 if s == "CKE-24" else SHELF_DAYS[s]
            item["expiry_date"] = str(day - timedelta(days=9) + timedelta(days=life))
        items.append(item)
    call("POST", f"/purchase-orders/{po}/receive", WH, json={"items": items})
    for s, q in lines.items():
        stock[s] += q
        on_order[s] -= q


def supplier_bill(key, po, lines, issue=True):
    day = clock.today()
    bill_no[key] = bill_no.get(key, 0) + 1
    ready = {x["product_id"]: x for x in call("GET", f"/supplier-bills/po-lines?purchase_order_id={po}")["lines"]}
    items, net = [], D(0)
    for s, q in lines.items():
        items.append({"purchase_order_item_id": ready[PRODUCTS[s]["id"]]["purchase_order_item_id"],
                      "quantity": str(q), "unit_price": str(PRODUCTS[s]["cost"])})
        net += money(q * PRODUCTS[s]["cost"])
    vat = money(net * D("0.07"))
    number = f"{SUPPLIERS[key][5]}6{day:%m}-{bill_no[key]:03d}"
    bill = call("POST", "/supplier-bills", json={
        "supplier_id": suppliers[key], "purchase_order_id": po, "supplier_invoice_no": number,
        "supplier_invoice_date": str(day), "vat_amount": str(vat), "items": items})
    if issue:
        finish_bill(key, bill, number, net + vat, D(0), day)
    return bill["id"]


attached = 0


def finish_bill(key, bill, number, total, wht, day):
    global attached
    if attached < 6 or key in ("RENT", "TRUCK"):
        attached += 1
        rows = [("ผู้ขาย", SUPPLIERS[key][0]), ("เลขที่", number), ("วันที่", thai(day)), ("ยอดรวม", f"{total:,.2f} บาท")]
        call("POST", "/attachments", data={"document_type": "SUPPLIER_BILL", "document_id": str(bill["id"])},
             files={"file": (f"{number}.pdf", paper("ใบแจ้งหนี้ / ใบกำกับภาษี", rows), "application/pdf")})
    call("POST", f"/supplier-bills/{bill['id']}/issue")
    due = day + timedelta(days=SUPPLIERS[key][2])
    if not (key == "BAKERY" and TODAY - timedelta(days=14) <= due):     # the newest of these stay unpaid
        at(due, 15, lambda: pay_bill(key, bill["id"], total, wht))


def pay_bill(key, bill, total, wht):
    day = clock.today()
    ref = f"KB{day:%y%m%d}{R.randint(1000, 9999)}"
    allocation = {"supplier_bill_id": bill, "amount": str(total - wht)}
    if wht:
        allocation.update(wht_amount=str(wht), wht_certificate_no=f"WT{day:%y%m}-{bill:03d}")
    call("POST", "/payment-vouchers", json={"supplier_id": suppliers[key], "paid_date": str(day), "method": "TRANSFER",
                                            "reference": ref, "allocations": [allocation]})
    bank(day, 15, "โอนเงิน", -(total - wht), "ธนาคารออนไลน์", f"โอนไป {SUPPLIERS[key][0]}")


def service_bill(key, what, amount, vat, wht_rate, account, pay=True):
    day = clock.today()
    bill_no[key] = bill_no.get(key, 0) + 1
    number = f"{SUPPLIERS[key][5]}6{day:%m}-{bill_no[key]:03d}"
    amount = money(amount)
    tax = money(amount * D("0.07")) if vat else D("0.00")
    line = {"description": what, "quantity": "1", "unit_price": str(amount)}
    if BILL_HAS_ACCOUNT:
        line["expense_account_id"] = accounts[account]
    else:                                       # before rc.18 one posting rule covers every expense line
        call("PUT", "/gl/posting-setup/rules/BILL_EXPENSE", json={"account_id": accounts[account]})
    bill = call("POST", "/supplier-bills", json={"supplier_id": suppliers[key], "supplier_invoice_no": number,
                                                 "supplier_invoice_date": str(day), "vat_amount": str(tax),
                                                 "items": [line]})
    finish_bill(key, bill, number, amount + tax, money(amount * D(wht_rate) / 100), day)
    if not BILL_HAS_ACCOUNT:
        call("PUT", "/gl/posting-setup/rules/BILL_EXPENSE", json={"account_id": accounts["5215"]})


def restock(day):
    for key in ("PACK", "COFFEE", "WATER", "BAKERY"):
        wanted = {}
        for s, p in PRODUCTS.items():
            if p["supplier"] != key or not p["monthly"] or day > NO_REORDER_AFTER.get(s, TODAY):
                continue
            if s in STOP_SELLING and day > date(2026, 10, 20):
                continue
            level = stock[s] + on_order[s]
            if level < D(p["monthly"]) * D("0.55"):
                step = 10 if p["monthly"] >= 60 else 5
                need = D(p["monthly"]) * D("1.15") - level
                wanted[s] = max(D(step), (need / step).to_integral_value(ROUND_HALF_UP) * step)
        if wanted:
            buy(key, wanted, day, R.choice((1, 2, 2, 3)), partial=len(wanted) > 4 and R.random() < 0.25)


# ================================================================== selling
unpaid = {}


def basket(key, size):
    pool = [s for s, p in PRODUCTS.items()
            if p["monthly"] and stock[s] > 0 and clock.today() <= STOP_SELLING.get(s, TODAY)]
    lines = {}
    for s in R.sample(pool, k=min(len(pool), R.randint(3, 6) if size >= 0.5 else R.randint(1, 3))):
        q = max(1, round(PRODUCTS[s]["monthly"] / 5.2 * size * R.uniform(0.6, 1.4)))
        q = min(D(q), stock[s])
        if q > 0:
            lines[s] = q
    return lines


def order(key, lines, confirm=True):
    name, kind, _, channel, _, _, _, address = CUSTOMERS[key]
    discount = D("0.95") if key in ("HOTEL", "MORNING") else D(1)
    body = {"customer_id": customers[key], "sales_channel": channel, "items": [
        {"product_id": PRODUCTS[s]["id"], "quantity": str(q), "unit_price": str(money(PRODUCTS[s]["price"] * discount))}
        for s, q in lines.items()]}
    if key == "SOMYING" and R.random() < 0.5:
        body["ship_to"] = {"name": "คุณมานะ (ผู้รับแทน)", "phone": "08-0000-0099", "note": "ฝากไว้ที่ป้อมยาม",
                           "address_parts": addr("88", "ถนนศรีนครินทร์", "หนองบอน", "ประเวศ", "กรุงเทพมหานคร", "10250")}
    made = call("POST", "/sales-orders/", json=body)
    so = made.get("sales_order_id") or made["id"]
    if confirm:
        call("POST", f"/sales-orders/{so}/confirm")
        for s, q in lines.items():
            stock[s] -= q
    return so


def allocations(so):
    by_id = {p["id"]: p for p in PRODUCTS.values()}
    return [(by_id[it["product_id"]]["barcode"], a["id"], a["quantity"]) for it in call("GET", f"/sales-orders/{so}", WH)["items"]
            for a in it["fulfillment_allocations"]]


def pick_or_pack(so, stage, only=None, finish=True):
    todo = allocations(so)
    for barcode, a, q in todo[:only]:
        call("POST", f"/sales-orders/{so}/scan-{stage}", WH, json={"barcode": barcode, "allocation_id": a, "quantity": q})
    if finish and only is None:
        call("POST", f"/sales-orders/{so}/complete-{stage}ing", WH,
             json={"allocations": [{"allocation_id": a, "quantity": q} for _, a, q in todo]})


def deliver(so, until="ship"):
    call("POST", f"/sales-orders/{so}/start-picking", WH)
    pick_or_pack(so, "pick")
    pick_or_pack(so, "pack")
    if until == "ship":
        call("POST", f"/sales-orders/{so}/ship", WH)


def invoice(so, charges=(), close=True):
    made = call("POST", "/invoices", json={"sales_order_id": so})
    if charges:
        call("PUT", f"/invoices/{made['id']}", json={"credit_days": made["credit_days"], "charges": list(charges)})
    done = call("POST", f"/invoices/{made['id']}/issue")
    if close:
        call("POST", f"/sales-orders/{so}/complete")
    return done


SHIPPING = {"item_type": "SHIPPING", "description": "ค่าจัดส่ง", "unit_price": "80.00"}


def sell(key, lines, day, close=True):
    if not lines:
        return None
    clock.set(day, 9, R.randint(0, 40)) if clock.today() < day else None
    so = order(key, lines)
    deliver(so)
    retail = CUSTOMERS[key][3] in ("LINE", "FACEBOOK") and CUSTOMERS[key][1] == "INDIVIDUAL"
    inv = invoice(so, [SHIPPING] if retail else (), close)
    credit, late = CUSTOMERS[key][2], CUSTOMERS[key][6]
    total = D(str(inv["grand_total"]))
    if credit == 0:
        receive_money(key, [(inv["id"], total)], "CASH" if CUSTOMERS[key][3] == "STORE" and R.random() < 0.7 else "TRANSFER")
    elif key == "HOTEL":
        unpaid.setdefault(key, []).append((inv["id"], total, day))
    elif late < 999:
        at(day + timedelta(days=credit + max(0, late + R.randint(-1, 2))), 11,
           lambda: receive_money(key, [(inv["id"], total)], "TRANSFER"))
    elif day < date(2026, 10, 20):                  # the slow payer paid once, in part, and then stopped
        at(day + timedelta(days=30), 11, lambda: receive_money(key, [(inv["id"], money(total / 2))], "TRANSFER"))
    return {"so": so, "invoice": inv, "lines": lines, "total": total}


def receive_money(key, bills, method, wht=None, record=True):
    day = clock.today()
    if CUSTOMERS[key][2]:                          # a credit note may have made the balance smaller
        bills = [(i, min(a, D(str(call("GET", f"/invoices/{i}")["balance"])))) for i, a in bills]
        bills = [b for b in bills if b[1] > 0]
        if not bills:
            return
    total = sum((x[1] for x in bills), D(0)) - (wht or D(0))
    if record:
        body = [{"invoice_id": i, "amount": str(a)} for i, a in bills]
        if wht:
            body[0].update(amount=str(bills[0][1] - wht), wht_amount=str(wht), wht_certificate_no=f"WHT-{day:%y%m}-01")
        call("POST", "/payment-receipts", json={
            "customer_id": customers[key], "received_date": str(day), "method": method, "allocations": body,
            **({"reference": f"{day:%y%m%d}{R.randint(100000, 999999)}"} if method == "TRANSFER" else {})})
    if method == "TRANSFER":
        bank(day, R.randint(9, 16), "รับโอนเงิน", total, R.choice(("ธนาคารออนไลน์", "โมบายแบงก์กิ้ง", "พร้อมเพย์")),
             f"จาก {CUSTOMERS[key][0]}")
    else:
        ids["cash"] = ids.get("cash", D(0)) + total


# ================================================================== money without a document, and month end
def entry(day, text_, debit, credit, amount, hour=None, bank_text=None):
    amount = money(amount)
    made = call("POST", "/gl/journal-entries", json={"entry_date": str(day), "description": text_, "lines": [
        {"account_id": accounts[debit], "debit": str(amount)}, {"account_id": accounts[credit], "credit": str(amount)}]})
    if bank_text:
        bank_entries.append((str(day), amount, made["id"], text_))
        bank(day, hour or 10, bank_text[0], amount if debit == "1103" else -amount, "ธนาคารออนไลน์", bank_text[1])


def balance_of(code, last):
    rows = call("GET", f"/gl/reports/trial-balance?date_from={START}&date_to={last}")
    row = next((r for r in rows["rows"] if r["code"] == code), None) if "rows" in rows else None
    if row is None:
        return D(0)
    ids.setdefault("tb_keys", sorted(row))
    return D(str(row.get("closing_debit") or 0)) - D(str(row.get("closing_credit") or 0))


def month_end(last):
    """Early next month: depreciation, VAT and withheld tax of the month that ended."""
    entry(last, f"ค่าเสื่อมราคาอุปกรณ์คลัง {last.month}/{last.year + 543}", "5213", "1204", "1200.00")
    out, inp = -balance_of("2110", last), balance_of("1130", last)
    month = f"{last.month}/{last.year + 543}"
    if out > 0 or inp > 0:
        difference = out - inp
        lines = [{"account_id": accounts["2110"], "debit": str(out)}, {"account_id": accounts["1130"], "credit": str(inp)}]
        lines.append({"account_id": accounts["2112"], "credit": str(difference)} if difference > 0
                     else {"account_id": accounts["1133"], "debit": str(-difference)})
        call("POST", "/gl/journal-entries", json={"entry_date": str(last), "description": f"สรุป VAT เดือน {month}",
                                                  "lines": [x for x in lines if D(x.get("debit") or x["credit"]) > 0]})
        if difference > 0:
            at(last + timedelta(days=14), 13, lambda: entry(
                clock.today(), f"จ่าย VAT เดือน {month} (ภ.พ.30)", "2112", "1103", difference, 13,
                ("ชำระภาษี", "กรมสรรพากร ภ.พ.30")))
    held = -balance_of("2113", last)
    if held > 0:
        at(last + timedelta(days=6), 13, lambda: entry(
            clock.today(), f"นำส่งภาษีหัก ณ ที่จ่าย เดือน {month}", "2113", "1103", held, 13,
            ("ชำระภาษี", "กรมสรรพากร ภ.ง.ด.3/53")))


def bank_cash(day):
    amount = (ids.get("cash", D(0)) // 1000) * 1000
    if amount >= 1000:
        entry(day, "นำเงินสดหน้าร้านฝากธนาคาร", "1103", "1101", amount, 16, ("ฝากเงินสด", "ฝากเงินสดที่ตู้"))
        ids["cash"] -= amount


def import_statement(first, last):
    content, _ = statement(first, last)
    done = call("POST", f"/bank/accounts/{ids['bank']}/statements", files={
        "file": (f"statement-{last:%Y-%m}.xlsx", content,
                 "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    call("POST", f"/bank/accounts/{ids['bank']}/auto-match")
    # Money without a document is matched by hand with its journal entry; the bills of December are left to try.
    waiting = call("GET", "/bank/transactions?status=OPEN&page=1&page_size=100")
    for row in waiting["items"] if isinstance(waiting, dict) else waiting:
        found = next((e for e in bank_entries if e[0] == row["day"] and e[1] == D(str(row["amount"]))), None)
        if found and not (last.month == 12 and found[3].startswith(("ค่าไฟฟ้า", "ส่งเงินประกันสังคม"))):
            call("POST", f"/bank/transactions/{row['id']}/match", json={"kind": "ENTRY", "id": found[2]})
            bank_entries.remove(found)
    return done


# ================================================================== the plan
def plan():
    d = START
    while d <= TODAY:
        if d.weekday() in (0, 3) or d == START:
            at(d, 8, lambda: restock(clock.today()))
        if d.weekday() == 4:
            at(d, 16, lambda: bank_cash(clock.today()))
        d += timedelta(days=1)
    for month in (10, 11, 12):
        first = date(2026, month, 1)
        last = date(2026, month + 1, 1) - timedelta(days=1) if month < 12 else date(2026, 12, 31)
        name = f"{month}/2569"
        at(first, 11, lambda n=name: service_bill("RENT", f"ค่าเช่าร้านและโกดัง เดือน {n}", 18000, False, 5, "5203"))
        at(first + timedelta(days=9), 11, lambda n=name: service_bill("ADS", f"ค่าโฆษณาออนไลน์ เดือน {n}", 3000, True, 2, "5208"))
        at(first + timedelta(days=19), 11, lambda n=name: service_bill("TRUCK", f"ค่าขนส่งสินค้าให้ลูกค้า เดือน {n}", 6500, True, 1, "5206"))
        at(first + timedelta(days=11), 14, lambda n=name: entry(clock.today(), f"ค่าไฟฟ้า เดือน {n}", "5204", "1103",
           R.randint(3900, 4800), 14, ("ชำระค่าบริการ", "ค่าไฟฟ้า")))
        at(first + timedelta(days=12), 14, lambda n=name: entry(clock.today(), f"ค่าอินเทอร์เน็ต เดือน {n}", "5205", "1103",
           "749.00", 14, ("ชำระค่าบริการ", "ค่าอินเทอร์เน็ต")))
        at(first + timedelta(days=14), 15, lambda n=name: entry(clock.today(), f"ส่งเงินประกันสังคม เดือน {n}", "5202", "1103",
           "2700.00", 15, ("ชำระค่าบริการ", "สำนักงานประกันสังคม")))
        at(first + timedelta(days=16), 12, lambda: entry(clock.today(), "ค่าน้ำมันรถส่งของ", "5207", "1101", R.randint(700, 1100)))
        if month < 12:
            at(first + timedelta(days=27), 15, lambda n=name: entry(clock.today(), f"เงินเดือนพนักงาน 2 คน เดือน {n}", "5201", "1103",
               "27000.00", 15, ("โอนเงิน", "จ่ายเงินเดือน")))
            fee_day = next_workday(last - timedelta(days=1))
            at(fee_day, 16, lambda n=name: entry(clock.today(), f"ค่าธรรมเนียมธนาคาร เดือน {n}", "5212", "1103", "120.00", 17,
                                                 ("ค่าธรรมเนียม", "ค่าธรรมเนียมรายการ")))
            at(last + timedelta(days=2), 9, lambda f=first, e=last: import_statement(f, e))
            at(last + timedelta(days=5), 9, lambda e=last: month_end(e))
    at(date(2026, 11, 20), 16, lambda: call(
        "POST", f"/gl/periods/{[p['id'] for p in call('GET', '/gl/fiscal-years')[0]['periods'] if p['period_no'] == 10][0]}/close"))
    # The hotel pays all invoices of a month in one transfer, after a billing note.
    for month in (11, 12):
        at(date(2026, month, 3), 10, lambda m=month: hotel_billing(m))
    at(date(2026, 10, 27), 13, first_return)
    at(date(2026, 12, 9), 13, second_return)
    at(date(2026, 10, 15), 10, lambda: shop_use("CLN-DSH", 1))
    at(date(2026, 11, 16), 10, lambda: shop_use("CLN-FLR", 1))
    at(date(2026, 11, 5), 10, gift)
    at(date(2026, 10, 30), 17, lambda: count_stock("CUP-08", -3, "CYCLE_COUNT_VARIANCE", "นับสิ้นเดือน ขาด 3 แพ็ก", True))
    at(date(2026, 11, 28), 17, lambda: count_stock("BOX-750", -2, "DAMAGE", "กล่องเปียกน้ำ 2 แพ็ก", True))
    at(date(2026, 12, 2), 17, lambda: count_stock("BAG-KR", 25, "OTHER", "จำนวนดูไม่น่าถูก ขอนับใหม่", False))
    at(date(2026, 11, 10), 15, service_invoice)
    at(date(2026, 10, 8), 15, old_quotations)
    at(date(2026, 11, 18), 15, mistakes)


def hotel_billing(month):
    bills = [b for b in unpaid.get("HOTEL", []) if b[2] < date(2026, month, 1)]
    if not bills:
        return
    unpaid["HOTEL"] = [b for b in unpaid["HOTEL"] if b not in bills]
    note = call("POST", "/billing-notes", json={"customer_id": customers["HOTEL"], "invoice_ids": [b[0] for b in bills],
                                                "payment_due_date": str(date(2026, month, 25))})
    call("POST", f"/billing-notes/{note['id']}/issue")
    at(date(2026, month, 25), 11, lambda: receive_money("HOTEL", [(b[0], b[1]) for b in bills], "TRANSFER"))


done_sales = []


def give_back(sale, quantity, reason, credit_note):
    s = max((x for x in sale["lines"] if PRODUCTS[x]["track"] == "-"), key=lambda x: sale["lines"][x])
    quantity = min(D(quantity), sale["lines"][s])
    call("POST", f"/sales-orders/{sale['so']}/return", WH,
         json={"items": [{"product_id": PRODUCTS[s]["id"], "quantity": str(quantity), "reason": reason}]})
    stock[s] += quantity
    if credit_note:
        inv = call("GET", f"/invoices/{sale['invoice']['id']}")
        item = next(i for i in inv["items"] if i.get("product_id") == PRODUCTS[s]["id"])
        body = {"invoice_id": inv["id"], "reason": reason,
                "items": [{"invoice_item_id": item["id"], "quantity": str(quantity), "unit_price": str(item["unit_price"])}]}
        if inv.get("return_receipts"):
            body["sales_return_receipt_id"] = inv["return_receipts"][-1]["id"]
        note = call("POST", "/adjustment-notes", json=body)
        call("POST", f"/adjustment-notes/{note['id']}/issue")


def returnable():
    return next(s for s in reversed(done_sales) if s["key"] in ("OFFICE", "SCHOOL", "MORNING", "NOODLE")
                and any(PRODUCTS[x]["track"] == "-" and s["lines"][x] >= 3 for x in s["lines"])
                and not s.get("returned") and s["day"] >= clock.today() - timedelta(days=14))


def first_return():
    sale = returnable()
    sale["returned"] = True
    give_back(sale, 3, "ลูกค้าสั่งเกิน", True)


def second_return():
    sale = returnable()
    sale["returned"] = True
    give_back(sale, 2, "กล่องบุบจากการขนส่ง", False)


def shop_use(s, q):                                 # only products with lots can be issued this way
    call("POST", "/stock/out-fifo", WH, json={"product_id": PRODUCTS[s]["id"], "quantity": str(q), "remark": "เบิกไปใช้ในร้าน"})
    stock[s] -= q


def gift():
    call("POST", "/stock/in", WH, json={"product_id": PRODUCTS["LID-90"]["id"], "quantity": "10", "remark": "ของแถมจากโรงงาน"})
    stock["LID-90"] += 10


def on_hand(s):
    rows = call("GET", f"/stock-balances/product/{PRODUCTS[s]['id']}?page=1&page_size=50", WH)
    rows = rows["items"] if isinstance(rows, dict) else rows
    return next(r for r in rows if r["product_id"] == PRODUCTS[s]["id"] and D(str(r["on_hand_qty"])) > 0)


def count_stock(s, change, reason, note, approve):
    row = on_hand(s)
    seen = D(str(row["on_hand_qty"]))
    made = call("POST", "/stock-adjustment-requests", WH, json={
        "product_id": PRODUCTS[s]["id"], "warehouse_id": row["warehouse_id"], "location_id": row["location_id"],
        "batch_id": row.get("batch_id"), "observed_quantity": str(seen), "requested_quantity": str(seen + change),
        "reason_code": reason, "notes": note})
    number = made.get("id") or made["request"]["id"]
    if approve is None:
        return
    clock.tick(25)
    if approve:
        call("POST", f"/stock-adjustment-requests/{number}/approve")
        stock[s] += change
    else:
        call("POST", f"/stock-adjustment-requests/{number}/reject", json={"rejection_reason": "ให้นับใหม่อีกครั้ง"})


def service_invoice():
    made = call("POST", "/invoices", json={"customer_id": customers["OFFICE"], "charges": [
        {"item_type": "SERVICE", "description": "ค่าติดตั้งมุมกาแฟในสำนักงาน", "unit_price": "8000.00"}]})
    done = call("POST", f"/invoices/{made['id']}/issue")
    total = D(str(done["grand_total"]))
    at(clock.today() + timedelta(days=20), 11,
       lambda: receive_money("OFFICE", [(done["id"], total)], "TRANSFER", wht=D("240.00")))


def quotation(key, lines, issue=True, days=30):
    made = call("POST", "/quotations", json={"customer_id": customers[key], "valid_until": str(clock.today() + timedelta(days=days)),
        "items": [{"product_id": PRODUCTS[s]["id"], "quantity": str(q), "unit_price": str(PRODUCTS[s]["price"])} for s, q in lines.items()]})
    if issue:
        call("POST", f"/quotations/{made['id']}/issue")
    return made["id"]


def old_quotations():
    quotation("SCHOOL", {"WAT-600": 60, "NAP-24": 4}, days=15)                     # nobody answered: it ran out
    q = quotation("OFFICE", {"COF-ARB": 6, "CUP-08": 40})
    call("POST", f"/quotations/{q}/reject")
    q = quotation("BAKE", {"BOX-750": 20, "BAG-KR": 10})
    call("POST", f"/quotations/{q}/accept")
    made = call("POST", f"/quotations/{q}/convert")
    so = made.get("sales_order_id") or (made.get("sales_order") or {}).get("id") or made["id"]
    call("POST", f"/sales-orders/{so}/confirm")
    stock["BOX-750"] -= 20
    stock["BAG-KR"] -= 10
    deliver(so)
    inv = invoice(so)
    total = D(str(inv["grand_total"]))
    at(clock.today() + timedelta(days=16), 11, lambda: receive_money("BAKE", [(inv["id"], total)], "TRANSFER"))


def mistakes():
    """Things that were cancelled, so that every status can be seen."""
    so = order("PRASERT", {"CUP-12": D(5)})
    call("PUT", f"/sales-orders/{so}/cancel")
    stock["CUP-12"] += 5
    po = buy("WATER", {"SOD-325": D(10)}, clock.today(), 2, receive=False)
    call("POST", f"/purchase-orders/{po}/cancel")
    on_order["SOD-325"] -= 10
    so = order("LEAF", {"CUP-12": D(6), "LID-90": D(6)})
    deliver(so)
    wrong = invoice(so, close=False)
    call("POST", f"/invoices/{wrong['id']}/void", json={"reason": "ลืมใส่ค่าจัดส่ง"})
    right = invoice(so, [SHIPPING])
    total = D(str(right["grand_total"]))
    rc = call("POST", "/payment-receipts", json={"customer_id": customers["LEAF"], "received_date": str(clock.today()),
              "method": "CASH", "allocations": [{"invoice_id": right["id"], "amount": str(total)}]})
    call("POST", f"/payment-receipts/{rc['id']}/void", json={"reason": "เลือกวิธีรับเงินผิด ลูกค้าโอนมา"})
    receive_money("LEAF", [(right["id"], total)], "TRANSFER")


# ================================================================== today: work left for the person who tries the system
def last_day():
    files = {}
    # Money that came in and went out in the last days without a document yet.
    waiting = call("POST", "/sales-orders/", json={"customer_id": customers["SOMYING"], "sales_channel": "LINE", "items": [
        {"product_id": PRODUCTS["TEA-TH"]["id"], "quantity": "2", "unit_price": "150.00"}]})
    so = waiting.get("sales_order_id") or waiting["id"]
    call("POST", f"/sales-orders/{so}/confirm")
    stock["TEA-TH"] -= 2
    deliver(so)
    slip_invoice = invoice(so, [SHIPPING], close=False)
    receive_money("SOMYING", [(slip_invoice["id"], D(str(slip_invoice["grand_total"])))], "TRANSFER", record=False)
    day = clock.today()
    bank(day, 9, "โอนเงิน", "-1284.00", "ธนาคารออนไลน์", "โอนไป ช่างแอร์ (ค่าล้างแอร์)")
    bank(day, 10, "ค่าธรรมเนียม", "-15.00", "ระบบอัตโนมัติ", "ค่าธรรมเนียมรายการ")
    bank(day, 11, "รับโอนเงิน", "5000.00", "โมบายแบงก์กิ้ง", "จาก เจ้าของร้าน (โอนผิดบัญชี)")
    recent = TODAY - timedelta(days=3)
    import_statement(date(2026, 12, 1), recent)
    content, rows = statement(recent - timedelta(days=2), TODAY)
    files["1-statement-ธนาคาร-ลองนำเข้า.xlsx"] = content

    # Orders at every step.
    order("SCHOOL", {"WAT-600": D(30), "NAP-24": D(2)}, confirm=False)
    order("MORNING", {"CUP-12": D(20), "LID-90": D(20)})
    order("BAKE", {"COC-500": D(4), "MIL-CON": D(3), "BAG-KR": D(5)})
    half = order("NOODLE", {"BOX-750": D(6), "CUP-08": D(12)})
    call("POST", f"/sales-orders/{half}/start-picking", WH)
    pick_or_pack(half, "pick", only=1)
    call("POST", f"/sales-orders/{half}/fulfillment/release", WH, ok=(200, 409))
    to_pack = order("OFFICE", {"COF-ROB": D(3), "CUP-08": D(10)})
    call("POST", f"/sales-orders/{to_pack}/start-picking", WH)
    pick_or_pack(to_pack, "pick")
    call("POST", f"/sales-orders/{to_pack}/fulfillment/release", WH, ok=(200, 409))
    deliver(order("HOTEL", {"COF-ARB": D(5), "SYR-VAN": D(4), "NAP-24": D(2)}), until="pack")
    shipped = order("MORNING", {"COF-ROB": D(4), "TEA-TH": D(5)})
    deliver(shipped)                                                             # still without an invoice
    draft_from = order("SCHOOL", {"CUP-12": D(15)})
    deliver(draft_from)
    call("POST", "/invoices", json={"sales_order_id": draft_from})               # a draft invoice

    quotation("SCHOOL", {"WAT-600": 100, "CUP-08": 50})
    q = quotation("OFFICE", {"COF-ARB": 10, "MIL-1L": 5})
    call("POST", f"/quotations/{q}/accept")                                      # ready to turn into an order
    quotation("HOTEL", {"SYR-VAN": 12}, issue=False)

    # Buying: a draft, one on its way, one half received, one bill to finish.
    call("POST", "/purchase-orders", json={"supplier_id": suppliers["PACK"], "items": [
        {"product_id": PRODUCTS["LID-DOM"]["id"], "quantity": "50", "unit_price": "52.00"}]})
    buy("BAKERY", {"SYR-CAR": D(30), "MIL-1L": D(20)}, TODAY, 2, receive=False)
    half_po = buy("PACK", {"CUP-16": D(300), "STR-06": D(100)}, TODAY, 2, receive=False)
    take_in("PACK", half_po, {"CUP-16": D(100)})
    supplier_bill("PACK", half_po, {"CUP-16": D(100)}, issue=False)

    # Two counts wait for an admin.
    count_stock("LID-90", -4, "CYCLE_COUNT_VARIANCE", "นับได้น้อยกว่าในระบบ 4 แพ็ก", None)
    count_stock("BOX-750", -1, "DAMAGE", "แพ็กฉีกขาด ขายไม่ได้", None)

    hotel = [b for b in unpaid.get("HOTEL", [])]
    if hotel:                                                                    # billed, not paid yet
        note = call("POST", "/billing-notes", json={"customer_id": customers["HOTEL"], "invoice_ids": [b[0] for b in hotel[:3]],
                                                    "payment_due_date": str(TODAY + timedelta(days=9))})
        call("POST", f"/billing-notes/{note['id']}/issue")
    files["2-สลิปโอนเงิน-ลองแนบตอนรับชำระ.png"] = slip(D(str(slip_invoice["grand_total"])))
    files["3-สินค้าใหม่-ลองนำเข้า.xlsx"] = new_products()
    files["4-บาร์โค้ดสินค้า-ลองสแกน.pdf"] = barcode_sheet()
    ids["slip_invoice"] = slip_invoice.get("invoice_number") or slip_invoice.get("number")
    return files


def slip(amount):
    """A made-up transfer slip whose QR code the app can read."""
    import app as app_package
    import qrcode
    from PIL import Image, ImageDraw, ImageFont
    from app.services.promptpay import crc16
    ref = f"0152026{TODAY:%m%d}TEST{R.randint(10000, 99999)}"
    inner = f"0006000001010300402{len(ref):02d}{ref}"
    body = f"00{len(inner):02d}{inner}5102TH9104"
    im = Image.new("RGB", (1080, 1700), (232, 245, 238))
    d = ImageDraw.Draw(im)
    font = str(next(p for p in sorted(Path(app_package.__path__[0]).rglob("*.ttf")) if p.name == "Sarabun-Bold.ttf"))
    for y, line, size in ((110, "สลิปโอนเงิน (ตัวอย่าง)", 76), (240, "ไม่ใช่สลิปจริง ทำขึ้นเพื่อทดสอบระบบ", 42),
                          (380, f"วันที่ {thai(TODAY)}", 48), (460, "จาก คุณสมหญิง ใจดี", 48),
                          (600, f"{amount:,.2f} บาท", 110)):
        d.text((90, y), line, font=ImageFont.truetype(font, size), fill=(20, 70, 50))
    code = qrcode.make(body + crc16(body), box_size=11, border=3).convert("RGB")
    im.paste(code, (1080 - code.width - 70, 1700 - code.height - 70))
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def new_products():
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(call("GET", "/imports/products/template?lang=th", raw=True).content))
    ws = wb.worksheets[0]
    head = {str(c.value).replace("*", "").strip(): c.column for c in ws[1] if c.value}
    for i, row in enumerate([
        ("HNY-1K", "น้ำผึ้ง 1 กก.", 280, ean(901), "วัตถุดิบ", "ขวด", "หวานดี", "ใช่", "ใช่"),
        ("SPN-100", "ช้อนไม้ (100 คัน)", 95, ean(902), "บรรจุภัณฑ์", "แพ็ก", "กรีนแพ็ก", "ไม่ใช่", "ไม่ใช่"),
        ("ICE-TRY", "ถาดน้ำแข็งซิลิโคน", 120, ean(903), "ของใช้ในร้าน", "ชิ้น", "นุ่มนิ่ม", "ไม่ใช่", "ไม่ใช่")], 2):
        for name, value in zip(("SKU", "ชื่อสินค้า", "ราคาขาย", "บาร์โค้ด", "หมวดหมู่", "หน่วยนับ", "ยี่ห้อ",
                                "ติดตามล็อต", "ติดตามวันหมดอายุ"), row):
            if name in head:
                ws.cell(i, head[name], value)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def barcode_sheet():
    paper("x", [])                                                               # registers the font
    from reportlab.graphics import renderPDF
    from reportlab.graphics.barcode import createBarcodeDrawing
    from reportlab.pdfgen import canvas
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=(595, 842))
    for i, p in enumerate(PRODUCTS.values()):
        slot = i % 15
        if i and not slot:
            c.showPage()
        x, y = 40 + (slot % 3) * 178, 690 - (slot // 3) * 155
        renderPDF.draw(createBarcodeDrawing("EAN13", value=p["barcode"][:12], barHeight=58, barWidth=1.15, humanReadable=True), c, x, y)
        c.setFont("SampleSarabun", 10)
        c.drawString(x + 4, y - 14, p["name"][:34])
        c.drawString(x + 4, y - 27, p["sku"])
    c.save()
    return out.getvalue()


# ================================================================== run
def add_units():
    """Only for products that this script made and that have no unit or brand yet."""
    listed = call("GET", "/products?page=1&page_size=100")
    listed = {row["sku"]: row for row in (listed["items"] if isinstance(listed, dict) else listed)}
    names = {}
    for kind in ("unit", "brand"):
        found = call("GET", f"/{kind}s")
        names[kind] = {row.get("name") or row.get(f"{kind}_name"): row["id"] for row in (found["items"] if isinstance(found, dict) else found)}
    done = 0
    for p in PRODUCTS.values():
        row = listed.get(p["sku"])
        if row is None or row["barcode"] != ean(p["n"]) or (row.get("base_unit_id") and row.get("brand_id")):
            continue
        for kind in ("unit", "brand"):
            if p[kind] not in names[kind]:
                names[kind][p[kind]] = call("POST", f"/{kind}s", json={"name": p[kind]})["id"]
        call("PUT", f"/products/{row['id']}", json={"base_unit_id": names["unit"][p["unit"]], "brand_id": names["brand"][p["brand"]]})
        done += 1
    print(f"units and brands added to {done} products")
    print("RESULT: OK")
    return 0


def main():
    if UNITS_ONLY:
        return add_units()
    t0 = time.monotonic()
    set_up()
    plan()
    weights = [(k, c[4]) for k, c in CUSTOMERS.items()]
    d = START
    while d <= TODAY:
        for hour in range(8, 19):
            if d > START and hour == 9 and workday(d) and d < TODAY:
                clock.set(d, 9)
                growth = {10: 0.85, 11: 1.0, 12: 1.15}.get(d.month, 1)
                count = R.choice((1, 1, 2, 2, 2, 3)) if d > START + timedelta(days=2) else 0
                for key in R.choices([k for k, _ in weights], [w for _, w in weights], k=count):
                    if key == "SLOW" and d > date(2026, 11, 25):
                        continue
                    sale = sell(key, basket(key, CUSTOMERS[key][5] * growth), d)
                    if sale:
                        done_sales.append({**sale, "key": key, "day": d})
            todo = sorted((t for t in tasks.get(d, []) if t[0] == hour), key=lambda t: t[1])
            for _, _, fn in todo:
                clock.set(d, hour) if clock.value < datetime(d.year, d.month, d.day, hour, tzinfo=sim_clock.BKK) else None
                fn()
        d += timedelta(days=1)
        if d.day == 1 or d > TODAY:
            print(f"until {d - timedelta(days=1)}: {calls} calls, {time.monotonic() - t0:.0f} s", flush=True)
    files = last_day()
    OUT.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (OUT / name).write_bytes(content)

    # ------------------------------------------------------------ checks
    problems = []
    with SessionLocal() as db:
        # Lots and stock rows are written without the ORM, so they carry the real time: use that of their first movement.
        db.execute(text("update product_batches b set created_at = m.first from (select batch_id, min(created_at) as first "
                        "from inventory_movements group by batch_id) m where m.batch_id = b.id"))
        db.execute(text("update stock_balances b set created_at = m.first from (select product_id, batch_id, "
                        "min(created_at) as first from inventory_movements group by product_id, batch_id) m "
                        "where m.product_id = b.product_id and m.batch_id is not distinct from b.batch_id"))
        db.commit()
        q = lambda sql: db.execute(text(sql)).scalar()  # noqa: E731
        late = {}
        for table, column in db.execute(text(
                "select table_name, column_name from information_schema.columns where table_schema='public' "
                "and column_name in ('created_at','posted_at','issued_at') and data_type like 'timestamp%'")).all():
            n = q(f"select count(*) from {table} where {column} >= '{REAL_START.isoformat()}'::timestamptz")
            if n:
                late[f"{table}.{column}"] = n
        for s, p in PRODUCTS.items():
            have = q(f"select coalesce(sum(on_hand_qty - reserved_qty), 0) from stock_balances where product_id = {p['id']}")
            if have != stock[s]:
                problems.append(f"stock of {s}: database {have}, plan {stock[s]}")
        if q("select count(*) from stock_balances where on_hand_qty < 0 or reserved_qty < 0"):
            problems.append("a stock balance is below zero")
        if q("select coalesce(sum(debit - credit), 0) from journal_lines") != 0:
            problems.append("the ledger does not balance")
        counts = {t: q(f"select count(*) from {t}") for t in (
            "products", "customers", "suppliers", "purchase_orders", "sales_orders", "invoices", "adjustment_notes",
            "payment_receipts", "billing_notes", "quotations", "supplier_bills", "payment_vouchers", "journal_entries",
            "bank_transactions", "inventory_movements", "document_attachments", "audit_logs")}
    status = call("GET", "/gl/postings/status")
    pl = [call("GET", f"/gl/reports/profit-and-loss?date_from=2026-{m:02d}-01&date_to=2026-{m:02d}-{x}")
          for m, x in ((10, 31), (11, 30), (12, 31))]
    print("counts:", counts)
    print("rows stamped with the real time:", late)
    print("postings:", {k: v for k, v in status.items() if not isinstance(v, (list, dict))})
    print("net profit by month:", [x["net_profit"]["period"] for x in pl])
    print("the slip belongs to invoice", ids.get("slip_invoice"))
    print("files:", sorted(files))
    print(f"{calls} calls in {time.monotonic() - t0:.0f} s")
    for p in problems:
        print("PROBLEM:", p)
    print("RESULT:", "FAIL" if problems else "OK")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
