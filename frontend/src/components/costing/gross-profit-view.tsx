"use client";

import * as React from "react";
import Link from "next/link";
import { Download } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay, QuantityDisplay } from "@/components/ui/quantity-display";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { inputCls } from "@/components/invoices/doc-parts";
import { costIncomplete, PROFIT_GROUPS, type ProfitGroup, type ProfitRow } from "@/lib/api/schemas/costing";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useGrossProfit } from "@/lib/query/costing";
import { useReportExport } from "@/lib/query/reports";

const GROUP_LABEL: Record<ProfitGroup, MessageKey> = {
  month: "profit.byMonth",
  customer: "profit.byCustomer",
  product: "profit.byProduct",
  invoice: "profit.byInvoice",
};

/** First day of the business year of `today` (YYYY-01-01). */
export function startOfYear(today: string): string {
  return `${today.slice(0, 4)}-01-01`;
}

function Margin({ value }: { value: string | null | undefined }) {
  if (value == null) return <span className="text-[var(--faint)]">—</span>;
  const negative = value.startsWith("-");
  return <span className={negative ? "text-[var(--danger)]" : undefined}>{value}%</span>;
}

function Profit({ value }: { value: string }) {
  return <MoneyDisplay value={value} className={value.startsWith("-") ? "text-[var(--danger)]" : undefined} />;
}

/** F4a: gross profit of issued invoices by month, customer, product or invoice (Admin only). */
export function GrossProfitView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const today = React.useMemo(() => businessToday(), []);
  const [from, setFrom] = React.useState(() => startOfYear(today));
  const [to, setTo] = React.useState(today);
  const [group, setGroup] = React.useState<ProfitGroup>("month");
  const query = { date_from: from, date_to: to, group_by: group };
  const rangeOk = from <= to;
  const { data, isLoading, isError, error, refetch, isFetching } = useGrossProfit(query, admin && rangeOk);
  const exporter = useReportExport();

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("profit.title")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const cell = "px-3 py-2 text-right tabular-nums";
  const label = (row: ProfitRow) => {
    if (group === "invoice") {
      return (
        <Link className="mono underline" href={`/invoices?open=${encodeURIComponent(row.key)}`}>
          {row.label ?? `#${row.key}`}
        </Link>
      );
    }
    return row.label ?? `#${row.key}`;
  };
  const sub = (row: ProfitRow) =>
    group === "product" ? row.sku : group === "invoice" ? `${formatDocDate(row.issue_date, locale)} · ${row.customer_name ?? "—"}` : null;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("profit.title")}
        subtitle={t("profit.subtitle")}
        actions={
          <Button
            variant="secondary"
            disabled={exporter.running || !rangeOk}
            onClick={() => void exporter.run("/api/bff/invoices/gross-profit/export", query)}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("profit.export")}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-[180px] flex-col gap-1" htmlFor="profit-from">
          <span className="text-[12px] font-semibold text-[var(--muted)]">{t("profit.from")}</span>
          <input id="profit-from" type="date" className={inputCls} value={from} max={to}
            onChange={(e) => e.currentTarget.value && setFrom(e.currentTarget.value)} />
        </label>
        <label className="flex w-[180px] flex-col gap-1" htmlFor="profit-to">
          <span className="text-[12px] font-semibold text-[var(--muted)]">{t("profit.to")}</span>
          <input id="profit-to" type="date" className={inputCls} value={to} min={from}
            onChange={(e) => e.currentTarget.value && setTo(e.currentTarget.value)} />
        </label>
        <FilterStrip
          ariaLabel={t("profit.groupLabel")}
          options={PROFIT_GROUPS.map((key) => ({ key, label: t(GROUP_LABEL[key]) }))}
          value={group}
          onChange={(key) => setGroup(key as ProfitGroup)}
        />
      </div>

      {isLoading ? (
        <LoadingState label={t("profit.loading")} />
      ) : isError || !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data.rows.length === 0 ? (
        <EmptyState title={t("profit.emptyTitle")}
          message={t("profit.emptyBody", { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) })} />
      ) : (
        <>
          {costIncomplete(data.totals.cost_missing_quantity) ? (
            <Banner tone="warning" title={t("profit.missingBanner", { qty: data.totals.cost_missing_quantity })} />
          ) : null}
          {/* Phone layout (UAT U4): one card per row so profit and margin are never off-screen. */}
          <ul className="flex flex-col gap-2 sm:hidden"
            aria-label={t("profit.caption", { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) })}>
            {data.rows.map((row) => (
              <li key={row.key} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-medium">{label(row)}</span>
                  <span className="font-semibold"><Profit value={row.gross_profit} /></span>
                </div>
                {sub(row) ? <div className="text-[11px] text-[var(--muted)]">{sub(row)}</div> : null}
                <div className="mt-1 flex flex-wrap justify-between gap-x-3 text-[12px] text-[var(--muted)]">
                  <span>{t("profit.revenue")} <MoneyDisplay value={row.revenue} /></span>
                  <span>{t("profit.cogs")} <MoneyDisplay value={row.cogs} /></span>
                  <span>{t("profit.margin")} <Margin value={row.margin_percent} /></span>
                </div>
              </li>
            ))}
            <li className="flex items-baseline justify-between gap-3 px-3 py-2 text-[13px] font-semibold">
              <span>{t("profit.total")}</span>
              <Profit value={data.totals.gross_profit} />
            </li>
          </ul>
          {/* No fixed min-width, so the table fits a tablet (UI-QA-1). Very wide amounts still
              scroll sideways, and then the box takes keyboard focus. */}
          <ScrollRegion
            label={t("profit.caption", { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) })}
            className="hidden overflow-x-auto rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] sm:block"
            aria-busy={isFetching}>
            <table className="w-full border-collapse text-[13px]">
              <caption className="sr-only">
                {t("profit.caption", { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) })}
              </caption>
              <thead>
                <tr className="border-b border-[var(--border)] text-[12px] text-[var(--muted)]">
                  <th scope="col" className="px-3 py-2 text-left font-semibold">{t(GROUP_LABEL[group])}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.invoices")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.quantity")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.revenue")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.cogs")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.profit")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.margin")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("profit.missing")}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.key} className="border-b border-[var(--border)] last:border-b-0">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {label(row)}
                      {sub(row) ? <div className="text-[11px] font-normal text-[var(--muted)]">{sub(row)}</div> : null}
                    </th>
                    <td className={cell}>{row.invoice_count}</td>
                    <td className={cell}><QuantityDisplay value={row.quantity} /></td>
                    <td className={cell}><MoneyDisplay value={row.revenue} /></td>
                    <td className={cell}><MoneyDisplay value={row.cogs} /></td>
                    <td className={`${cell} font-semibold`}><Profit value={row.gross_profit} /></td>
                    <td className={cell}><Margin value={row.margin_percent} /></td>
                    <td className={cell}>
                      {costIncomplete(row.cost_missing_quantity)
                        ? <span className="text-[var(--warning)]"><QuantityDisplay value={row.cost_missing_quantity} /></span>
                        : <span className="text-[var(--faint)]">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-[var(--border-strong)] font-semibold">
                  <th scope="row" className="px-3 py-2 text-left">{t("profit.total")}</th>
                  <td className={cell}>{data.totals.invoice_count}</td>
                  <td className={cell} />
                  <td className={cell}><MoneyDisplay value={data.totals.revenue} /></td>
                  <td className={cell}><MoneyDisplay value={data.totals.cogs} /></td>
                  <td className={cell}><Profit value={data.totals.gross_profit} /></td>
                  <td className={cell}><Margin value={data.totals.margin_percent} /></td>
                  <td className={cell}>
                    {costIncomplete(data.totals.cost_missing_quantity)
                      ? <QuantityDisplay value={data.totals.cost_missing_quantity} /> : null}
                  </td>
                </tr>
              </tfoot>
            </table>
          </ScrollRegion>
        </>
      )}
      <p className="text-[12px] text-[var(--muted)]">{t("profit.note")}</p>
    </div>
  );
}
