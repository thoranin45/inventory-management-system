"use client";

import Link from "next/link";
import { CalendarClock, Hourglass, TrendingUp, type LucideIcon } from "lucide-react";

import { businessToday } from "@/lib/business-date";
import { compareDecimals, ratio, subtractDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { useRevenueSummary } from "@/lib/query/invoices";
import { useApAging } from "@/lib/query/payables";
import { useArAging } from "@/lib/query/payments";

function MoneyCard({
  href,
  icon: Icon,
  label,
  value,
  sub,
  warn,
  share,
}: {
  href: string;
  icon: LucideIcon;
  label: string;
  /** undefined = loading, null = unavailable */
  value: string | null | undefined;
  sub?: string;
  warn?: boolean;
  /** 0..1: a thin bar under the figure (revenue: the part received) */
  share?: number;
}) {
  const t = useT();
  return (
    <Link href={href} className="wc-fin-cell" data-tone={warn ? "warning" : "accent"} data-finance>
      <span className="wc-kpi-top">
        <span className="wc-kpi-label">{label}</span>
        <span aria-hidden className="wc-kpi-icon">
          <Icon className="h-[15px] w-[15px]" />
        </span>
      </span>{" "}
      {value === undefined ? (
        <span aria-hidden className="wc-kpi-skeleton animate-pulse rounded-[var(--r-sm)] bg-[var(--surface-sunken)] motion-reduce:animate-none" />
      ) : value === null ? (
        <span className="wc-kpi-value text-[var(--faint)]" title={t("dashboard.kpiUnavailable")}>
          —<span className="sr-only">{t("dashboard.kpiUnavailable")}</span>
        </span>
      ) : (
        <span className="wc-kpi-value tnum text-[22px]">{value}</span>
      )}{" "}
      {share !== undefined ? (
        <span aria-hidden className="wc-fin-bar">
          <i style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }} />
        </span>
      ) : null}
      {sub ? <span className="wc-kpi-hint">{sub}</span> : null}
    </Link>
  );
}

/**
 * UI pack 3 (board 6, X6), 3c (board 17): admins see what customers owe, what
 * is owed to suppliers and this year's revenue as one band under the counts.
 * Each part opens its page.
 */
export function FinanceStrip() {
  const t = useT();
  const today = businessToday();
  const ar = useArAging(today);
  const ap = useApAging(today);
  const revenue = useRevenueSummary(+today.slice(0, 4));

  const arTotals = ar.data?.totals;
  const arOverdue = arTotals ? subtractDecimals(arTotals.total, arTotals.not_due, 2) : "0";
  const arLate = compareDecimals(arOverdue, "0") > 0;
  const apTotals = ap.data?.totals;
  const apOverdue = apTotals ? subtractDecimals(apTotals.total, apTotals.not_due, 2) : "0";
  const apLate = compareDecimals(apOverdue, "0") > 0;

  return (
    <section className="wc-fin" aria-label={t("dashboard.financeAria")}>
      <h2 className="wc-kpi-group-title">{t("dashboard.financeTitle")}</h2>
      <div className="wc-fin-band">
        <MoneyCard
          href="/ar-aging"
          icon={Hourglass}
          label={t("dashboard.finAr")}
          value={ar.isError ? null : arTotals ? formatMoney(arTotals.total) : undefined}
          sub={
            arTotals
              ? arLate
                ? t("dashboard.finOverdue", { n: arTotals.invoice_count, amount: formatMoney(arOverdue) })
                : t("dashboard.finArNoneOverdue", { n: arTotals.invoice_count })
              : undefined
          }
          warn={arLate}
        />
        <MoneyCard
          href="/ap-aging"
          icon={CalendarClock}
          label={t("dashboard.finAp")}
          value={ap.isError ? null : apTotals ? formatMoney(apTotals.total) : undefined}
          sub={
            apTotals
              ? apLate
                ? t("dashboard.finApOverdue", { n: apTotals.bill_count, amount: formatMoney(apOverdue) })
                : t("dashboard.finApNoneOverdue", { n: apTotals.bill_count })
              : undefined
          }
          warn={apLate}
        />
        <MoneyCard
          href="/invoices"
          icon={TrendingUp}
          label={t("dashboard.finRevenue")}
          value={revenue.isError ? null : revenue.data ? formatMoney(revenue.data.net_revenue) : undefined}
          sub={
            revenue.data?.received_total !== undefined
              ? t("dashboard.finReceived", { amount: formatMoney(revenue.data.received_total) })
              : undefined
          }
          share={
            revenue.data?.received_total !== undefined && compareDecimals(revenue.data.net_revenue, "0") > 0
              ? ratio(revenue.data.received_total, revenue.data.net_revenue)
              : undefined
          }
        />
      </div>
    </section>
  );
}
