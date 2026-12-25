"use client";

import { StatusBadge } from "@/components/ui/status-badge";
import type { ShiftFigures } from "@/lib/api/schemas/counter-sales";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { shiftResult } from "@/lib/shift-figures";

/** Still open, or how the count came out. Always in words, never only a colour. */
export function ShiftStatus({ shift }: { shift: ShiftFigures }) {
  const t = useT();
  if (shift.difference === null) return <StatusBadge tone="info" label={t("counterShifts.stillOpen")} />;
  const { kind, amount } = shiftResult(shift.difference);
  return <StatusBadge tone={kind === "exact" ? "success" : kind === "short" ? "danger" : "warning"} label={t(`counterShifts.${kind}`, { amount: formatMoney(amount) })} />;
}
