import type { ShiftFigures } from "@/lib/api/schemas/counter-sales";
import { compareDecimals, isZero, subtractDecimals } from "@/lib/decimal";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";

type T = (key: MessageKey, vars?: MessageVars) => string;

/** One figure of a shift. `minus`: it left the drawer. */
export interface ShiftRow {
  label: string;
  value: string;
  minus?: boolean;
  strong?: boolean;
}

/** How the count came out, and by how much. */
export function shiftResult(difference: string): { kind: "exact" | "short" | "over"; amount: string } {
  const side = compareDecimals(difference, "0");
  if (side === 0) return { kind: "exact", amount: "0.00" };
  return side < 0 ? { kind: "short", amount: subtractDecimals("0", difference, 2) } : { kind: "over", amount: difference };
}

/** From the change at the start to what should be there. What is 0 is left out, except what everybody looks for. */
export function drawerRows(t: T, s: ShiftFigures): ShiftRow[] {
  const some = (row: ShiftRow) => (isZero(row.value) ? [] : [row]);
  return [
    { label: t("counter.figOpening"), value: s.opening_cash },
    { label: t("counter.figCashSales", { n: s.cash_sales_count }), value: s.cash_sales },
    ...some({ label: t("counter.figCashIn"), value: s.cash_in }),
    ...some({ label: t("counter.figCashRefunds"), value: s.cash_refunds, minus: true }),
    ...some({ label: t("counter.figCashOut"), value: s.cash_out, minus: true }),
    { label: t("counter.figExpected"), value: s.expected_cash, strong: true },
    ...(s.counted_cash === null ? [] : [{ label: t("counter.figCounted"), value: s.counted_cash, strong: true }]),
  ];
}

/** What never was in the drawer. */
export function otherRows(t: T, s: ShiftFigures): ShiftRow[] {
  const some = (row: ShiftRow) => (isZero(row.value) ? [] : [row]);
  return [
    { label: t("counter.figTransferSales", { n: s.transfer_sales_count }), value: s.transfer_sales },
    ...some({ label: t("counter.figTransferRefunds"), value: s.transfer_refunds, minus: true }),
    ...some({ label: t("counter.figDiscounts"), value: s.discounts }),
  ];
}
