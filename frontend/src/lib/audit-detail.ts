import { formatDisplayDate } from "@/lib/business-date";
import { formatMonthTitle } from "@/lib/date-text";

/**
 * The detail line of a history entry, in Thai.
 *
 * The backend writes it in English when the action happens (`AuditLog.description`)
 * and never changes it, so it is put into Thai when it is shown; that also covers
 * every old entry. Each rule matches one whole sentence the backend writes. What a
 * person typed (names, reasons) is passed through as it is, and a sentence no rule
 * knows is shown as sent. Status and reason codes are translated by the caller.
 */

const FIELD: Record<string, string> = {
  account_type: "ประเภทบัญชี", address: "ที่อยู่", address_en: "ที่อยู่ (อังกฤษ)", address_th: "ที่อยู่ (ไทย)", brand: "ยี่ห้อ", barcode: "บาร์โค้ด",
  branch_code: "รหัสสาขา", category_id: "หมวดหมู่", code: "รหัส", default_credit_days: "เครดิต (วัน)", email: "อีเมล", event_types: "เหตุการณ์ที่ส่ง",
  is_active: "เปิดใช้งาน", is_group: "เป็นหัวข้อ", is_money: "เป็นบัญชีเงิน", legal_name_en: "ชื่อบริษัท (อังกฤษ)", legal_name_th: "ชื่อบริษัท (ไทย)",
  location_code: "รหัสตำแหน่ง", location_name: "ชื่อตำแหน่ง", name: "ชื่อ", name_en: "ชื่ออังกฤษ", name_th: "ชื่อไทย", parent_id: "หัวข้อที่อยู่",
  phone: "โทรศัพท์", price: "ราคา", prices_include_vat: "ราคารวม VAT", promptpay_id: "พร้อมเพย์", sku: "SKU", stock: "คงเหลือ", stock_qty: "คงเหลือ",
  tax_id: "เลขผู้เสียภาษี", unit: "หน่วยนับ", url: "ที่อยู่ปลายทาง", vat_rate: "อัตรา VAT", vat_registered: "จด VAT", warehouse_code: "รหัสคลัง",
  warehouse_name: "ชื่อคลัง", website: "เว็บไซต์",
  kind: "เจ้าของหรือลูกจ้าง", title: "คำนำหน้า", first_name: "ชื่อ", last_name: "นามสกุล", nickname: "ชื่อเล่น", national_id: "เลขบัตรประชาชน", position: "ตำแหน่ง",
  start_date: "วันเริ่มงาน", end_date: "วันทำงานวันสุดท้าย", bank_name: "ธนาคาร", bank_account_no: "เลขบัญชี", user_id: "ผู้ใช้ในระบบ", sso_insured: "การประกันสังคม", tax_allowances: "ค่าลดหย่อนภาษี", notes: "หมายเหตุ",
};
const field = (name: string) => FIELD[name.trim()] ?? name.trim();
const fields = (list: string) => list.split(",").map(field).join(", ");
const value = (v: string) => ({ None: "ว่าง", True: "ใช่", False: "ไม่ใช่", none: "ไม่มี" })[v] ?? v;
/** "price=10.00, unit=None" → "ราคา 10.00, หน่วยนับ ว่าง" */
const pairs = (text: string) => text.replace(/(^|, )([a-z_]+)=([^,]*)/g, (_, sep: string, k: string, v: string) => `${sep}${field(k)} ${value(v)}`);
/** "name: A -> B; is_active: True -> False" */
const changes = (text: string) =>
  text.split("; ").map((c) => c.replace(/^([a-z_]+): (.*) -> (.*)$/, (_, k: string, a: string, b: string) => `${field(k)} ${value(a)} → ${value(b)}`)).join(", ");
/** "1 ลัง = 12 ขวด at 100.00 [8850001]" → "1 ลัง = 12 ขวด ราคา 100.00 บาร์โค้ด 8850001" */
const packs = (text: string) => value(text.replace(/ at (\d+\.\d\d)(?=,| \[|$)/g, " ราคา $1").replace(/ \[([^\]]+)\]/g, " บาร์โค้ด $1"));
const label = (text: string) => text.replace(/^draft #/, "ฉบับร่าง #");
/** SRR-84f3713555944f2b8866121b492708bc → SRR-84F37135, as on every other page */
const receipt = (text: string) => text.replace(/\b([A-Z]{3})-([0-9a-f]{8})[0-9a-f]{24}\b/g, (_, p: string, h: string) => `${p}-${h.toUpperCase()}`);

/** "2027-01" → "มกราคม 2570" */
const monthName = (month: string) => formatMonthTitle(Number(month.slice(0, 4)), Number(month.slice(5)), "th");

const NOUN: Record<string, string> = {
  Product: "สินค้า", Category: "หมวดหมู่", Unit: "หน่วยนับ", Brand: "ยี่ห้อ", warehouse: "คลัง", location: "ตำแหน่งเก็บ",
  products: "สินค้า", customers: "ลูกค้า", suppliers: "ผู้จำหน่าย", "opening stock": "ยอดยกมา",
};
const VERB: Record<string, string> = { Create: "สร้าง", Update: "แก้ไข", Delete: "ลบ", "Soft Delete": "ปิดใช้งาน", Restore: "เปิดใช้งาน", Confirm: "ยืนยัน", Cancel: "ยกเลิก" };
const ORDER_DETAIL: Record<string, string> = {
  "Customer PO": "เลข PO ลูกค้า", "Promised date": "วันนัดส่ง", Notes: "หมายเหตุ", Carrier: "ขนส่ง", Tracking: "เลขพัสดุ",
};
/** "Carrier: none -> Flash; Notes" */
const orderDetails = (text: string) =>
  text.split("; ").map((c) => c.replace(/^([A-Z][A-Za-z ]+?)(?:: (.*) -> (.*))?$/, (_, k: string, a?: string, b?: string) => `${ORDER_DETAIL[k] ?? k}${a && b ? ` ${value(a)} → ${value(b)}` : ""}`)).join(", ");
const METHOD: Record<string, string> = { CASH: "เงินสด", TRANSFER: "โอน", CHEQUE: "เช็ค", OTHER: "อื่น ๆ" };
/** "700.00 on 2026-12-23, TRANSFER" → "700.00 เมื่อ 23 ธ.ค. 2569 (โอน)" */
const paid = (text: string) => value(text.replace(/^(\S+) on (\S+), (\w+)$/, (_, amount: string, day: string, how: string) => `${amount} เมื่อ ${formatDisplayDate(day, "th")} (${METHOD[how] ?? how})`));
const USER_CHANGE: Record<string, string> = {
  activated: "เปิดใช้งาน", deactivated: "ปิดใช้งาน", "may see pay": "ให้เห็นเงินเดือน", "may no longer see pay": "เลิกให้เห็นเงินเดือน",
};

type Rule = [pattern: RegExp, thai: (...groups: string[]) => string];

/** Whole sentences, the most specific first. */
const RULES: Rule[] = [
  // products and master data
  [/^Update Product: (.+?)\. (?:Before|Old)[^:]*: (.*)$/s, (name, old) => `แก้ไขสินค้า ${name} เดิม ${pairs(old)}`],
  [/^(Create|Update|Delete|Soft Delete|Restore) (Product|Category|Unit|Brand): (.*)$/s, (verb, noun, name) => `${VERB[verb]}${NOUN[noun]} ${verb === "Update" ? name.replace(" -> ", " → ") : name}`],
  [/^Create (warehouse|location) (.*)$/s, (noun, name) => `เพิ่ม${NOUN[noun]} ${name}`],
  [/^Update (warehouse|location) (\S+?): (.*)$/s, (noun, code, what) => `แก้ไข${NOUN[noun]} ${code}: ${changes(what)}`],
  [/^Units of (\S+): (.*) -> (.*)$/s, (sku, before, after) => `ลังและแพ็กของ ${sku}: ${packs(before)} → ${packs(after)}`],
  [/^Upload image for (.*)$/s, (name) => `อัปโหลดรูปของ ${name}`],
  [/^(\S+): imported (\d+) ([a-z ]+) row\(s\) from Excel; file sha256 \w+$/, (ref, n, kind) => `${ref}: นำเข้า${NOUN[kind] ?? kind} ${n} แถวจากไฟล์ Excel`],
  // stock
  [/^(?:(\S+) row (\d+): )?Product (\d+)(?: ([^;]+))?;(?: lot ([^;]+);)? ([+-])(\S+) (?:into|from) ([^;]+)(?:; lot ([^;]+))?(?:; unit cost ([^;]+))?(?:; actor_id=\w+)?$/,
    (ref, row, id, sku, lot, sign, qty, place, lot2, cost) =>
      [
        `${ref ? `${ref} แถว ${row}: ` : ""}สินค้า ${sku || `#${id}`}`,
        `${sign === "+" ? "เข้า" : "ออก"} ${qty} ที่ ${place}`,
        lot || lot2 ? `ล็อต ${lot || lot2}` : "",
        cost ? `ต้นทุนต่อหน่วย ${cost}` : "",
      ].filter(Boolean).join(" · ")],
  [/^Product (\d+); actor_id=\w+; (?:batch=(\w+); )?before=(\S+); after=(\S+); reason=(.*)$/s, (id, lot, before, after, reason) =>
    `สินค้า #${id}${lot ? ` ล็อต #${lot}` : ""} จาก ${before} เป็น ${after} เหตุผล ${value(reason)}`],
  [/^Product (\d+); observed=(\S+); requested=(\S+); reason=(.*)$/s, (id, observed, requested, reason) => `สินค้า #${id} ยอดในระบบ ${observed} ขอปรับเป็น ${requested} เหตุผล ${reason}`],
  [/^stock_transaction_id=\w+$/, () => ""],
  [/^([a-z_]+): before=(\S+); derived=(\S+); source=StockBalance; no balance reconciliation$/, (_name, before, after) => `ยอดรวมของสินค้า จาก ${before} เป็น ${after} ตามยอดในคลัง`],
  [/^Allocation \d+; (increment|decrement) (\S+); (?:picked|packed)_quantity=(\S+)$/, (way, qty, total) => (way === "increment" ? `เพิ่ม ${qty} รวมเป็น ${total}` : `ลด ${qty} เหลือ ${total}`)],
  // orders
  [/^Create (PO-\S+) with (\d+) item\(s\)$/, (po, n) => `สร้าง ${po} มี ${n} รายการ`],
  [/^(Confirm|Cancel) (PO-\S+?)(?:: DRAFT -> CONFIRMED)?$/, (verb, po) => `${VERB[verb]} ${po}`],
  [/^Receive (PO-\S+); (\S+); status=(\S+)$/, (po, ref, status) => `รับสินค้า ${po} ใบรับ ${ref} สถานะ ${status}`],
  [/^Return items from (\S+); Receipt: (\S+)$/, (so, ref) => `รับคืนจาก ${so} ใบรับคืน ${ref}`],
  [/^Was held by (.+?)\.?$/, (who) => `เดิม ${who === "nobody" ? "ไม่มีคนถือ" : `${who} ถืออยู่`}`],
  [/^All quantities taken as picked and packed\.$/, () => "ถือว่าหยิบและแพ็กครบทุกรายการ"],
  [/^Ship-to changed\.$/, () => "เปลี่ยนที่อยู่จัดส่ง"],
  [/^Paid: (.+) -> (.+)$/, (before, after) => `จ่ายแล้ว ${paid(before)} → ${paid(after)}`],
  [/^Lines (\d+); total (\S+) -> (\S+)$/, (n, before, after) => `${n} รายการ ยอดรวม ${before} → ${after}`],
  [/^((?:Customer PO|Promised date|Notes|Carrier|Tracking)\b.*)$/s, (what) => `แก้ ${orderDetails(what)}`],
  // sales and purchase documents
  [/^Draft deleted$/, () => "ลบฉบับร่าง"],
  [/^Reason: (.*)$/s, (why) => `เหตุผล: ${why}`],
  [/^Total (\S+?)(?:; due (\S+))?$/, (total, due) => `ยอดรวม ${total}${due ? ` ครบกำหนด ${due}` : ""}`],
  [/^Supplier (.*); total (\S+)$/s, (name, total) => `ผู้จำหน่าย ${name} ยอดรวม ${total}`],
  [/^Invoice (\S+), total (\S+)$/, (no, total) => `ใบแจ้งหนี้ ${no} ยอดรวม ${total}`],
  [/^For invoice (\S+)$/, (no) => `ของใบแจ้งหนี้ ${no}`],
  [/^From sales order (\S+)$/, (no) => `จากใบสั่งขาย ${no}`],
  [/^From chat order (\d+)$/, (id) => `จากออเดอร์เข้า #${id}`],
  [/^Chat order (\d+) from (.*)$/s, (id, who) => `ออเดอร์เข้า #${id} จาก ${who}`],
  [/^API key (.*) \(\.\.\.(\S+)\)$/s, (name, tail) => `กุญแจ ${name} (ลงท้าย ${tail})`],
  [/^From quotation (\S+)$/, (no) => `จากใบเสนอราคา ${no}`],
  [/^Sales order (\S+)$/, (no) => `ใบสั่งขาย ${no}`],
  [/^Services only, no sales order$/, () => "ค่าบริการอย่างเดียว ไม่มีใบสั่งขาย"],
  [/^Revision of (\S+)$/, (no) => `แก้ไขจาก ${no}`],
  [/^Revised as draft #(\d+)$/, (id) => `แก้ไขเป็นฉบับร่าง #${id}`],
  [/^Received (\S+), WHT (\S+); invoices (.*)$/s, (total, wht, no) => `รับเงิน ${total} หัก ณ ที่จ่าย ${wht} ใบแจ้งหนี้ ${no}`],
  [/^Paid (\S+), WHT (\S+); bills (.*)$/s, (total, wht, no) => `จ่ายเงิน ${total} หัก ณ ที่จ่าย ${wht} บิล ${no}`],
  [/^(\d+) invoices$/, (n) => `ใบแจ้งหนี้ ${n} ใบ`],
  [/^(\d+) attached file\(s\) removed with it$/, (n) => `ลบไฟล์แนบ ${n} ไฟล์ไปด้วย`],
  [/^(.+?): (attached|removed) (.*) \((\d+) bytes, sha256 \w+\)(?:, slip (.*))?$/s, (no, done, file, _bytes, slip) =>
    `${label(no)}: ${done === "attached" ? "แนบไฟล์" : "ลบไฟล์"} ${file}${slip ? ` สลิป ${slip}` : ""}`],
  // employees and pay runs
  [/^(EMP-\S+): added as (OWNER|EMPLOYEE)$/, (no, kind) => `${no}: เพิ่มเป็น${kind === "OWNER" ? "เจ้าของ" : "ลูกจ้าง"}`],
  [/^(EMP-\S+): changed ([a-z_, ]+)$/, (no, names) => `${no}: แก้ ${fields(names)}`],
  [/^(EMP-\S+): removed$/, (no) => `${no}: ลบออกจากทะเบียน`],
  [/^(EMP-\S+): (new rate|corrected the rate|removed the rate) from (\d{4}-\d\d)$/, (no, what, month) =>
    `${no}: ${({ "new rate": "อัตราใหม่", "corrected the rate": "แก้อัตรา", "removed the rate": "ลบอัตรา" })[what]} เริ่ม ${monthName(month)}`],
  [/^(PAY-\S+|draft #\d+) \((\d{4}-\d\d)\): (.*)$/s, (no, month, what) => `${label(no)} (${monthName(month)}): ${thai(what)}`],
  [/^(SSO|TAX) from (\d{4}-\d\d): (.*)$/, (kind, month, what) =>
    `อัตรา${kind === "SSO" ? "ประกันสังคม" : "ภาษี"}ที่เริ่ม ${monthName(month)}: ${what
      .replace(/^checked by (.*)$/, "ตรวจแล้วโดย $1").replace("corrected; to be checked", "แก้ไข รอตรวจ").replace("added; to be checked", "เพิ่มใหม่ รอตรวจ").replace(/^removed$/, "ลบ")}`],
  [/^(PND1|SSO|PND1A|CERT) (\d{4})(-\d\d)?(?: (EMP-\S+))?: (?:sent in on (\S+)|no longer marked as sent in)$/, (form, year, month, no, day) =>
    `${({ PND1: "ภ.ง.ด.1", SSO: "สปส. 1-10", PND1A: "ภ.ง.ด.1ก", CERT: "50 ทวิ" })[form]} ${month ? monthName(year + month) : `ปี ${Number(year) + 543}`}${no ? ` ${no}` : ""}: ${
      day ? `${form === "CERT" ? "ให้แล้ว" : "ยื่นแล้ว"}เมื่อ ${day}` : "ยกเลิกที่บันทึกไว้"}`],
  [/^(\d+) people$/, (n) => `${n} คน`],
  [/^draft removed$/, () => "ลบฉบับร่าง"],
  [/^back to draft$/, () => "ดึงกลับมาแก้"],
  [/^paid on (\S+), (\w+)$/, (day, how) => `จ่ายเมื่อ ${day} (${METHOD[how] ?? how})`],
  [/^User (\S+): took the right to see pay \(nobody had it\)$/, (name) => `ผู้ใช้ ${name}: รับสิทธิ์ดูเงินเดือน (ยังไม่มีใครมี)`],
  // money and ledger
  [/^(.*) \(…(\S*)\), (on|off)$/s, (name, tail, on) => `${name} (…${tail}) ${on === "on" ? "เปิดใช้งาน" : "ปิดใช้งาน"}`],
  [/^(.*): (\d+) new, (\d+) known, (\S+) to (\S+), (.*)$/s, (name, fresh, known, from, to, file) => `${name}: รายการใหม่ ${fresh} มีอยู่แล้ว ${known} ช่วง ${from} ถึง ${to} ไฟล์ ${file}`],
  [/^(.*): (\d+) transactions removed, (.*)$/s, (name, n, file) => `${name}: ลบ ${n} รายการของไฟล์ ${file}`],
  [/^(\d{4}-\d\d-\d\d [+-]?\S+): matched( automatically)? ?with (.*)$/s, (what, auto, no) => `${what}: ${auto ? "ระบบ" : ""}จับคู่กับ ${no}${auto ? " ให้เอง" : ""}`],
  [/^(\d{4}-\d\d-\d\d [+-]?\S+): no document needed: (.*)$/s, (what, why) => `${what}: ไม่ต้องมีเอกสาร เหตุผล ${why}`],
  [/^(\d{4}-\d\d-\d\d [+-]?\S+): (.*) no longer counts$/s, (what, no) => `${what}: ${no} ใช้ไม่ได้แล้ว จึงเปิดรายการใหม่`],
  [/^(\d{4}-\d\d-\d\d [+-]?\S+): undone, was \S+$/, (what) => `${what}: ยกเลิกการจับคู่`],
  [/^(JV-\S+) dated (\S+), (\d+) lines, total ([\d.,-]+)(?:; replaces (\S+))?$/, (no, day, n, total, old) => `${no} วันที่ ${day} ${n} บรรทัด ยอดรวม ${total}${old ? ` แทน ${old}` : ""}`],
  [/^(JV-\S+) dated (\S+), total (\S+): (.*)$/s, (no, day, total, what) => `${no} วันที่ ${day} ยอดรวม ${total}: ${what}`],
  [/^(JV-\S+) dated ([\d-]+)\. (.*)$/s, (no, day, what) => `${no} วันที่ ${day} ${what}`],
  [/^(JV-\S+), by (JV-\S+)$/, (no, by) => `${no} กลับรายการด้วย ${by}`],
  [/^(.*): (\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d), (\d+) periods$/s, (name, from, to, n) => `${name}: ${from} ถึง ${to} ${n} งวด`],
  [/^(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d), (\d+) periods(.*)$/s, (from, to, n, note) => `${from} ถึง ${to} ${n} งวด${note.replace(/^[.:;] (?:Reason: )?/, " เหตุผล: ")}`],
  [/^Template \w+: (\d+) accounts$/, (n) => `ผังบัญชีสำเร็จรูป ${n} บัญชี`],
  [/^Suggested everyday entries: (\d+)$/, (n) => `เพิ่มรายการประจำวันที่แนะนำ ${n} รายการ`],
  [/^(.*) -> (.*)\. Changed ([a-z_, ]+)$/s, (before, after, names) => `${before} → ${after} แก้ ${fields(names)}`],
  [/^Defaults: (.*)$/s, (list) => `ค่าเริ่มต้น: ${list}`],
  [/^Posting (on|off), from (\S+)$/, (on, from) => `ลงบัญชีอัตโนมัติ: ${on === "on" ? "เปิด" : "ปิด"}${from === "-" ? "" : ` ตั้งแต่ ${from}`}`],
  [/^Post documents the ledger has not caught up with$/, () => "ลงบัญชีเอกสารที่ค้างอยู่"],
  [/^[A-Z_]+ (.*): (\d{4}-\d\d-\d\d) -> (\d{4}-\d\d-\d\d)$/s, (what, from, to) => `${what}: ย้ายวันที่ลงบัญชี ${from} → ${to}`],
  [/^(IN|OUT) (.*?) -> (.*)$/s, (way, name, account) => `${way === "IN" ? "เงินเข้า" : "เงินออก"} ${name.replace(" -> ", " → ")} → ${account.replace(/; now (IN|OUT) /, " เปลี่ยนเป็น ").replace(" -> ", " → ")}`],
  // company, users, sign-in
  [/^PromptPay (\S+) -> (\S+); (.*)$/s, (from, to, rest) => `พร้อมเพย์ ${value(from)} → ${value(to)} · ${thai(rest)}`],
  [/^Changed: (.*)$/, (names) => `แก้ ${fields(names)}`],
  [/^No field changed$/, () => "ไม่มีข้อมูลเปลี่ยน"],
  [/^PNG (\d+x\d+), \d+ bytes, sha256 \w+$/, (size) => `รูปขนาด ${size}`],
  [/^Removed PNG (\d+x\d+)$/, (size) => `ลบรูปขนาด ${size}`],
  [/^Created user (\S+) with role (\w+)(; must choose a new password at first sign-in)?$/, (name, role, must) => `สร้างผู้ใช้ ${name} สิทธิ์ ${role}${must ? " ต้องตั้งรหัสผ่านใหม่เมื่อเข้าครั้งแรก" : ""}`],
  [/^User (\S+): (.*?)(; sessions ended)?$/, (name, what, ended) =>
    `ผู้ใช้ ${name}: ${what.split(", ").map((c) => USER_CHANGE[c] ?? c.replace(/^role (\S+) -> (\S+)$/, "เปลี่ยนสิทธิ์ $1 → $2")).join(", ")}${ended ? " ออกจากระบบทุกเครื่องแล้ว" : ""}`],
  [/^Password of (\S+) reset by an admin; sessions ended(; must choose a new password at next sign-in)?$/, (name, must) =>
    `Admin ตั้งรหัสผ่านใหม่ให้ ${name} ออกจากระบบทุกเครื่องแล้ว${must ? " ต้องตั้งรหัสผ่านใหม่เมื่อเข้าครั้งหน้า" : ""}`],
  [/^Password changed by its owner; other sessions ended$/, () => "เจ้าของบัญชีเปลี่ยนรหัสผ่านเอง เครื่องอื่นออกจากระบบแล้ว"],
  [/^Sign-in refused from (\S+): (wrong password|account is inactive)$/, (ip, why) => `เข้าระบบไม่ผ่าน จาก ${ip}: ${why === "wrong password" ? "รหัสผ่านผิด" : "บัญชีถูกปิดใช้งาน"}`],
  [/^Too many failed sign-ins: new addresses must wait$/, () => "ใส่รหัสผิดหลายครั้ง เครื่องที่ไม่เคยเข้าต้องรอก่อน"],
  // e-mail, LINE, webhooks
  [/^Queued (\S+) to (\d+) recipient\(s\) \(outbox message \w+\)$/, (no, n) => `เตรียมส่ง ${no} ถึงผู้รับ ${n} คน`],
  [/^Queued a test email$/, () => "เตรียมส่งอีเมลทดสอบ"],
  [/^Queued (\S+) to LINE \(outbox message \w+, link #\w+\)$/, (no) => `เตรียมส่ง ${no} ทาง LINE`],
  [/^Queued test message \w+$/, () => "เตรียมส่งข้อความทดสอบ"],
  [/^Made a LINE link code \(#\d+\) for customer (\d+)$/, (id) => `ออกรหัสผูก LINE ให้ลูกค้า #${id}`],
  [/^Removed the LINE link of customer (\d+) \(was .*\)$/s, (id) => `ยกเลิกการผูก LINE ของลูกค้า #${id}`],
  [/^Customer (\d+) linked to LINE with code #\d+$/, (id) => `ลูกค้า #${id} ผูก LINE แล้ว`],
  [/^Cancelled the document link #(\d+) \(.*\)$/, (id) => `ยกเลิกลิงก์เอกสาร #${id}`],
  [/^Secret version (\d+)$/, (n) => `รหัสลับชุดที่ ${n}`],
  [/^Changed ([a-z_, ]+)(?:; cancelled (\d+) queued)?$/, (names, n) => `แก้ ${fields(names)}${n ? ` ยกเลิกข้อความที่รอส่ง ${n} ข้อความ` : ""}`],
  [/^(\S+) was (\w+)$/, (event, status) => `${event} เดิม ${status}`],
  // "<number>: <status>[ -> <status>]. <one of the sentences above>"
  [/^([^:]+): (?:([A-Z_]+) )?-> ([A-Z_]+)[.;]? ?(.*)$/s, (no, from, to, rest) => withDetail(`${label(no)}: ${from && from !== to ? `${from} → ${to}` : to}`, rest)],
  [/^([^:]+): ([A-Z_]{4,})(?:[.;] ?(.*))?$/s, (no, status, rest) => withDetail(`${label(no)}: ${status}`, rest)],
];

function withDetail(head: string, rest: string): string {
  const detail = thai(rest);
  return detail ? `${head} · ${detail}` : head;
}

function thai(text: string): string {
  const sentence = text.trim();
  for (const [pattern, build] of RULES) {
    const m = pattern.exec(sentence);
    if (m) return build(...m.slice(1).map((g) => g ?? ""));
  }
  return sentence;
}

export function auditDetailText(text: string, locale: "th" | "en"): string {
  if (locale !== "th") return receipt(text);
  return receipt(thai(text)).replace(/(?<![\w-])\d{4}-\d\d-\d\d(?![\w-])/g, (day) => formatDisplayDate(day, "th"));
}
