"use client";

import { businessDayOf, formatDisplayDate } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";

/**
 * A date, or the business day of a time, in the UI language (Thai: Buddhist-era year).
 * Display only; the value is never changed. `isoInEnglish` keeps the existing
 * plain ISO text in English for shared components whose English wording is
 * outside R4.
 */
export function LocalDate({ iso, isoInEnglish = false }: { iso: string | null | undefined; isoInEnglish?: boolean }) {
  const { locale } = useI18n();
  if (isoInEnglish && locale === "en") return <>{iso ? businessDayOf(iso) : "—"}</>;
  return <>{formatDisplayDate(iso ? businessDayOf(iso) : iso, locale)}</>;
}
