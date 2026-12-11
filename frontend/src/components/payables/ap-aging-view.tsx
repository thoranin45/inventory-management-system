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
import { AgingCards, amountsOf, BUCKET_LABEL } from "@/components/payments/ar-aging-view";
import { AGING_BUCKETS } from "@/lib/api/schemas/payments";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useApAging } from "@/lib/query/payables";
import { useReportExport } from "@/lib/query/reports";

/** F4b: accounts payable aging by supplier (Admin only), with an xlsx export. */
export function ApAgingView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const [asOf, setAsOf] = React.useState(businessToday);
  const { data, isLoading, isError, error, refetch, isFetching } = useApAging(asOf, admin);
  const exporter = useReportExport();
  const presets = React.useMemo(() => agingPresets(t), [t]);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("apAging.title")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("apAging.title")}
        subtitle={t("apAging.subtitle")}
        actions={
          <Button
            variant="secondary"
            disabled={exporter.running}
            onClick={() => void exporter.run("/api/bff/supplier-bills/ap-aging/export", { as_of: asOf })}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("aging.export")}
          </Button>
        }
      />
      <div className="flex w-[220px] flex-col gap-1">
        <label htmlFor="ap-aging-as-of" className="text-[12px] font-semibold text-[var(--muted)]">{t("aging.asOf")}</label>
        <DateInput id="ap-aging-as-of" value={asOf} onChange={(v) => v && setAsOf(v)} presets={presets} describedBy="ap-aging-as-of-hint" />
        <span id="ap-aging-as-of-hint" className="text-[12px] text-[var(--muted)]">{t("aging.asOfHint")}</span>
      </div>

      {isLoading ? (
        <LoadingState label={t("apAging.loading")} />
      ) : isError || !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data.rows.length === 0 ? (
        <EmptyState title={t("apAging.emptyTitle")} message={t("apAging.emptyBody", { date: formatDocDate(data.as_of, locale) })} />
      ) : (
        <>
        <AgingCards
          label={t("apAging.caption", { date: formatDocDate(data.as_of, locale) })}
          total={data.totals.total}
          rows={data.rows.map((row) => ({
            key: row.supplier_id,
            name: row.supplier_name ?? `#${row.supplier_id}`,
            href: `/supplier-bills?status=OPEN&search=${encodeURIComponent(row.supplier_name ?? "")}`,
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
            <caption className="sr-only">{t("apAging.caption", { date: formatDocDate(data.as_of, locale) })}</caption>
            <thead>
              <tr className="border-b border-[var(--border)] text-[12px] text-[var(--muted)]">
                <th scope="col" className="px-3 py-2 text-left font-semibold">{t("payables.supplier")}</th>
                <th scope="col" className={`${cell} font-semibold`}>{t("apAging.bills")}</th>
                {AGING_BUCKETS.map((b) => (
                  <th key={b} scope="col" className={`${cell} font-semibold`}>{t(BUCKET_LABEL[b])}</th>
                ))}
                <th scope="col" className={`${cell} font-semibold`}>{t("aging.total")}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.supplier_id} className="border-b border-[var(--border)] last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    <Link className="underline" href={`/supplier-bills?status=OPEN&search=${encodeURIComponent(row.supplier_name ?? "")}`}>
                      {row.supplier_name ?? `#${row.supplier_id}`}
                    </Link>
                    {row.oldest_due_date ? (
                      <div className="text-[11px] font-normal text-[var(--muted)]">
                        {t("aging.oldestDue", { date: formatDocDate(row.oldest_due_date, locale) })}
                      </div>
                    ) : null}
                  </th>
                  <td className={cell}>{row.bill_count}</td>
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
                <td className={cell}>{data.totals.bill_count}</td>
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
      <p className="text-[12px] text-[var(--muted)]">{t("apAging.note")}</p>
    </div>
  );
}
