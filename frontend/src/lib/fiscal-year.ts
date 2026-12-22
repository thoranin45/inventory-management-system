/** GL0: fiscal-year date sums on ISO "YYYY-MM-DD" strings (no time zone involved). */

function isoFirstOfMonth(monthIndex: number): string {
  return `${Math.floor(monthIndex / 12)}-${String((monthIndex % 12) + 1).padStart(2, "0")}-01`;
}

/** The day after the last day of `months` months that start on `start` (the first of a month). */
export function fiscalYearAfter(start: string, months: number): string {
  return isoFirstOfMonth(Number(start.slice(0, 4)) * 12 + Number(start.slice(5, 7)) - 1 + months);
}

export function previousDay(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** The next year starts right after the last one; the first one defaults to this calendar year. */
export function suggestedStart(years: { end_date: string }[], today: string): string {
  const last = years.map((y) => y.end_date).sort().at(-1);
  if (!last) return `${today.slice(0, 4)}-01-01`;
  return fiscalYearAfter(`${last.slice(0, 7)}-01`, 1);
}

/** Default names are the calendar year(s), "2027" or "2027/2028": shown as พ.ศ. in Thai. Other names stay as typed. */
export function fiscalYearName(name: string, locale: string): string {
  if (locale !== "th" || !/^\d{4}(\/\d{4})?$/.test(name)) return name;
  return name.replace(/\d{4}/g, (year) => String(Number(year) + 543));
}
