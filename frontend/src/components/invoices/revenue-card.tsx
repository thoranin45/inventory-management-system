"use client";

import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { displayYear } from "@/lib/business-date";
import { formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useRevenueSummary } from "@/lib/query/invoices";

/** Business year in Asia/Bangkok (the backend's business_today()). */
export function businessYear(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric" }).format(now));
}

/**
 * F2b: net revenue this year (before VAT) against the 1.8M THB VAT registration
 * threshold. UAT U8: a VAT-registered company sees the revenue only, no threshold.
 */
export function RevenueCard() {
  const { t, locale } = useI18n();
  const year = businessYear();
  const { data } = useRevenueSummary(year);
  if (!data) return null;
  const pct = Math.min(Number(data.threshold_percent), 100);
  const bar = data.level === "over" ? "var(--danger)" : data.level === "warning" ? "var(--warning)" : "var(--accent)";
  const threshold = data.vat_registered !== true;
  return (
    <section
      aria-label={t("invoices.revenueTitle")}
      className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="wc-section-label">{t("invoices.revenueTitle")}</h2>
        <MoneyDisplay value={data.net_revenue} className="text-[18px] font-semibold" />
      </div>
      {threshold ? (
        <>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
            aria-label={t("invoices.revenueTitle")}
            className="h-2 overflow-hidden rounded-full bg-[var(--surface-sunken)]"
          >
            <div className="h-full rounded-full" style={{ width: `${pct}%`, background: bar }} />
          </div>
          <p className="text-[13px]">
            {t("invoices.revenueBody", {
              net: formatMoney(data.net_revenue),
              limit: formatMoney(data.vat_threshold),
              percent: data.threshold_percent,
            })}
          </p>
        </>
      ) : null}
      <p className="text-[12px] text-[var(--muted)]">{t("invoices.revenueNote", { year: displayYear(data.year, locale) })}</p>
      {data.received_total ? (
        <p className="text-[13px]">{t("invoices.receivedThisYear", { amount: formatMoney(data.received_total) })}</p>
      ) : null}
      {threshold && data.level === "warning" ? <Banner tone="warning" title={t("invoices.revenueWarning")} /> : null}
      {threshold && data.level === "over" ? <Banner tone="danger" title={t("invoices.revenueOver")} /> : null}
    </section>
  );
}

/** F4b: money in (receipts) against money out (payment vouchers) this year, cash only. */
export function CashFlowCard() {
  const { t, locale } = useI18n();
  const year = businessYear();
  const { data } = useRevenueSummary(year);
  if (!data || data.cash_in_total === undefined || data.cash_out_total === undefined) return null;
  const net = data.net_cash ?? "0.00";
  const negative = net.startsWith("-");
  return (
    <section
      aria-label={t("invoices.cashTitle")}
      className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h2 className="wc-section-label">{t("invoices.cashTitle")}</h2>
      <dl className="flex flex-col gap-1 text-[13px]">
        <div className="flex items-baseline justify-between gap-2">
          <dt>{t("invoices.cashIn")}</dt>
          <dd><MoneyDisplay value={data.cash_in_total} /></dd>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <dt>{t("invoices.cashOut")}</dt>
          <dd><MoneyDisplay value={data.cash_out_total} /></dd>
        </div>
        <div className="flex items-baseline justify-between gap-2 border-t border-[var(--border)] pt-1 font-semibold">
          <dt>{t("invoices.cashNet")}</dt>
          <dd className={negative ? "text-[var(--danger)]" : undefined}><MoneyDisplay value={net} className="text-[18px]" /></dd>
        </div>
      </dl>
      <p className="text-[12px] text-[var(--muted)]">{t("invoices.cashNote", { year: displayYear(data.year, locale) })}</p>
    </section>
  );
}
