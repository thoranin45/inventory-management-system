import { z } from "zod";

import { compareDecimals, multiplyDecimals, roundHalfUp, sumDecimals, type DecimalString } from "@/lib/decimal";
import { apiEnvelope, decimalString } from "./common";

/** The order page for customers. Mirrors app/services/shop_service.py. */

/** A unit the product can be ordered in; `unit_id` null = the product's own unit. */
const choiceSchema = z.object({
  unit_id: z.number().nullable(),
  unit_name: z.string().nullable(),
  /** how many of the product's own unit it holds; null for that unit itself */
  factor: decimalString.nullable(),
  price: decimalString,
});
export type ShopChoice = z.infer<typeof choiceSchema>;

const productSchema = z.object({
  id: z.number(),
  name: z.string(),
  category: z.string().nullable(),
  has_image: z.boolean(),
  choices: z.array(choiceSchema).min(1),
});
export type ShopProduct = z.infer<typeof productSchema>;

export const catalogueEnvelope = apiEnvelope(
  z.object({
    shop: z.object({ name_th: z.string().nullable(), name_en: z.string().nullable() }),
    products: z.array(productSchema),
    /** the shop has set up signing in with LINE */
    line_login: z.boolean(),
    /** opens the shop's Messenger chat, where a button brings people back here known */
    messenger: z.string().startsWith("https://m.me/").nullable(),
  }),
);
export type Catalogue = z.infer<typeof catalogueEnvelope>["data"];
/** The page can know who orders: from LINE, or from the Messenger chat. */
export const knowsPeople = (catalogue: Catalogue) => catalogue.line_login || catalogue.messenger !== null;

/** `changed`: the shop already has an earlier version of this order, and that one counts. `token` opens its status. */
export const receivedEnvelope = apiEnvelope(z.object({ id: z.number(), repeated: z.boolean(), changed: z.boolean(), token: z.string() }));

/** What the phone remembers of a line. Names and prices always come from the shop, never from here. */
export const wantedSchema = z.object({ product_id: z.number(), unit_id: z.number().nullable(), quantity: z.string() });
export type Wanted = z.infer<typeof wantedSchema>;

/** Where an order is. Mirrors app/services/order_status_service.py. */
export const STAGES = ["RECEIVED", "PREPARING", "READY", "SENT", "CANCELLED"] as const;
export type Stage = (typeof STAGES)[number];

/** One thing to pay. CHECKING: the shop has a slip to look at. Mirrors order_payment_service.told_to_customer. */
const toPay = {
  state: z.enum(["DUE", "CHECKING", "PAID"]),
  left: decimalString,
  /** why the last slip did not do */
  refused: z.string().nullable(),
};
const paymentSchema = z.object(toPay);
export type ToPay = z.infer<typeof paymentSchema>;

const statusSchema = z.object({
  id: z.number(),
  token: z.string(),
  stage: z.enum(STAGES),
  received_at: z.string(),
  so_number: z.string().nullable(),
  pickup: z.boolean(),
  lines: z.array(z.object({ text: z.string(), quantity: z.string().nullable(), unit: z.string().nullable() })),
  /** null until the shop confirms the order */
  amounts: z.object({ goods: decimalString, delivery_fee: decimalString, other: decimalString, total: decimalString }).nullable(),
  shipped_at: z.string().nullable(),
  carrier: z.string().nullable(),
  tracking_number: z.string().nullable(),
  /** null until there is something to pay */
  payment: paymentSchema.nullable(),
});
export type OrderStatus = z.infer<typeof statusSchema>;
export const orderStatusEnvelope = apiEnvelope(statusSchema);

/** The orders of the account that opened the page. `name`: what Facebook calls them. `again`: the lines that can be ordered once more. */
export const myOrdersEnvelope = apiEnvelope(
  z.object({ signed_in: z.boolean(), channel: z.enum(["LINE", "FACEBOOK"]).nullable(), name: z.string().nullable(), orders: z.array(statusSchema.extend({ again: z.array(wantedSchema) })) }),
);
export type MyOrders = z.infer<typeof myOrdersEnvelope>["data"];

/** What the account that opened the page has to pay. Bills only once it is linked to a customer. Mirrors shop_payment_service.py. */
const billSchema = z.object({
  id: z.number(),
  number: z.string(),
  customer_id: z.number(),
  customer_name: z.string(),
  due_date: z.string().nullable(),
  overdue: z.boolean(),
  ...toPay,
});
export type Bill = z.infer<typeof billSchema>;
export const myBillsEnvelope = apiEnvelope(
  z.object({
    signed_in: z.boolean(),
    linked: z.boolean(),
    orders: z.array(z.object({ id: z.number(), token: z.string(), so_number: z.string(), received_at: z.string(), ...toPay })),
    bills: z.array(billSchema),
  }),
);
export type MyBills = z.infer<typeof myBillsEnvelope>["data"];

export const payEnvelope = apiEnvelope(
  z.object({
    /** documents the money is for; `order_id` when it is an order from this page */
    numbers: z.array(z.string()),
    order_id: z.number().nullable(),
    ...toPay,
    /** null when the shop has not set PromptPay up, or nothing is left; `qr` is a picture with the amount in it */
    promptpay: z.object({ id: z.string(), payee: z.string().nullable(), qr: z.string().startsWith("data:image/png;base64,") }).nullable(),
  }),
);
export type Pay = z.infer<typeof payEnvelope>["data"];

/** `repeated`: the shop already had this slip, for the same thing. */
export const slipReceivedEnvelope = apiEnvelope(z.object({ id: z.number(), repeated: z.boolean() }));

export interface CartLine extends Wanted {
  product: ShopProduct;
  choice: ShopChoice;
  amount: DecimalString;
}

export const isQuantity = (v: string) => /^\d{1,6}(\.\d{1,3})?$/.test(v) && compareDecimals(v, "0") > 0;
export const sameLine = (a: Omit<Wanted, "quantity">, b: Omit<Wanted, "quantity">) => a.product_id === b.product_id && a.unit_id === b.unit_id;
export const lineAmount = (quantity: string, price: string) => roundHalfUp(multiplyDecimals(quantity, price), 2);

/** The lines the shop still sells, at today's prices. The rest are only counted. */
export function priced(wanted: Wanted[], products: ShopProduct[]): { lines: CartLine[]; gone: number; total: DecimalString } {
  const lines = wanted.flatMap((w) => {
    const product = products.find((p) => p.id === w.product_id);
    const choice = product?.choices.find((c) => c.unit_id === w.unit_id);
    return product && choice ? [{ ...w, product, choice, amount: lineAmount(w.quantity, choice.price) }] : [];
  });
  return { lines, gone: wanted.length - lines.length, total: sumDecimals(lines.map((l) => l.amount), 2) };
}

export const phoneOk = (v: string) => {
  const digits = v.replace(/\D/g, "").length;
  return digits >= 9 && digits <= 15;
};
