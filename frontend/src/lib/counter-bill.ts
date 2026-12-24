import { z } from "zod";

import { counterProductSchema, type CounterProduct } from "@/lib/api/schemas/counter-sales";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { plainNumber, toBase } from "@/lib/api/schemas/units";
import {
  compareDecimals,
  divideDecimals,
  isDecimalString,
  multiplyDecimals,
  roundHalfUp,
  subtractDecimals,
  sumDecimals,
  type DecimalString,
} from "@/lib/decimal";

/**
 * The bill on the counter screen. Its numbers are only for showing: the server
 * has the prices, adds up by itself and refuses the sale when the two totals differ.
 */

const lineSchema = z.object({
  product: counterProductSchema,
  /** null: the unit the stock is counted in */
  unit_id: z.number().nullable(),
  /** as typed, in the unit of the line */
  count: z.string(),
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

/** What the line costs; null when that can't be said. */
export function lineAmount(line: BillLine): DecimalString | null {
  const unit = unitOf(line);
  if (line.gone || !unit?.price || baseOf(line) === null) return null;
  return roundHalfUp(multiplyDecimals(line.count.trim(), unit.price), 2);
}

export type LineTrouble = "gone" | "unit" | "price" | "count" | "stock";

/** What is wrong with a line. "stock" is a warning (the server decides), the others stop the sale. */
export function lineTrouble(bill: Bill, line: BillLine): LineTrouble | null {
  if (line.gone) return "gone";
  const unit = unitOf(line);
  if (!unit) return "unit";
  if (!unit.price) return "price";
  if (baseOf(line) === null) return "count";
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
  const line: BillLine = { product, unit_id, count: before ? addCounts(before.count, "1") : "1" };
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
  return withLines(bill, bill.lines.filter((l) => l !== there).map((l) => (l === line ? { ...l, unit_id, count } : l)), next);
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

/** What the customer pays; null while a line is not right. */
export function billTotal(bill: Bill): DecimalString | null {
  const amounts = bill.lines.map(lineAmount);
  if (!amounts.length || amounts.some((a) => a === null)) return null;
  const total = sumDecimals(amounts as string[], 2);
  return compareDecimals(total, "0") > 0 ? total : null;
}

/** The VAT inside a price that includes it. */
export const vatInside = (total: DecimalString, rate: DecimalString): DecimalString =>
  subtractDecimals(total, divideDecimals(multiplyDecimals(total, "100"), sumDecimals([rate, "100"], 2), 2), 2);

/** Notes are typed with at most seven figures: a bar code read into the field is no money. */
export const CASH_TYPED = /^\d{0,7}(\.\d{0,2})?$/;

/** Received less due: negative when it is not enough; null when nothing was typed. */
export function change(bill: Bill, total: DecimalString): DecimalString | null {
  const cash = bill.cash.replace(/\.$/, "");
  return isDecimalString(cash) ? subtractDecimals(cash, total, 2) : null;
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

/** The body of POST /counter-sales. No price goes along, only the total that was shown. */
export function toSale(bill: Bill, total: DecimalString) {
  return {
    client_request_id: bill.id,
    ...(bill.customer ? { customer_id: bill.customer.id } : {}),
    items: bill.lines.map((line) => ({
      product_id: line.product.id,
      quantity: baseOf(line) ?? line.count,
      ...(line.unit_id === null ? {} : { unit_id: line.unit_id, unit_factor: unitOf(line)?.factor }),
    })),
    expected_total: total,
    payment_method: bill.method,
    ...(bill.method === "CASH" ? { cash_received: sumDecimals([bill.cash.replace(/\.$/, "")], 2) } : {}),
  };
}
