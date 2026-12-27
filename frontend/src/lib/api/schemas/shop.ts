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
  z.object({ shop: z.object({ name_th: z.string().nullable(), name_en: z.string().nullable() }), products: z.array(productSchema) }),
);
export type Catalogue = z.infer<typeof catalogueEnvelope>["data"];

/** `changed`: the shop already has an earlier version of this order, and that one counts. */
export const receivedEnvelope = apiEnvelope(z.object({ id: z.number(), repeated: z.boolean(), changed: z.boolean() }));

/** What the phone remembers of a line. Names and prices always come from the shop, never from here. */
export const wantedSchema = z.object({ product_id: z.number(), unit_id: z.number().nullable(), quantity: z.string() });
export type Wanted = z.infer<typeof wantedSchema>;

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
