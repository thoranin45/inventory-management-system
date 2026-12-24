"use client";

import { useT } from "@/lib/i18n/client";
import { DICTIONARIES, type MessageKey } from "@/lib/i18n/translate";

/** The translated lifecycle label of a backend status (unknown codes shown as sent). */
export function useStatusLabel() {
  const t = useT();
  return (status: string) => {
    const code = status.toUpperCase();
    return code in DICTIONARIES.en.status ? t(`status.${code}` as MessageKey) : status;
  };
}
