import { BUDDHIST_ERA_OFFSET, isIsoDate } from "@/lib/business-date";

/**
 * UI pack 2: text <-> ISO helpers for the typed date field and the calendar.
 * Pure arithmetic on date parts (no Date objects in local time), so a
 * date-only value can never shift by a day. The value is always a Gregorian
 * ISO `YYYY-MM-DD`; only the text the user reads and types is localised.
 */

export type Locale = "th" | "en";

export const MONTHS_LONG: Record<Locale, readonly string[]> = {
  th: ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

/** Week starts on Sunday in both languages. */
export const WEEKDAYS_SHORT: Record<Locale, readonly string[]> = {
  th: ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"],
  en: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"],
};

export const WEEKDAYS_LONG: Record<Locale, readonly string[]> = {
  th: ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
};

export function toIso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function isoParts(iso: string): { y: number; m: number; d: number } {
  return { y: +iso.slice(0, 4), m: +iso.slice(5, 7), d: +iso.slice(8, 10) };
}

export function daysInMonth(y: number, m: number): number {
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** 0 = Sunday. Sakamoto's method, valid for the proleptic Gregorian calendar. */
export function weekday(y: number, m: number, d: number): number {
  const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
  const yy = m < 3 ? y - 1 : y;
  return (yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) + t[m - 1] + d) % 7;
}

/** Add whole days to an ISO date (negative goes back). */
export function addDays(iso: string, days: number): string {
  const { y, m, d } = isoParts(iso);
  const t = Date.UTC(y, m - 1, d) + days * 86_400_000;
  const dt = new Date(t);
  return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Same day in another month, clamped to that month's length (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(iso: string, months: number): string {
  const { y, m, d } = isoParts(iso);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return toIso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** The year as the UI shows it: Thai uses the Buddhist era. */
function shownYear(y: number, locale: Locale): number {
  return locale === "th" ? y + BUDDHIST_ERA_OFFSET : y;
}

/** The text a user reads and edits: `dd/mm/yyyy`, with a Buddhist-era year in Thai. */
export function formatDateText(iso: string, locale: Locale): string {
  if (!isIsoDate(iso)) return "";
  const { y, m, d } = isoParts(iso);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${shownYear(y, locale)}`;
}

/** Long form for hints and screen readers: "พฤหัสบดี 10 ธันวาคม 2569" / "Thursday 10 December 2026". */
export function formatDateLong(iso: string, locale: Locale): string {
  if (!isIsoDate(iso)) return "";
  const { y, m, d } = isoParts(iso);
  return `${WEEKDAYS_LONG[locale][weekday(y, m, d)]} ${d} ${MONTHS_LONG[locale][m - 1]} ${shownYear(y, locale)}`;
}

/** "ธันวาคม 2569" / "December 2026" for the calendar header. */
export function formatMonthTitle(y: number, m: number, locale: Locale): string {
  return `${MONTHS_LONG[locale][m - 1]} ${shownYear(y, locale)}`;
}

export type ParsedDateText = { kind: "empty" } | { kind: "date"; iso: string } | { kind: "invalid" };

/**
 * Read what the user typed. Accepts `d/m/yyyy` (also `-` or `.` as the
 * separator) and ISO `yyyy-mm-dd`. A year from 2400 to 2999 is a Buddhist-era
 * year in either language (nobody means 2570 AD) and becomes Gregorian.
 * A date that does not exist (31/02) is "invalid", never rolled over.
 */
export function parseDateText(text: string): ParsedDateText {
  const s = text.trim();
  if (!s) return { kind: "empty" };
  let y: number;
  let m: number;
  let d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) {
    y = +match[1];
    m = +match[2];
    d = +match[3];
  } else {
    match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
    if (!match) return { kind: "invalid" };
    d = +match[1];
    m = +match[2];
    y = +match[3];
  }
  if (y >= 2400 && y <= 2999) y -= BUDDHIST_ERA_OFFSET;
  if (y < 1000) return { kind: "invalid" };
  const iso = toIso(y, m, d);
  return isIsoDate(iso) ? { kind: "date", iso } : { kind: "invalid" };
}

/** Lexical compare works for ISO dates. */
export function withinRange(iso: string, min?: string, max?: string): boolean {
  if (min && isIsoDate(min) && iso < min) return false;
  if (max && isIsoDate(max) && iso > max) return false;
  return true;
}

/**
 * The 6×7 day grid for a month, starting on Sunday, with the leading and
 * trailing days of the neighbouring months (flagged `outside`).
 */
export function monthGrid(y: number, m: number): { iso: string; day: number; outside: boolean }[] {
  const first = toIso(y, m, 1);
  const start = addDays(first, -weekday(y, m, 1));
  const cells: { iso: string; day: number; outside: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const iso = addDays(start, i);
    const p = isoParts(iso);
    cells.push({ iso, day: p.d, outside: p.m !== m });
  }
  return cells;
}
