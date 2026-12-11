import { businessToday, periodEnds } from "@/lib/business-date";
import type { MessageKey } from "@/lib/i18n/translate";

/** UI pack 3: the "as of" shortcuts shared by AR and AP aging (period ends). */
export function agingPresets(t: (k: MessageKey) => string, today: string = businessToday()) {
  const ends = periodEnds(today);
  return [
    { label: t("aging.presetLastMonth"), iso: ends.lastMonth },
    { label: t("aging.presetLastQuarter"), iso: ends.lastQuarter },
    { label: t("aging.presetLastYear"), iso: ends.lastYear },
  ];
}
