/**
 * UI pack 3c: one date-range field (from – to) instead of two date fields.
 * Pure helpers: presets, reading and writing the typed text, day count.
 * Dates in and out are Gregorian ISO `YYYY-MM-DD`; "" means not set.
 */
import { addDays, daysInMonth, formatDateText, isoParts, parseDateText, toIso, type Locale } from "./date-text";

export type RangePresetKey = "today" | "last7" | "last30" | "thisMonth" | "lastMonth" | "thisQuarter" | "thisYear";

export const RANGE_PRESET_KEYS: readonly RangePresetKey[] = [
  "today", "last7", "last30", "thisMonth", "lastMonth", "thisQuarter", "thisYear",
];

/** Each preset as [from, to], both inclusive, ending today (last month: the whole month). */
export function rangePreset(key: RangePresetKey, today: string): [string, string] {
  const { y, m } = isoParts(today);
  switch (key) {
    case "today": return [today, today];
    case "last7": return [addDays(today, -6), today];
    case "last30": return [addDays(today, -29), today];
    case "thisMonth": return [toIso(y, m, 1), today];
    case "lastMonth": {
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      return [toIso(py, pm, 1), toIso(py, pm, daysInMonth(py, pm))];
    }
    case "thisQuarter": return [toIso(y, Math.floor((m - 1) / 3) * 3 + 1, 1), today];
    case "thisYear": return [toIso(y, 1, 1), today];
  }
}

/** Days in the range, both ends counted (1 Dec – 12 Dec = 12). */
export function rangeDays(from: string, to: string): number {
  const a = isoParts(from);
  const b = isoParts(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000) + 1;
}

export const RANGE_DASH = " – ";

/** "01/12/2569 – 12/12/2569"; an open end leaves its side empty. */
export function formatRangeText(from: string, to: string, locale: Locale): string {
  const a = formatDateText(from, locale);
  const b = formatDateText(to, locale);
  if (!a && !b) return "";
  return `${a}${RANGE_DASH}${b}`.trim();
}

export type ParsedRangeText = { kind: "empty" } | { kind: "range"; from: string; to: string } | { kind: "invalid" };

// en/em dash anywhere, a hyphen with spaces around it, or the words ถึง / to
const SEPARATOR = /\s*[–—]\s*|\s+-\s+|\s+ถึง\s+|\s+to\s+/i;

/**
 * Read a typed range: "1/12/2569 – 12/12/2569", "2026-12-01 - 2026-12-12",
 * "1/12/2569 ถึง 12/12/2569". One date alone means that single day. An end
 * left empty ("1/12/2569 –") is open. Swapped ends are put in order.
 */
export function parseRangeText(text: string): ParsedRangeText {
  const s = text.trim();
  if (!s) return { kind: "empty" };
  const parts = s.split(SEPARATOR);
  if (parts.length > 2) return { kind: "invalid" };
  const read = (p: string | undefined) => {
    const r = parseDateText(p ?? "");
    return r.kind === "date" ? r.iso : r.kind === "empty" ? "" : null;
  };
  if (parts.length === 1) {
    const one = read(parts[0]);
    return one ? { kind: "range", from: one, to: one } : { kind: "invalid" };
  }
  const from = read(parts[0]);
  const to = read(parts[1]);
  if (from === null || to === null || (!from && !to)) return { kind: "invalid" };
  return from && to && from > to ? { kind: "range", from: to, to: from } : { kind: "range", from, to };
}
