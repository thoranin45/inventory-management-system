"""GL0: a general chart of accounts for a small Thai trading company.

A starting point, not accounting advice: an accountant should confirm it, and
everything in it can be renamed, renumbered, added to or removed on the page.
Codes follow the usual Thai order (1 assets, 2 liabilities, 3 equity,
4 revenue, 5 expenses). A code ending in 00 is a group.
"""

# (type, [(code, Thai name, English name), ...]); an account belongs to the
# group above it: X000 holds the XY00 groups, XY00 holds XYZZ. Equity has no
# middle group, so its accounts sit directly under 3000.
THAI_SME: list[tuple[str, list[tuple[str, str, str]]]] = [
    ("ASSET", [
        ("1000", "สินทรัพย์", "Assets"),
        ("1100", "สินทรัพย์หมุนเวียน", "Current assets"),
        ("1101", "เงินสด", "Cash on hand"),
        ("1102", "เงินสดย่อย", "Petty cash"),
        ("1103", "เงินฝากธนาคาร - กระแสรายวัน", "Bank - current account"),
        ("1104", "เงินฝากธนาคาร - ออมทรัพย์", "Bank - savings account"),
        ("1105", "เช็ครับรอนำฝาก", "Cheques on hand"),
        ("1110", "ลูกหนี้การค้า", "Trade receivables"),
        ("1111", "ค่าเผื่อหนี้สงสัยจะสูญ", "Allowance for doubtful accounts"),
        ("1112", "ลูกหนี้อื่น", "Other receivables"),
        ("1120", "สินค้าคงเหลือ", "Inventory"),
        ("1130", "ภาษีซื้อ", "Input VAT"),
        ("1131", "ภาษีซื้อยังไม่ถึงกำหนด", "Input VAT not yet due"),
        ("1132", "ภาษีเงินได้ถูกหัก ณ ที่จ่าย", "Income tax withheld by customers"),
        ("1133", "ลูกหนี้กรมสรรพากร", "Revenue Department receivable"),
        ("1140", "ค่าใช้จ่ายจ่ายล่วงหน้า", "Prepaid expenses"),
        ("1141", "เงินมัดจำจ่ายให้ผู้ขาย", "Deposits paid to suppliers"),
        ("1200", "สินทรัพย์ไม่หมุนเวียน", "Non-current assets"),
        ("1201", "เครื่องใช้และอุปกรณ์สำนักงาน", "Office equipment"),
        ("1202", "ค่าเสื่อมราคาสะสม - เครื่องใช้และอุปกรณ์สำนักงาน", "Accumulated depreciation - office equipment"),
        ("1203", "อุปกรณ์คลังสินค้า", "Warehouse equipment"),
        ("1204", "ค่าเสื่อมราคาสะสม - อุปกรณ์คลังสินค้า", "Accumulated depreciation - warehouse equipment"),
        ("1205", "ยานพาหนะ", "Vehicles"),
        ("1206", "ค่าเสื่อมราคาสะสม - ยานพาหนะ", "Accumulated depreciation - vehicles"),
        ("1210", "เงินประกันและเงินมัดจำระยะยาว", "Long-term deposits and guarantees"),
    ]),
    ("LIABILITY", [
        ("2000", "หนี้สิน", "Liabilities"),
        ("2100", "หนี้สินหมุนเวียน", "Current liabilities"),
        ("2101", "เจ้าหนี้การค้า", "Trade payables"),
        ("2102", "สินค้ารับแล้วรอใบแจ้งหนี้", "Goods received not invoiced"),
        ("2103", "เจ้าหนี้อื่น", "Other payables"),
        ("2104", "ค่าใช้จ่ายค้างจ่าย", "Accrued expenses"),
        ("2105", "เงินมัดจำรับจากลูกค้า", "Deposits from customers"),
        ("2110", "ภาษีขาย", "Output VAT"),
        ("2111", "ภาษีขายยังไม่ถึงกำหนด", "Output VAT not yet due"),
        ("2112", "ภาษีมูลค่าเพิ่มค้างนำส่ง", "VAT payable"),
        ("2113", "ภาษีหัก ณ ที่จ่ายค้างนำส่ง", "Withholding tax payable"),
        ("2114", "เงินสมทบประกันสังคมค้างนำส่ง", "Social security payable"),
        ("2115", "ภาษีเงินได้นิติบุคคลค้างจ่าย", "Corporate income tax payable"),
        ("2116", "ภาษีหัก ณ ที่จ่ายเงินเดือนค้างนำส่ง", "Tax withheld from wages"),
        ("2120", "เงินกู้ยืมระยะสั้น", "Short-term loans"),
        ("2121", "เงินกู้ยืมจากกรรมการ", "Loans from directors"),
        ("2200", "หนี้สินไม่หมุนเวียน", "Non-current liabilities"),
        ("2201", "เงินกู้ยืมระยะยาว", "Long-term loans"),
    ]),
    ("EQUITY", [
        ("3000", "ส่วนของเจ้าของ", "Equity"),
        ("3001", "ทุนที่ชำระแล้ว", "Paid-up capital"),
        ("3002", "ทุนสำรองตามกฎหมาย", "Legal reserve"),
        ("3003", "กำไร (ขาดทุน) สะสม", "Retained earnings"),
        ("3004", "ถอนใช้ส่วนตัวของเจ้าของ", "Owner's drawings"),
        ("3009", "บัญชีพักยอดยกมา", "Opening balance clearing"),
    ]),
    ("REVENUE", [
        ("4000", "รายได้", "Revenue"),
        ("4100", "รายได้จากการขายและบริการ", "Sales and services"),
        ("4101", "รายได้จากการขายสินค้า", "Sales of goods"),
        ("4102", "รายได้ค่าบริการ", "Service income"),
        ("4103", "รับคืนสินค้าและส่วนลดจ่าย", "Sales returns and discounts"),
        ("4104", "รายได้ค่าขนส่ง", "Delivery income"),
        ("4200", "รายได้อื่น", "Other income"),
        ("4201", "ดอกเบี้ยรับ", "Interest income"),
        ("4202", "รายได้เบ็ดเตล็ด", "Miscellaneous income"),
    ]),
    ("EXPENSE", [
        ("5000", "ค่าใช้จ่าย", "Expenses"),
        ("5100", "ต้นทุนขาย", "Cost of sales"),
        ("5101", "ต้นทุนสินค้าที่ขาย", "Cost of goods sold"),
        ("5102", "ค่าขนส่งเข้า", "Freight in"),
        ("5103", "ผลต่างจากการปรับสต็อก", "Stock adjustment differences"),
        ("5104", "ผลต่างราคาซื้อและส่วนลดรับ", "Purchase price differences and discounts"),
        ("5105", "ภาษีซื้อที่ขอคืนไม่ได้", "Input VAT that can't be claimed"),
        ("5200", "ค่าใช้จ่ายในการขายและบริหาร", "Selling and administrative expenses"),
        ("5201", "เงินเดือนและค่าจ้าง", "Salaries and wages"),
        ("5202", "เงินสมทบประกันสังคม", "Social security contributions"),
        ("5203", "ค่าเช่า", "Rent"),
        ("5204", "ค่าน้ำค่าไฟ", "Utilities"),
        ("5205", "ค่าโทรศัพท์และอินเทอร์เน็ต", "Telephone and internet"),
        ("5206", "ค่าขนส่งสินค้าให้ลูกค้า", "Delivery to customers"),
        ("5207", "ค่าน้ำมันและค่าเดินทาง", "Fuel and travel"),
        ("5208", "ค่าโฆษณาและส่งเสริมการขาย", "Advertising and promotion"),
        ("5209", "ค่าบรรจุภัณฑ์และวัสดุสิ้นเปลือง", "Packaging and supplies"),
        ("5210", "ค่าซ่อมแซมและบำรุงรักษา", "Repairs and maintenance"),
        ("5211", "ค่าทำบัญชีและสอบบัญชี", "Accounting and audit fees"),
        ("5212", "ค่าธรรมเนียมธนาคาร", "Bank charges"),
        ("5213", "ค่าเสื่อมราคา", "Depreciation"),
        ("5214", "หนี้สูญและหนี้สงสัยจะสูญ", "Bad and doubtful debts"),
        ("5215", "ค่าใช้จ่ายเบ็ดเตล็ด", "Miscellaneous expenses"),
        ("5300", "ค่าใช้จ่ายอื่น", "Other expenses"),
        ("5301", "ดอกเบี้ยจ่าย", "Interest expense"),
        ("5302", "ภาษีเงินได้นิติบุคคล", "Corporate income tax"),
        ("5303", "ผลต่างจากการปัดเศษ", "Rounding differences"),
    ]),
]


# Accounts that hold money: what the everyday entries pay from and into.
MONEY_ACCOUNTS = ("1101", "1102", "1103", "1104")

# (direction, account code, Thai name, English name): money in and out that no document covers, in plain
# words. Social security and tax withheld from wages are owed since the pay run booked them, so sending them in
# is not a cost again; an accountant can point them elsewhere.
QUICK_ENTRIES: list[tuple[str, str, str, str]] = [
    ("PAY", "5203", "จ่ายค่าเช่า", "Pay rent"),
    ("PAY", "5204", "จ่ายค่าน้ำค่าไฟ", "Pay water and electricity"),
    ("PAY", "5205", "จ่ายค่าโทรศัพท์และอินเทอร์เน็ต", "Pay phone and internet"),
    ("PAY", "5201", "จ่ายเงินเดือนและค่าจ้าง (ยอดที่จ่ายจริง)", "Pay wages (the amount actually paid)"),
    ("PAY", "2116", "ส่งภาษีที่หักจากเงินเดือน (ภ.ง.ด.1)", "Send in tax withheld from wages (PND 1)"),
    ("PAY", "2114", "ส่งเงินประกันสังคม (ยอดรวมทั้งหมด)", "Pay social security (the whole amount)"),
    ("PAY", "5206", "จ่ายค่าส่งของให้ลูกค้า", "Pay for delivery to customers"),
    ("PAY", "5207", "จ่ายค่าน้ำมันและค่าเดินทาง", "Pay for fuel and travel"),
    ("PAY", "5208", "จ่ายค่าโฆษณา", "Pay for advertising"),
    ("PAY", "5209", "ซื้อถุง กล่อง และของใช้สิ้นเปลือง", "Buy bags, boxes and supplies"),
    ("PAY", "5210", "จ่ายค่าซ่อม", "Pay for repairs"),
    ("PAY", "5211", "จ่ายค่าทำบัญชี", "Pay the accountant"),
    ("PAY", "5212", "จ่ายค่าธรรมเนียมธนาคาร", "Pay bank charges"),
    ("PAY", "5215", "จ่ายค่าใช้จ่ายอื่น ๆ ของร้าน", "Pay other shop expenses"),
    ("PAY", "5301", "จ่ายดอกเบี้ยเงินกู้", "Pay loan interest"),
    ("PAY", "5302", "จ่ายภาษีเงินได้ของบริษัท", "Pay company income tax"),
    ("PAY", "1201", "ซื้ออุปกรณ์สำนักงานที่ใช้ได้หลายปี", "Buy office equipment that lasts for years"),
    ("PAY", "1203", "ซื้ออุปกรณ์คลังสินค้าที่ใช้ได้หลายปี", "Buy warehouse equipment that lasts for years"),
    ("PAY", "1205", "ซื้อรถ", "Buy a vehicle"),
    ("PAY", "1210", "จ่ายเงินประกันหรือมัดจำที่จะได้คืน", "Pay a deposit we get back later"),
    ("PAY", "3004", "เจ้าของเบิกเงินไปใช้ส่วนตัว", "Owner takes money for private use"),
    ("PAY", "2112", "จ่าย VAT ให้สรรพากร (ภ.พ.30)", "Pay VAT to the Revenue Department (PP 30)"),
    ("PAY", "2113", "ส่งภาษีที่หักจากผู้จำหน่าย (ภ.ง.ด.3, 53)", "Send in tax withheld from suppliers (PND 3, 53)"),
    ("PAY", "2120", "คืนเงินต้นของเงินกู้ระยะสั้น (ไม่เกิน 1 ปี)", "Repay a short-term loan (up to 1 year), without interest"),
    ("PAY", "2201", "คืนเงินต้นของเงินกู้ระยะยาว (เกิน 1 ปี)", "Repay a long-term loan (over 1 year), without interest"),
    ("PAY", "2121", "คืนเงินที่ยืมเจ้าของ", "Pay back money lent by the owner"),
    ("RECEIVE", "4201", "ได้ดอกเบี้ย", "Receive interest"),
    ("RECEIVE", "4202", "ได้เงินอื่น ๆ ที่ไม่ใช่ค่าสินค้า", "Receive other money that is not for goods"),
    ("RECEIVE", "2121", "เจ้าของให้ร้านยืมเงิน", "Owner lends money to the shop"),
    ("RECEIVE", "3001", "เจ้าของลงทุนเพิ่ม (เพิ่มทุนจดทะเบียน)", "Owner invests more (registered capital)"),
    ("RECEIVE", "3004", "เจ้าของคืนเงินที่เบิกไปใช้ส่วนตัว", "Owner returns money taken for private use"),
    ("RECEIVE", "1210", "ได้เงินประกันหรือมัดจำคืน", "Get a deposit back"),
    ("RECEIVE", "2120", "กู้เงินระยะสั้น (ไม่เกิน 1 ปี)", "Take a short-term loan (up to 1 year)"),
    ("RECEIVE", "2201", "กู้เงินระยะยาว (เกิน 1 ปี)", "Take a long-term loan (over 1 year)"),
]


def parent_code(code: str, codes: set[str]) -> str | None:
    """The group a template account sits under: XYZZ -> XY00, else X000."""
    for candidate in (code[:2] + "00", code[0] + "000"):
        if candidate != code and candidate in codes:
            return candidate
    return None
