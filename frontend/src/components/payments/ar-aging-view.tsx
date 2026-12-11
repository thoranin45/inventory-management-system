"use client";

import * as React from "react";
import Link from "next/link";
import { Download } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { DateInput } from "@/components/ui/date-input";
import { agingPresets } from "@/components/payments/aging-presets";
import { AGING_BUCKETS, type AgingBucket } from "@/lib/api/schemas/payments";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useArAging } from "@/lib/query/payments";
import { useReportExport } from "@/lib/query/reports";

export const BUCKET_LABEL: Record<AgingBucket, MessageKey> = {
  not_due: "aging.notDue",
  days_1_30: "aging.days1to30",
  days_31_60: "aging.days31to60",
  days_61_90: "aging.days61to90",
  days_over_90: "aging.over90",
};

export type AgingCardRow = {
  key: string | number;
  name: string;
  href: string;
  total: string;
  amounts: Record<AgingBucket, string>;
};

/**
 * Phone layout of an aging table (UAT U4): one card per party with the total and only the
 * buckets that hold money, so nothing important sits off-screen.
 */
export function AgingCards({ rows, total, label }: { rows: AgingCardRow[]; total: string; label: string }) {
  const t = useT();
  return (
    <ul className="flex flex-col gap-2 sm:hidden" aria-label={label}>
      {rows.map((row) => (
        <li key={row.key} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]">
          <div className="flex items-baseline justify-between gap-3">
            <Link className="min-w-0 truncate font-medium underline" href={row.href}>{row.name}</Link>
            <MoneyDisplay value={row.total} className="font-semibold" />
          </div>
          {AGING_BUCKETS.filter((b) => row.amounts[b] !== "0.00").map((b) => (
            <div key={b} className="flex items-baseline justify-between gap-3 text-[12px] text-[var(--muted)]">
              <span className={b === "not_due" ? undefined : "text-[var(--warning)]"}>{t(BUCKET_LABEL[b])}</span>
              <MoneyDisplay value={row.amounts[b]} />
            </div>
          ))}
        </li>
      ))}
      <li className="flex items-baseline justify-between gap-3 px-3 py-2 text-[13px] font-semibold">
        <span>{t("aging.total")}</span>
        <MoneyDisplay value={total} />
      </li>
    </ul>
  );
}

export function amountsOf(row: Record<AgingBucket, string>): Record<AgingBucket, string> {
  return Object.fromEntries(AGING_BUCKETS.map((b) => [b, row[b]])) as Record<AgingBucket, string>;
}

/** F3b: accounts receivable aging by customer (Admin only), with an xlsx export. */
export function ArAgingView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const [asOf, setAsOf] = React.useState(businessToday);
  const { data, isLoading, isError, error, refetch, isFetching } = useArAging(asOf, admin);
  const exporter = useReportExport();
  const presets = React.useMemo(() => agingPresets(t), [t]);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("aging.title")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("aging.title")}
        subtitle={t("aging.subtitle")}
        actions={
          <Button
            variant="secondary"
            disabled={exporter.running}
            onClick={() => void exporter.run("/api/bff/invoices/ar-aging/export", { as_of: asOf })}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("aging.export")}
          </Button>
        }
      />
      <div className="flex w-[220px] flex-col gap-1">
        <label htmlFor="aging-as-of" className="text-[12px] font-semibold text-[var(--muted)]">{t("aging.asOf")}</label>
        <DateInput id="aging-as-of" value={asOf} onChange={(v) => v && setAsOf(v)} presets={presets} describedBy="aging-as-of-hint" />
        <span id="aging-as-of-hint" className="text-[12px] text-[var(--muted)]">{t("aging.asOfHint")}</span>
      </div>

      {isLoading ? (
        <LoadingState label={t("aging.loading")} />
      ) : isError || !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data.rows.length === 0 ? (
        <EmptyState title={t("aging.emptyTitle")} message={t("aging.emptyBody", { date: formatDocDate(data.as_of, locale) })} />
      ) : (
        <>
        <AgingCards
          label={t("aging.caption", { date: formatDocDate(data.as_of, locale) })}
          total={data.totals.total}
          rows={data.rows.map((row) => ({
            key: row.customer_id,
            name: row.customer_name ?? `#${row.customer_id}`,
            href: `/invoices?status=OPEN&search=${encodeURIComponent(row.customer_name ?? "")}`,
            total: row.total,
            amounts: amountsOf(row),
          }))}
        />
        {/* No fixed min-width, so Total stays on screen on a tablet (UI-QA-1); very wide amounts
            still scroll sideways. */}
        <div
          className="hidden overflow-x-auto rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] sm:block"
          aria-busy={isFetching}
        >
          <table className="w-full border-collapse text-[13px]">
            <caption className="sr-only">{t("aging.caption", { date: formatDocDate(data.as_of, locale) })}</caption>
            <thead>
              <tr className="border-b border-[var(--border)] text-[12px] text-[var(--muted)]">
                <th scope="col" className="px-3 py-2 text-left font-semibold">{t("payments.customer")}</th>
                <th scope="col" className={`${cell} font-semibold`}>{t("aging.invoices")}</th>
                {AGING_BUCKETS.map((b) => (
                  <th key={b} scope="col" className={`${cell} font-semibold`}>{t(BUCKET_LABEL[b])}</th>
                ))}
                <th scope="col" className={`${cell} font-semibold`}>{t("aging.total")}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.customer_id} className="border-b border-[var(--border)] last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    <Link className="underline" href={`/invoices?status=OPEN&search=${encodeURIComponent(row.customer_name ?? "")}`}>
                      {row.customer_name ?? `#${row.customer_id}`}
                    </Link>
                    {row.oldest_due_date ? (
                      <div className="text-[11px] font-normal text-[var(--muted)]">
                        {t("aging.oldestDue", { date: formatDocDate(row.oldest_due_date, locale) })}
                      </div>
                    ) : null}
                  </th>
                  <td className={cell}>{row.invoice_count}</td>
                  {AGING_BUCKETS.map((b) => (
                    <td key={b} className={cell}>
                      {row[b] === "0.00" ? <span className="text-[var(--faint)]">—</span> : <MoneyDisplay value={row[b]} />}
                    </td>
                  ))}
                  <td className={`${cell} font-semibold`}><MoneyDisplay value={row.total} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[var(--border-strong)] font-semibold">
                <th scope="row" className="px-3 py-2 text-left">{t("aging.total")}</th>
                <td className={cell}>{data.totals.invoice_count}</td>
                {AGING_BUCKETS.map((b) => (
                  <td key={b} className={cell}><MoneyDisplay value={data.totals[b]} /></td>
                ))}
                <td className={cell}><MoneyDisplay value={data.totals.total} /></td>
              </tr>
            </tfoot>
          </table>
        </div>
        </>
      )}
      <p className="text-[12px] text-[var(--muted)]">{t("aging.note")}</p>
    </div>
  );
}
