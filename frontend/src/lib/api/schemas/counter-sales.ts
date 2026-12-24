import { z } from "zod";

import { apiEnvelope, decimalString } from "./common";

/** Selling at the counter (cashiers and admins). Mirrors app/services/counter_sale_service.py. */

/** What one unit costs, VAT included; null: nobody has priced it yet. */
const price = decimalString.nullable();

export const counterProductSchema = z.object({
  id: z.number(),
  sku: z.string(),
  name: z.string(),
  unit_name: z.string().nullable(),
  /** nullish: a bill kept in the tab from before the pictures has none */
  image_url: z.string().nullish(),
  price,
  /** packs and cartons: one holds `factor` of the unit above */
  units: z.array(z.object({ unit_id: z.number(), unit_name: z.string(), factor: decimalString, price })),
  /** left to sell, in the unit above */
  available: decimalString,
});
export type CounterProduct = z.infer<typeof counterProductSchema>;

/** The product buttons: the ones an admin chose, or what sells most. */
const quickSchema = z.object({ quick: z.array(counterProductSchema), quick_chosen: z.boolean() });
export const counterQuickEnvelope = apiEnvelope(quickSchema);
export const MAX_QUICK = 24;

export const counterStartEnvelope = apiEnvelope(
  quickSchema.extend({
    /** null: the company is not registered for VAT */
    vat_rate: decimalString.nullable(),
    promptpay: z.boolean(),
    walk_in_name: z.string(),
  }),
);

/** `scanned`: the text is a whole bar code. It names one product, and the unit it is printed on. */
export const counterProductsEnvelope = apiEnvelope(
  z.object({ scanned: z.boolean(), unit_id: z.number().nullable(), products: z.array(counterProductSchema) }),
);
export const counterBasketEnvelope = apiEnvelope(z.array(counterProductSchema));

export const counterCustomerSchema = z.object({ id: z.number(), name: z.string(), phone: z.string().nullable() });
export type CounterCustomer = z.infer<typeof counterCustomerSchema>;
export const counterCustomersEnvelope = apiEnvelope(z.array(counterCustomerSchema));

export const counterQrEnvelope = apiEnvelope(
  z.object({
    amount: decimalString,
    payee: z.string().nullish(),
    promptpay_id_display: z.string(),
    modules: z.array(z.string()),
  }),
);

export const counterSaleSchema = z.object({
  id: z.number(),
  so_number: z.string(),
  invoice_number: z.string(),
  receipt_number: z.string(),
  payment_method: z.string(),
  amount_due: decimalString,
  cash_received: decimalString.nullable(),
  cash_change: decimalString.nullable(),
  /** the invoice and the receipt are both in the books */
  in_ledger: z.boolean(),
  /** this bill had been sold before; nothing was sold now */
  repeated: z.boolean(),
  /** ... and what was sold then is not what was sent now */
  differs: z.boolean(),
});
export type CounterSale = z.infer<typeof counterSaleSchema>;
export const counterSaleEnvelope = apiEnvelope(counterSaleSchema);

/** A sale made before, enough to print its receipt again. */
export const counterRecentSchema = counterSaleSchema
  .pick({ id: true, receipt_number: true, payment_method: true, amount_due: true, cash_change: true })
  .extend({ sold_at: z.string(), sold_by: z.string(), voided: z.boolean() });
export type CounterRecent = z.infer<typeof counterRecentSchema>;
export const counterRecentEnvelope = apiEnvelope(z.array(counterRecentSchema));
