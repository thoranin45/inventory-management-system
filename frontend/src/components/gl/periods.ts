import type { FiscalYear } from "@/lib/api/schemas/gl";
import { formatMonthTitle } from "@/lib/date-text";
import type { Locale } from "@/lib/i18n/config";

export type Period = FiscalYear["periods"][number];

/** A period is one calendar month: "January 2027". */
export const monthOf = (period: Pick<Period, "start_date">, locale: Locale) =>
  formatMonthTitle(Number(period.start_date.slice(0, 4)), Number(period.start_date.slice(5, 7)), locale);

/** Every period, oldest first. */
export const inOrder = (years: FiscalYear[]) =>
  years.flatMap((year) => year.periods).sort((a, b) => a.start_date.localeCompare(b.start_date));

/** Open periods that have ended. */
export const closablePeriods = (years: FiscalYear[], today: string) =>
  inOrder(years).filter((p) => p.status === "OPEN" && p.end_date < today);

export const closedPeriods = (years: FiscalYear[]) => inOrder(years).filter((p) => p.status === "CLOSED");

export function rangeText(periods: Pick<Period, "start_date">[], locale: Locale) {
  const first = monthOf(periods[0], locale);
  const last = monthOf(periods[periods.length - 1], locale);
  return first === last ? first : `${first} – ${last}`;
}
