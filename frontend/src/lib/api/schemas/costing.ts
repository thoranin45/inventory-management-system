import { z } from "zod";

import { apiEnvelope, decimalString } from "./common";

/**
 * F4a: cost of goods sold and gross profit. Mirrors app/services/cost_service.py
 * (/invoices/gross-profit and the invoice detail's cost_summary). Every amount is
 * computed by the server; revenue excludes VAT and includes issued adjustment notes.
 */

export const PROFIT_GROUPS = ["month", "customer", "product", "invoice"] as const;
export type ProfitGroup = (typeof PROFIT_GROUPS)[number];

const amounts = {
  invoice_count: z.number(),
  revenue: decimalString,
  cogs: decimalString,
  gross_profit: decimalString,
  margin_percent: decimalString.nullish(),
  cost_missing_quantity: decimalString,
};

export const profitRowSchema = z.object({
  key: z.string(),
  label: z.string().nullish(),
  quantity: decimalString,
  sku: z.string().nullish(),
  issue_date: z.string().nullish(),
  customer_name: z.string().nullish(),
  ...amounts,
});
export type ProfitRow = z.infer<typeof profitRowSchema>;

export const grossProfitSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  group_by: z.enum(PROFIT_GROUPS),
  rows: z.array(profitRowSchema),
  totals: z.object(amounts),
});
export type GrossProfit = z.infer<typeof grossProfitSchema>;
export const grossProfitEnvelope = apiEnvelope(grossProfitSchema);

export const costSummarySchema = z.object({
  revenue: decimalString,
  cogs: decimalString,
  gross_profit: decimalString,
  margin_percent: decimalString.nullish(),
  cost_missing_quantity: decimalString,
  cost_complete: z.boolean(),
});
export type CostSummary = z.infer<typeof costSummarySchema>;

/** True when some sold quantity has no known cost (profit is then overstated). */
export function costIncomplete(missing: string | null | undefined): boolean {
  return !!missing && Number(missing) > 0;
}
