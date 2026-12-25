import { z } from "zod";

import { apiEnvelope, decimalString, paginated } from "./common";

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

/** Cash that is no sale: more than 0 was put in the drawer, less than 0 was taken out. */
const cashMoveSchema = z.object({ id: z.number(), amount: decimalString, reason: z.string(), created_at: z.string() });

/** The user's open shift. It holds no figure of what should be in the drawer: the count is a count. */
export const counterShiftSchema = z.object({
  id: z.number(),
  opened_at: z.string(),
  opening_cash: decimalString,
  cash_moves: z.array(cashMoveSchema),
});
export type CounterShift = z.infer<typeof counterShiftSchema>;
export const counterShiftEnvelope = apiEnvelope(counterShiftSchema);

export const counterStartEnvelope = apiEnvelope(
  quickSchema.extend({
    /** null: the company is not registered for VAT */
    vat_rate: decimalString.nullable(),
    promptpay: z.boolean(),
    walk_in_name: z.string(),
    /** null: nothing is sold before the change in the drawer is counted */
    shift: counterShiftSchema.nullable(),
    /** what a cashier takes off a bill without asking an admin */
    cashier_discount_percent: decimalString,
  }),
);
export const counterSettingsEnvelope = apiEnvelope(z.object({ cashier_discount_percent: decimalString }));

/** A shift with its figures: a closed one, or any for an admin. */
export const shiftFiguresSchema = z.object({
  id: z.number(),
  username: z.string(),
  opened_at: z.string(),
  opening_cash: decimalString,
  closed_at: z.string().nullable(),
  closed_by: z.string().nullable(),
  counted_cash: decimalString.nullable(),
  expected_cash: decimalString,
  /** counted less expected: below 0 is short */
  difference: decimalString.nullable(),
  note: z.string().nullable(),
  cash_sales: decimalString,
  transfer_sales: decimalString,
  discounts: decimalString,
  cash_sales_count: z.number(),
  transfer_sales_count: z.number(),
  voided_count: z.number(),
  cash_refunds: decimalString,
  transfer_refunds: decimalString,
  refund_count: z.number(),
  cash_in: decimalString,
  cash_out: decimalString,
  /** it had been closed before: these are the figures kept then */
  repeated: z.boolean().optional(),
});
export type ShiftFigures = z.infer<typeof shiftFiguresSchema>;
export const shiftFiguresEnvelope = apiEnvelope(shiftFiguresSchema);
export const shiftListEnvelope = apiEnvelope(paginated(shiftFiguresSchema));
export const shiftDetailSchema = shiftFiguresSchema.extend({
  cash_moves: z.array(cashMoveSchema),
  refunds: z.array(
    z.object({
      id: z.number(),
      number: z.string(),
      receipt_number: z.string(),
      amount: decimalString,
      method: z.string(),
      approved_by: z.string(),
      refunded_at: z.string(),
    }),
  ),
});
export type ShiftDetail = z.infer<typeof shiftDetailSchema>;
export const shiftDetailEnvelope = apiEnvelope(shiftDetailSchema);
export const SHIFT_FILTERS = ["all", "open", "closed", "different"] as const;

/** An admin's yes, given at the till with their own password: for one bill or one refund. */
export const counterApprovalEnvelope = apiEnvelope(z.object({ approval: z.string(), approved_by: z.string() }));
export type CounterApproval = z.infer<typeof counterApprovalEnvelope>["data"];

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
  .extend({ sold_at: z.string(), sold_by: z.string(), voided: z.boolean(), refunded: decimalString });
export type CounterRecent = z.infer<typeof counterRecentSchema>;
export const counterRecentEnvelope = apiEnvelope(z.array(counterRecentSchema));

/** One line of a sale, and what of it can still come back. Quantities are in the unit the stock is counted in. */
export const refundLineSchema = z.object({
  invoice_item_id: z.number(),
  description: z.string(),
  quantity: decimalString,
  unit_price: decimalString,
  discount_amount: decimalString,
  line_total: decimalString,
  unit_name: z.string().nullable(),
  unit_factor: decimalString,
  base_unit_name: z.string().nullable(),
  returned_quantity: decimalString,
  taken_amount: decimalString,
  left_quantity: decimalString,
});
export type RefundLine = z.infer<typeof refundLineSchema>;
export const refundableSaleSchema = z.object({
  id: z.number(),
  receipt_number: z.string(),
  sold_at: z.string(),
  sold_by: z.string(),
  payment_method: z.string(),
  amount_due: decimalString,
  voided: z.boolean(),
  customer_name: z.string().nullable(),
  lines: z.array(refundLineSchema),
  refunds: z.array(z.object({ id: z.number(), number: z.string(), amount: decimalString, method: z.string(), refunded_at: z.string() })),
});
export type RefundableSale = z.infer<typeof refundableSaleSchema>;
export const refundableSaleEnvelope = apiEnvelope(refundableSaleSchema);

export const counterRefundSchema = z.object({
  id: z.number(),
  number: z.string(),
  amount: decimalString,
  method: z.string(),
  refunded_at: z.string(),
  /** this refund had been made before; nothing was given back now */
  repeated: z.boolean(),
  /** ... and it was not the same as what was sent now */
  differs: z.boolean(),
});
export type CounterRefund = z.infer<typeof counterRefundSchema>;
export const counterRefundEnvelope = apiEnvelope(counterRefundSchema);
