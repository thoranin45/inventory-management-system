"use client";

import { daysUntil } from "@/lib/business-date";
import { isZero, ratio, type DecimalString } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { MoneyDisplay } from "./quantity-display";

/**
 * "Due in N days" / "Due today" / "N days overdue" under a due date (UI pack 3,
 * canvas "Tables"), counted in Bangkok business days. Shown only while money
 * is still owed, so a paid document never warns.
 */
export function DueIn({ dueDate, owed, now }: { dueDate: string | null | undefined; owed: boolean; now?: Date }) {
  const t = useT();
  if (!dueDate || !owed) return null;
  const days = daysUntil(dueDate, now);
  if (days === null) return null;
  const [text, tone] =
    days > 0
      ? [t("due.inDays", { n: days }), "text-[var(--muted)]"]
      : days === 0
        ? [t("due.today"), "font-semibold text-[var(--warning)]"]
        : [t("due.overdueDays", { n: -days }), "font-semibold text-[var(--danger)]"];
  return <span className={cn("block text-[11px]", tone)}>{text}</span>;
}

/**
 * How much of a document is paid: "Unpaid", a bar with "Paid ฿X of ฿Y", or
 * "Paid in full". The bar width is display-only (decimal ratio, never fed back
 * into money arithmetic).
 */
export function PaidProgress({
  paid,
  total,
  status,
}: {
  paid: DecimalString | null | undefined;
  /** what the customer owes overall: grand total minus issued adjustment notes */
  total: DecimalString;
  status: string | null | undefined;
}) {
  const t = useT();
  const s = (status ?? "").toUpperCase();
  if (!s) return <span className="text-[var(--faint)]">—</span>;
  if (s === "PAID") return <span className="text-[12px] font-semibold text-[var(--success)]">{t("due.paidInFull")}</span>;
  if (s === "UNPAID" || !paid || isZero(paid)) return <span className="text-[12px] text-[var(--muted)]">{t("due.unpaid")}</span>;
  const share = Math.min(1, Math.max(0, ratio(paid, total)));
  return (
    <span className="flex min-w-[150px] flex-col gap-1">
      <span
        role="progressbar"
        aria-label={t("due.paidShare")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="block h-[5px] w-full overflow-hidden rounded-full bg-[var(--surface-sunken)]"
      >
        <span className="block h-full rounded-full bg-[var(--success)]" style={{ width: `${share * 100}%` }} />
      </span>
      <span className="text-[11px] text-[var(--muted)]">
        {t("due.paidOfBefore")}
        <MoneyDisplay value={paid} className="font-semibold text-[var(--foreground)]" />
        {t("due.paidOfMiddle")}
        <MoneyDisplay value={total} />
      </span>
    </span>
  );
}
