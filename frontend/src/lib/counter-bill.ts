import { z } from "zod";

import { counterProductSchema, type CounterProduct, type RefundLine } from "@/lib/api/schemas/counter-sales";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { plainNumber, toBase } from "@/lib/api/schemas/units";
import {
  compareDecimals,
  divideDecimals,
  isDecimalString,
  isZero,
  multiplyDecimals,
  roundHalfUp,
  shareOf,
  subtractDecimals,
  sumDecimals,
  type DecimalString,
} from "@/lib/decimal";

/**
 * The bill on the counter screen. Its numbers are only for showing: the server
 * has the prices, adds up by itself and refuses the sale when the two totals differ.
 */

/** What is taken off, as it was typed: baht, or a percentage that follows the amount. */
const discountSchema = z.object({ kind: z.enum(["BAHT", "PERCENT"]), value: z.string() });
export type Discount = z.infer<typeof discountSchema>;

const lineSchema = z.object({
  product: counterProductSchema,
  /** null: the unit the stock is counted in */
  unit_id: z.number().nullable(),
  /** as typed, in the unit of the line */
  count: z.string(),
  discount: discountSchema.optional(),
  /** the product is no longer sold */
  gone: z.boolean().optional(),
});
export type BillLine = z.infer<typeof lineSchema>;

export const billSchema = z.object({
  /** one id for the whole life of a bill: the server never sells the same one twice */
  id: z.string(),
  lines: z.array(lineSchema),
  /** the line touched last */
  last: z.string().nullable(),
  customer: z.object({ id: z.number(), name: z.string() }).nullable(),
  /** taken off the whole bill, after the lines */
  discount: discountSchema.optional(),
  /** an admin's yes to discounts of up to this much: good for this bill and a few minutes */
  approval: z.object({ note: z.string(), by: z.string(), amount: z.string() }).optional(),
  method: z.enum(["CASH", "TRANSFER"]),
  /** what the customer handed over, as typed */
  cash: z.string(),
  /** it was sent and no answer came: it may be sold already, so only sending it again is left */
  unsure: z.boolean(),
  /** when it was put aside, "11:42" */
  parked_at: z.string().optional(),
});
export type Bill = z.infer<typeof billSchema>;

export const newBill = (id = newClientRequestId()): Bill => ({
  id,
  lines: [],
  last: null,
  customer: null,
  method: "CASH",
  cash: "",
  unsure: false,
});

/* ------------------------------------------------------------ lines */

export const lineKey = (line: Pick<BillLine, "unit_id"> & { product: { id: number } }) => `${line.product.id}:${line.unit_id ?? 0}`;

/** The units a product is sold in, the one the stock is counted in first. */
export const unitsOf = (product: CounterProduct) => [
  { unit_id: null, unit_name: product.unit_name ?? "", factor: "1", price: product.price },
  ...product.units,
];
/** The unit of a line; undefined when the product no longer has it. */
export const unitOf = (line: BillLine) => unitsOf(line.product).find((u) => u.unit_id === line.unit_id);

const isCount = (count: string) => isDecimalString(count.trim()) && compareDecimals(count.trim(), "0") > 0;

/** The count in the unit of the stock; null when it is no count (yet). */
export function baseOf(line: BillLine): DecimalString | null {
  const unit = unitOf(line);
  return unit && isCount(line.count) ? toBase(line.count, unit.factor) : null;
}

/** What the line costs before its discount; null when that can't be said. */
export function lineGross(line: BillLine): DecimalString | null {
  const unit = unitOf(line);
  if (line.gone || !unit?.price || baseOf(line) === null) return null;
  return roundHalfUp(multiplyDecimals(line.count.trim(), unit.price), 2);
}

/** A discount in baht. */
export function discountOf(discount: Discount | undefined, amount: DecimalString): DecimalString {
  if (!discount) return "0.00";
  return discount.kind === "BAHT" ? sumDecimals([discount.value], 2) : shareOf(amount, discount.value, "100");
}

/** What the customer pays for the line; null when that can't be said, or the discount is more than the price. */
export function lineAmount(line: BillLine): DecimalString | null {
  const gross = lineGross(line);
  if (gross === null) return null;
  const amount = subtractDecimals(gross, discountOf(line.discount, gross), 2);
  return compareDecimals(amount, "0") < 0 ? null : amount;
}

export type LineTrouble = "gone" | "unit" | "price" | "count" | "discount" | "stock";

/** What is wrong with a line. "stock" is a warning (the server decides), the others stop the sale. */
export function lineTrouble(bill: Bill, line: BillLine): LineTrouble | null {
  if (line.gone) return "gone";
  const unit = unitOf(line);
  if (!unit) return "unit";
  if (!unit.price) return "price";
  if (baseOf(line) === null) return "count";
  if (lineAmount(line) === null) return "discount";
  const wanted = bill.lines.filter((l) => l.product.id === line.product.id).map((l) => baseOf(l) ?? "0");
  return compareDecimals(sumDecimals(wanted), line.product.available) > 0 ? "stock" : null;
}

/* ------------------------------------------------------------ changing it */

/** Money handed over belongs to one total: any change of the goods asks for it again. */
const withLines = (bill: Bill, lines: BillLine[], last: string | null = null): Bill => ({ ...bill, lines, last, cash: "" });

const addCounts = (a: string, b: string) => plainNumber(sumDecimals([isCount(a) ? a.trim() : "0", b]));

/** One more of it, on top of the list. The other lines of the product get its newest price as well. */
export function addProduct(bill: Bill, product: CounterProduct, unit_id: number | null): Bill {
  const key = lineKey({ product, unit_id });
  const before = bill.lines.find((l) => lineKey(l) === key);
  const line: BillLine = { product, unit_id, count: before ? addCounts(before.count, "1") : "1", discount: before?.discount };
  const others = bill.lines.filter((l) => l !== before).map((l) => (l.product.id === product.id ? { ...l, product, gone: false } : l));
  return withLines(bill, [line, ...others], key);
}

export const setCount = (bill: Bill, key: string, count: string): Bill =>
  withLines(bill, bill.lines.map((l) => (lineKey(l) === key ? { ...l, count } : l)), key);

/** One more or one fewer; at nothing the line goes. */
export function step(bill: Bill, key: string, by: 1 | -1): Bill {
  const line = bill.lines.find((l) => lineKey(l) === key);
  if (!line) return bill;
  if (by === 1) return setCount(bill, key, addCounts(line.count, "1"));
  const left = subtractDecimals(isCount(line.count) ? line.count.trim() : "0", "1");
  return compareDecimals(left, "0") > 0 ? setCount(bill, key, plainNumber(left)) : removeLine(bill, key);
}

export const removeLine = (bill: Bill, key: string): Bill => withLines(bill, bill.lines.filter((l) => lineKey(l) !== key));

/** Another unit, the same count. A line of that unit that is there already takes it in. */
export function changeUnit(bill: Bill, key: string, unit_id: number | null): Bill {
  const line = bill.lines.find((l) => lineKey(l) === key);
  if (!line || line.unit_id === unit_id) return bill;
  const next = lineKey({ ...line, unit_id });
  const there = bill.lines.find((l) => lineKey(l) === next);
  const count = there ? addCounts(there.count, isCount(line.count) ? line.count.trim() : "0") : line.count;
  const discount = line.discount ?? there?.discount;
  return withLines(bill, bill.lines.filter((l) => l !== there).map((l) => (l === line ? { ...l, unit_id, count, discount } : l)), next);
}

/** Take something off one line, or off the whole bill (no key); nothing: as it was. */
export function setDiscount(bill: Bill, key: string | null, discount: Discount | undefined): Bill {
  if (key === null) return { ...bill, discount, cash: "" };
  return withLines(bill, bill.lines.map((l) => (lineKey(l) === key ? { ...l, discount } : l)), key);
}

/** The products as the server has them now: new prices and units, and what is no longer sold. */
export function refreshed(bill: Bill, products: CounterProduct[]): Bill {
  const now = new Map(products.map((p) => [p.id, p]));
  const before = billTotal(bill);
  const lines = bill.lines.map((l) => {
    const product = now.get(l.product.id);
    return product ? { ...l, product, gone: false } : { ...l, gone: true };
  });
  const next = { ...bill, lines };
  return billTotal(next) === before ? next : { ...next, cash: "" };
}

/* ------------------------------------------------------------ money */

/** The goods after the discounts of their lines: what a discount on the whole bill is taken from. Null while a line is not right. */
export function goodsTotal(bill: Bill): DecimalString | null {
  const amounts = bill.lines.map(lineAmount);
  return !amounts.length || amounts.some((a) => a === null) ? null : sumDecimals(amounts as string[], 2);
}

/** What the customer pays; null while a line is not right, or nothing would be left to pay. */
export function billTotal(bill: Bill): DecimalString | null {
  const goods = goodsTotal(bill);
  if (goods === null) return null;
  const total = subtractDecimals(goods, discountOf(bill.discount, goods), 2);
  return compareDecimals(total, "0") > 0 ? total : null;
}

/** Everything taken off, on the lines and on the bill. */
export function discountTotal(bill: Bill): DecimalString {
  const lines = bill.lines.map((l) => discountOf(l.discount, lineGross(l) ?? "0"));
  return sumDecimals([...lines, discountOf(bill.discount, goodsTotal(bill) ?? "0")], 2);
}

/** What a cashier may take off this bill alone, as counter_approval.cashier_allowance has it. */
export function allowanceOf(bill: Bill, percent: DecimalString): DecimalString {
  const gross = bill.lines.map((l) => lineGross(l) ?? "0");
  const whole = shareOf(sumDecimals(gross, 2), percent, "100");
  const byLine = sumDecimals(gross.map((g) => shareOf(g, percent, "100")), 2);
  return compareDecimals(whole, byLine) > 0 ? whole : byLine;
}

/** Whether an admin has to say yes first. `percent`: what a cashier gives alone; null for an admin, who asks nobody. */
export function needsApproval(bill: Bill, percent: DecimalString | null): boolean {
  if (percent === null) return false;
  const discount = discountTotal(bill);
  if (compareDecimals(discount, allowanceOf(bill, percent)) <= 0) return false;
  return !bill.approval || compareDecimals(discount, bill.approval.amount) > 0;
}

/** The VAT inside a price that includes it. */
export const vatInside = (total: DecimalString, rate: DecimalString): DecimalString =>
  subtractDecimals(total, divideDecimals(multiplyDecimals(total, "100"), sumDecimals([rate, "100"], 2), 2), 2);

/** Notes are typed with at most seven figures: a bar code read into the field is no money. */
export const CASH_TYPED = /^\d{0,7}(\.\d{0,2})?$/;

/** The same field, as it is sent; null when it is no amount (yet). */
export function typedMoney(text: string): DecimalString | null {
  const money = text.replace(/\.$/, "");
  return isDecimalString(money) ? sumDecimals([money], 2) : null;
}

/** Received less due: negative when it is not enough; null when nothing was typed. */
export function change(bill: Bill, total: DecimalString): DecimalString | null {
  const cash = typedMoney(bill.cash);
  return cash === null ? null : subtractDecimals(cash, total, 2);
}

/** The total rounded up to the notes a customer hands over: 412 → 500, 1,000. */
export function notesFor(total: DecimalString): string[] {
  const notes = [100, 500, 1000].map((note) => {
    const whole = BigInt(roundHalfUp(total, 2).replace(".", ""));
    const step = BigInt(note * 100);
    return String((whole / step + 1n) * BigInt(note));
  });
  return [...new Set(notes)];
}

/** The body of POST /counter-sales. No price goes along, only what is taken off and the total that was shown. */
export function toSale(bill: Bill, total: DecimalString) {
  const taken = (name: string, amount: DecimalString) => (isZero(amount) ? {} : { [name]: amount });
  return {
    client_request_id: bill.id,
    ...(bill.customer ? { customer_id: bill.customer.id } : {}),
    items: bill.lines.map((line) => ({
      product_id: line.product.id,
      quantity: baseOf(line) ?? line.count,
      ...(line.unit_id === null ? {} : { unit_id: line.unit_id, unit_factor: unitOf(line)?.factor }),
      ...taken("discount_amount", discountOf(line.discount, lineGross(line) ?? "0")),
    })),
    ...taken("bill_discount", discountOf(bill.discount, goodsTotal(bill) ?? "0")),
    ...(bill.approval ? { approval: bill.approval.note } : {}),
    expected_total: total,
    payment_method: bill.method,
    ...(bill.method === "CASH" ? { cash_received: typedMoney(bill.cash) ?? "" } : {}),
  };
}

/* ------------------------------------------------------------ giving money back */

/** What `quantity` more of a line brings back, exactly as counter_refund_service has it. */
export function refundAmount(line: RefundLine, quantity: DecimalString): DecimalString {
  const least = (a: DecimalString, b: DecimalString) => (compareDecimals(a, b) <= 0 ? a : b);
  const rest = subtractDecimals(line.line_total, line.taken_amount, 2);
  const last = compareDecimals(sumDecimals([line.returned_quantity, quantity]), line.quantity) === 0;
  const share = divideDecimals(multiplyDecimals(line.line_total, quantity), line.quantity, 2);
  const price = divideDecimals(multiplyDecimals(quantity, line.unit_price), line.unit_factor, 2);
  return least(last ? rest : least(rest, share), price);
}

/* ------------------------------------------------------------ counting the drawer */

/** Thai notes and coins, the largest first. */
export const MONEY = ["1000", "500", "100", "50", "20", "10", "5", "2", "1", "0.50", "0.25"] as const;

export const countedCash = (pieces: Partial<Record<string, string>>): DecimalString =>
  sumDecimals(MONEY.map((m) => multiplyDecimals(m, pieces[m] || "0")), 2);
