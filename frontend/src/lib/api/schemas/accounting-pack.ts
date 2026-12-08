import { z } from "zod";

import { apiEnvelope, decimalString } from "./common";

/**
 * F5: the accounting pack summary. Mirrors app/services/accounting_pack_service.py
 * (GET /accounting-pack). Totals count ISSUED documents only; voided ones are counted
 * separately and stay in the Excel file marked VOID.
 */

export const PACK_SHEETS = ["invoices", "adjustments", "receipts", "bills", "vouchers"] as const;
export type PackSheet = (typeof PACK_SHEETS)[number];

export const packDocumentSchema = z.object({
  sheet: z.enum(PACK_SHEETS),
  issued: z.number(),
  void: z.number(),
  total: decimalString,
  wht: decimalString.nullish(),
});
export type PackDocument = z.infer<typeof packDocumentSchema>;

export const accountingPackSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  documents: z.array(packDocumentSchema),
  wht_withheld_by_us: decimalString,
  wht_withheld_from_us: decimalString,
  gross_profit: z.object({ revenue: decimalString, cogs: decimalString, gross_profit: decimalString }),
  inventory_value: decimalString,
  inventory_unknown_quantity: decimalString,
});
export type AccountingPack = z.infer<typeof accountingPackSchema>;
export const accountingPackEnvelope = apiEnvelope(accountingPackSchema);

/** The longest range the server accepts, in days counted inclusively (mirrors MAX_RANGE_DAYS). */
export const MAX_RANGE_DAYS = 366;

const parse = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

/** Whole days between two ISO dates (to − from). */
export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

/** The calendar month before `today` (YYYY-MM-DD), as [first day, last day]. */
export function previousMonth(today: string): [string, string] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)); // 1-12, the current month
  const y = month === 1 ? year - 1 : year;
  const m = month === 1 ? 12 : month - 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return [`${y}-${mm}-01`, `${y}-${mm}-${String(last).padStart(2, "0")}`];
}
