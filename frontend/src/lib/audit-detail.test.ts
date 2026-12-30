import { describe, expect, it } from "vitest";

import { auditDetailText } from "./audit-detail";

const th = (text: string) => auditDetailText(text, "th");

describe("auditDetailText", () => {
  it.each([
    ["SO-000126: DRAFT -> DRAFT. ", "SO-000126: DRAFT"],
    ["SO-000126: READY_TO_SHIP -> SHIPPED. ", "SO-000126: READY_TO_SHIP → SHIPPED"],
    ["SO-000126: PICKING -> PICKING. Allocation 447; increment 15; picked_quantity=15.000", "SO-000126: PICKING · เพิ่ม 15 รวมเป็น 15.000"],
    ["SO-000126: PACKING -> PACKING. Allocation 447; decrement 2; packed_quantity=13.000", "SO-000126: PACKING · ลด 2 เหลือ 13.000"],
    ["SO-000122: PICKING. Was held by wc_wh.", "SO-000122: PICKING · เดิม wc_wh ถืออยู่"],
    ["draft #8: DRAFT. Services only, no sales order", "ฉบับร่าง #8: DRAFT · ค่าบริการอย่างเดียว ไม่มีใบสั่งขาย"],
    ["BL-2026-0050: ISSUED. Total 20030.40; due 2027-01-21", "BL-2026-0050: ISSUED · ยอดรวม 20030.40 ครบกำหนด 21 ม.ค. 2570"],
    ["RC-2026-0081: ISSUED. Received 21681.95, WHT 0.00; invoices INV-2026-0070", "RC-2026-0081: ISSUED · รับเงิน 21681.95 หัก ณ ที่จ่าย 0.00 ใบแจ้งหนี้ INV-2026-0070"],
    ["TRF-000003: PARTIALLY_RECEIVED; TRR-288d6507d6ac41d6b4b79da9b64e5d7e", "TRF-000003: PARTIALLY_RECEIVED · TRR-288D6507"],
    ["Return items from SO-000096; Receipt: SRR-84f3713555944f2b8866121b492708bc", "รับคืนจาก SO-000096 ใบรับคืน SRR-84F37135"],
    ["Confirm PO-000047: DRAFT -> CONFIRMED", "ยืนยัน PO-000047"],
    ["Product 4; +10 into MAIN/DEFAULT; actor_id=2", "สินค้า #4 · เข้า 10 ที่ MAIN/DEFAULT"],
    ["Product 4; lot L-01; +2.5 into MAIN/DEFAULT; actor_id=2", "สินค้า #4 · เข้า 2.5 ที่ MAIN/DEFAULT · ล็อต L-01"],
    ["IMP-1 row 7: Product 4 WAT-600; +12 into MAIN/DEFAULT; lot L-01; unit cost 5.25", "IMP-1 แถว 7: สินค้า WAT-600 · เข้า 12 ที่ MAIN/DEFAULT · ล็อต L-01 · ต้นทุนต่อหน่วย 5.25"],
    ["Product 6; actor_id=1; before=105.000; after=103.000; reason=ADJ-000002: DAMAGE", "สินค้า #6 จาก 105.000 เป็น 103.000 เหตุผล ADJ-000002: DAMAGE"],
    ["ADJ-000005: -> PENDING. Product 6; observed=155.000; requested=154.000; reason=DAMAGE", "ADJ-000005: PENDING · สินค้า #6 ยอดในระบบ 155.000 ขอปรับเป็น 154.000 เหตุผล DAMAGE"],
    ["ADJ-000002: PENDING -> APPROVED; stock_transaction_id=382", "ADJ-000002: PENDING → APPROVED"],
    ["Update Product: W-1 - น้ำ 1.5 ล. Old Data: sku=W-1, barcode=None, name=น้ำ, price=10.00", "แก้ไขสินค้า W-1 - น้ำ 1.5 ล เดิม SKU W-1, บาร์โค้ด ว่าง, ชื่อ น้ำ, ราคา 10.00"],
    ["Update warehouse SHOP: warehouse_name: Shop -> หน้าร้าน; is_active: True -> False", "แก้ไขคลัง SHOP: ชื่อคลัง Shop → หน้าร้าน, เปิดใช้งาน ใช่ → ไม่ใช่"],
    ["Units of W-1: none -> 1 ลัง = 12 ขวด at 100.00 [8850001], 1 แพ็ก = 6 ขวด", "ลังและแพ็กของ W-1: ไม่มี → 1 ลัง = 12 ขวด ราคา 100.00 บาร์โค้ด 8850001, 1 แพ็ก = 6 ขวด"],
    ["Create location SHOP/A-01", "เพิ่มตำแหน่งเก็บ SHOP/A-01"],
    ["draft #8: attached TR610-001.pdf (13081 bytes, sha256 7018de558dc3)", "ฉบับร่าง #8: แนบไฟล์ TR610-001.pdf"],
    ["2026-12-19 +208.65: matched automatically with RC-2026-0080", "19 ธ.ค. 2569 +208.65: ระบบจับคู่กับ RC-2026-0080 ให้เอง"],
    ["2026-01-01 to 2026-10-31, 10 periods. Reason: แก้ยอด", "1 ม.ค. 2569 ถึง 31 ต.ค. 2569 10 งวด เหตุผล: แก้ยอด"],
    ["PromptPay none -> ...9991; Changed: address_th, vat_rate", "พร้อมเพย์ ไม่มี → ...9991 · แก้ ที่อยู่ (ไทย), อัตรา VAT"],
    ["User somchai: role WAREHOUSE -> ADMIN, activated; sessions ended", "ผู้ใช้ somchai: เปลี่ยนสิทธิ์ WAREHOUSE → ADMIN, เปิดใช้งาน ออกจากระบบทุกเครื่องแล้ว"],
    ["SO-000007: DRAFT -> DRAFT. Lines 2; total 230.00 -> 130.00", "SO-000007: DRAFT · 2 รายการ ยอดรวม 230.00 → 130.00"],
    ["SO-000007: SHIPPED -> SHIPPED. Carrier: none -> Flash Express; Tracking: none -> TH0123", "SO-000007: SHIPPED · แก้ ขนส่ง ไม่มี → Flash Express, เลขพัสดุ ไม่มี → TH0123"],
    ["SO-000007: DRAFT -> DRAFT. Customer PO: PO-9 -> none; Promised date: none -> 2026-12-25; Notes", "SO-000007: DRAFT · แก้ เลข PO ลูกค้า PO-9 → ไม่มี, วันนัดส่ง ไม่มี → 25 ธ.ค. 2569, หมายเหตุ"],
    ["SO-000007: DRAFT -> DRAFT. Paid: none -> 700.00 on 2026-12-23, TRANSFER", "SO-000007: DRAFT · จ่ายแล้ว ไม่มี → 700.00 เมื่อ 23 ธ.ค. 2569 (โอน)"],
    ["User nok: may see pay", "ผู้ใช้ nok: ให้เห็นเงินเดือน"],
    ["User owner: took the right to see pay (nobody had it)", "ผู้ใช้ owner: รับสิทธิ์ดูเงินเดือน (ยังไม่มีใครมี)"],
    ["EMP-2026-0001: added as OWNER", "EMP-2026-0001: เพิ่มเป็นเจ้าของ"],
    ["EMP-2026-0001: changed bank_name, end_date", "EMP-2026-0001: แก้ ธนาคาร, วันทำงานวันสุดท้าย"],
    ["EMP-2026-0001: new rate from 2027-01", "EMP-2026-0001: อัตราใหม่ เริ่ม มกราคม 2570"],
    ["draft #3 (2027-01): 1 people", "ฉบับร่าง #3 (มกราคม 2570): 1 คน"],
    ["PAY-2027-0001 (2027-01): paid on 2027-01-29, TRANSFER", "PAY-2027-0001 (มกราคม 2570): จ่ายเมื่อ 29 ม.ค. 2570 (โอน)"],
    ["PAY-2027-0001 (2027-01): Reason: โอนผิด", "PAY-2027-0001 (มกราคม 2570): เหตุผล: โอนผิด"],
    ["EMP-2026-0002: changed sso_insured, tax_allowances", "EMP-2026-0002: แก้ การประกันสังคม, ค่าลดหย่อนภาษี"],
    ["SSO from 2027-01: added; to be checked", "อัตราประกันสังคมที่เริ่ม มกราคม 2570: เพิ่มใหม่ รอตรวจ"],
    ["TAX from 2026-01: checked by สมหญิง", "อัตราภาษีที่เริ่ม มกราคม 2569: ตรวจแล้วโดย สมหญิง"],
    ["PND1 2026-10: sent in on 2026-12-30", "ภ.ง.ด.1 ตุลาคม 2569: ยื่นแล้วเมื่อ 30 ธ.ค. 2569"],
    ["CERT 2026 EMP-2026-0002: no longer marked as sent in", "50 ทวิ ปี 2569 EMP-2026-0002: ยกเลิกที่บันทึกไว้"],
    ["Sign-in refused from 10.0.0.5: wrong password", "เข้าระบบไม่ผ่าน จาก 10.0.0.5: รหัสผ่านผิด"],
  ])("puts %j into Thai", (text, thai) => {
    expect(th(text)).toBe(thai);
  });

  it("keeps what a person typed", () => {
    expect(th("INV-2026-0072: VOID. Reason: Total wrong; see 2nd copy")).toBe("INV-2026-0072: VOID · เหตุผล: Total wrong; see 2nd copy");
    expect(th("Create Product: BOX - Box: large -> small")).toBe("สร้างสินค้า BOX - Box: large -> small");
  });

  it("shows a sentence it does not know as sent", () => {
    expect(th("Something new happened")).toBe("Something new happened");
    expect(th("")).toBe("");
  });

  it("changes nothing but long receipt numbers in English", () => {
    expect(auditDetailText("Confirm PO-000047: DRAFT -> CONFIRMED", "en")).toBe("Confirm PO-000047: DRAFT -> CONFIRMED");
    expect(auditDetailText("Receive PO-000047; POR-288d6507d6ac41d6b4b79da9b64e5d7e; status=RECEIVED", "en")).toBe("Receive PO-000047; POR-288D6507; status=RECEIVED");
  });
});
