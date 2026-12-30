import { businessDayOf, businessToday, formatDisplayDate, isIsoDate } from "./business-date";
import { isDecimalString, type DecimalString } from "./decimal";

/** The real minus sign (U+2212) the frozen Concept B spec uses for quantities. */
export const MINUS = "−";

/** Fractional digits of an inventory quantity (the backend stores 3). */
export const QTY_SCALE = 3;

const group = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** True when a quantity carries more decimals than the supported scale (shown in full, never rounded). */
export function qtyScaleAnomaly(value: DecimalString | number | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const raw = typeof value === "number" ? String(value) : value.trim();
  return isDecimalString(raw) && (raw.split(".")[1]?.length ?? 0) > QTY_SCALE;
}

/**
 * Concept B inventory quantity: fixed 3 decimals, EXACT. Pure string handling
 * (no parseFloat): shorter values are padded ("5" → "5.000", "0.001" →
 * "0.001"); nothing is ever rounded or truncated, so a value with more than
 * 3 decimals keeps every digit (see `qtyScaleAnomaly`). Negative values use
 * the real minus sign. Not for money (`formatMoney`) or counts (`formatCount`).
 */
export function formatQty(value: DecimalString | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!isDecimalString(raw)) return String(value);

  const neg = raw.startsWith("-");
  const abs = neg ? raw.slice(1) : raw;
  const [int, frac = ""] = abs.split(".");
  const digits = frac.length >= QTY_SCALE ? frac : frac.padEnd(QTY_SCALE, "0");
  const zero = /^0*$/.test(int + frac);
  return (neg && !zero ? MINUS : "") + group(int) + "." + digits;
}

/** The same number without decimals that are zero: "20.000" → "20", "1.500" → "1.5". Exact too. */
export function formatPlainQty(value: DecimalString | number | null | undefined): string {
  return withoutZeros(formatQty(value));
}
const withoutZeros = (quantity: string) => quantity.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

/** A quantity change with its sign, without decimals that are zero: "+12", "−0.005". */
export function formatPlainDelta(value: DecimalString | null | undefined): string {
  return withoutZeros(formatQtyDelta(value));
}

/**
 * A quantity change with an explicit sign: "+12.000", "−0.005", "0.000"
 * (zero has no sign). Exact, like `formatQty`.
 */
export function formatQtyDelta(value: DecimalString | null | undefined): string {
  const q = formatQty(value);
  if (q === "—" || !isDecimalString((value ?? "").trim())) return q;
  if (q.startsWith(MINUS) || /^[0.,]+$/.test(q)) return q;
  return "+" + q;
}

/**
 * Money: 2 decimals, rounded half-up on the 3rd digit (string/BigInt maths),
 * with the currency symbol. Unchanged by the Concept B quantity policy.
 */
export function formatMoney(value: DecimalString | number | null | undefined, symbol = "฿"): string {
  if (value === null || value === undefined || value === "") return "—";
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!isDecimalString(raw)) return symbol + String(value);

  const neg = raw.startsWith("-");
  const abs = neg ? raw.slice(1) : raw;
  let [int, frac = ""] = abs.split(".");

  if (frac.length > 2) {
    const keep = frac.slice(0, 2);
    const nextDigit = frac.charCodeAt(2) - 48;
    let scaled = BigInt(int + keep);
    if (nextDigit >= 5) scaled += 1n;
    const s = scaled.toString().padStart(3, "0");
    int = s.slice(0, s.length - 2);
    frac = s.slice(s.length - 2);
  } else {
    frac = (frac + "00").slice(0, 2);
  }

  const intGrouped = group(int);
  // UAT U10: the sign goes before the symbol ("-฿42.50"), and a value that rounds to zero has none.
  const negative = neg && /[1-9]/.test(int + frac);
  return (negative ? "-" : "") + symbol + intGrouped + "." + frac;
}

/** Whole-number counts (queues, badges) — never decimals. */
export function formatCount(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "0";
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The UI language a date is shown in. */
export type DateLocale = "th" | "en";

const NBSP = "\u00a0";

/**
 * UAT U7: the Thai UI shows every date with its Buddhist-era year
 * ("8 ธ.ค. 2569"); English keeps each screen's Gregorian format. The spaces
 * are non-breaking, so a date never splits over two lines in a narrow table
 * cell. Returns null when `day` is not a real `YYYY-MM-DD` date (callers then
 * show it as-is).
 */
function thaiDay(day: string): string | null {
  return isIsoDate(day) ? formatDisplayDate(day, "th").replace(/ /g, NBSP) : null;
}

/**
 * A finance document date ("2026-12-08"): English "08/12/2026", Thai
 * "8 ธ.ค. 2569". Display only; anything that is not a date is shown as-is.
 */
export function formatDocDate(value: string | null | undefined, locale: DateLocale = "en"): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  if (locale === "th") return thaiDay(value.slice(0, 10)) ?? value;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** A date, or the business day of a time: English "2026-09-07", Thai "7 ก.ย. 2569". */
export function formatIsoDate(iso: string | null | undefined, locale: DateLocale = "en"): string {
  if (!iso) return "—";
  const day = businessDayOf(iso);
  return locale === "th" ? thaiDay(day) ?? day : day;
}

/**
 * Phase 14C — a ledger quantity with its sign and EXACT backend precision
 * ("-0.005" → "−0.005", "12.000" → "+12.000"). Pure string handling: the
 * ledger must never round a movement away.
 */
export function formatSignedQty(value: DecimalString | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const raw = value.trim();
  if (!isDecimalString(raw)) return raw;
  const neg = raw.startsWith("-");
  const abs = neg ? raw.slice(1) : raw;
  const [int, frac] = abs.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac !== undefined ? `.${frac}` : "");
  if (/^[0.]+$/.test(abs)) return grouped;
  return (neg ? "−" : "+") + grouped;
}

const BUSINESS_DATE_TIME = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Phase 14C — the stored wall-clock value of an UNVERIFIED naive timestamp
 * ("2026-10-09T17:30:00" → "2026-10-09 17:30"). Shown as-is, never converted:
 * its zone is unproven, so no Bangkok conversion would be honest.
 */
export function formatStoredWallClock(naive: string | null | undefined, locale: DateLocale = "en"): string {
  if (!naive || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(naive)) return "—";
  return withTime(naive.slice(0, 10), naive.slice(11, 16), locale);
}

/** "YYYY-MM-DD HH:mm" in English; "8 ธ.ค. 2569 14:30" in Thai. */
function withTime(day: string, time: string, locale: DateLocale): string {
  return `${locale === "th" ? thaiDay(day) ?? day : day} ${time}`;
}

/**
 * Phase 14C — an explicit instant (ISO-8601 WITH `Z` or an offset) shown on
 * the Asia/Bangkok business clock as "YYYY-MM-DD HH:mm". A timestamp without
 * an offset is ambiguous, so it is refused ("—") rather than guessed.
 */
export function formatBusinessDateTime(iso: string | null | undefined, locale: DateLocale = "en"): string {
  if (!iso || !/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = Object.fromEntries(BUSINESS_DATE_TIME.formatToParts(date).map((p) => [p.type, p.value]));
  return withTime(`${parts.year}-${parts.month}-${parts.day}`, `${parts.hour}:${parts.minute}`, locale);
}

/** The same without the year while it is this year: "8 ธ.ค. 14:30", "08 Dec 14:30". */
export function formatShortDateTime(iso: string | null | undefined, locale: DateLocale = "en", today: string = businessToday()): string {
  const at = businessDayAndTime(iso);
  if (!at || at.day.slice(0, 4) !== today.slice(0, 4)) return formatBusinessDateTime(iso, locale);
  const day = formatDisplayDate(at.day, locale).replace(/ \d+$/, "").replace(/ /g, NBSP);
  return `${day} ${at.time}`;
}

/**
 * UI pack 3 (audit timeline): an explicit instant split into its Bangkok
 * business day ("YYYY-MM-DD") and clock ("HH:mm"); null when the value has no
 * offset (ambiguous) or is not a date.
 */
export function businessDayAndTime(iso: string | null | undefined): { day: string; time: string } | null {
  if (!iso || !/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(BUSINESS_DATE_TIME.formatToParts(date).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/**
 * Receipt numbers are `<PREFIX>-<32 hex>` (e.g. POR-…, TRR-…). Show the prefix
 * plus the first 8 hex chars; callers keep the full value in a `title`.
 */
export function shortReceiptRef(receiptNumber: string): string {
  const m = /^([A-Z]+)-([0-9a-f]{9,})$/i.exec(receiptNumber);
  return m ? `${m[1]}-${m[2].slice(0, 8).toUpperCase()}` : receiptNumber;
}

/** "412 KB" or "3.8 MB"; a file is never shown as 0 KB. */
export function formatFileSize(bytes: number): string {
  const kb = Math.max(1, Math.round(bytes / 1024));
  return kb < 1024 ? `${kb} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
