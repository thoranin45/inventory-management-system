"use client";

import * as React from "react";
import { Download } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { inputCls } from "@/components/invoices/doc-parts";
import { daysBetween, MAX_RANGE_DAYS, previousMonth, type PackSheet } from "@/lib/api/schemas/accounting-pack";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate, formatQty } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useAccountingPack } from "@/lib/query/accounting-pack";
import { useReportExport } from "@/lib/query/reports";

const SHEET_LABEL: Record<PackSheet, MessageKey> = {
  invoices: "accountingPack.docInvoices",
  adjustments: "accountingPack.docAdjustments",
  receipts: "accountingPack.docReceipts",
  bills: "accountingPack.docBills",
  vouchers: "accountingPack.docVouchers",
};

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
      <span className="text-[var(--muted)]">{label}</span>
      <MoneyDisplay value={value} className={strong ? "font-semibold" : undefined} />
    </div>
  );
}

/** F5: preview a period's finance documents and download them as one workbook (Admin only). */
export function AccountingPackView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const lastMonth = React.useMemo(() => previousMonth(businessToday()), []);
  const [from, setFrom] = React.useState(lastMonth[0]);
  const [to, setTo] = React.useState(lastMonth[1]);
  const span = daysBetween(from, to);
  const rangeOk = span >= 0 && span < MAX_RANGE_DAYS;
  const { data, isLoading, isError, error, refetch, isFetching } = useAccountingPack(from, to, admin && rangeOk);
  const exporter = useReportExport();
  const caption = data
    ? t("accountingPack.caption", { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) })
    : "";

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("accountingPack.title")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const cell = "px-3 py-2 text-right tabular-nums";
  const isLastMonth = from === lastMonth[0] && to === lastMonth[1];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("accountingPack.title")}
        subtitle={t("accountingPack.subtitle")}
        actions={
          <Button
            variant="primary"
            disabled={exporter.running || !rangeOk}
            onClick={() => void exporter.run("/api/bff/accounting-pack/export", { date_from: from, date_to: to })}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("accountingPack.export")}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-[180px] flex-col gap-1" htmlFor="pack-from">
          <span className="text-[12px] font-semibold text-[var(--muted)]">{t("accountingPack.from")}</span>
          <input id="pack-from" type="date" className={inputCls} value={from} max={to}
            onChange={(e) => e.currentTarget.value && setFrom(e.currentTarget.value)} />
        </label>
        <label className="flex w-[180px] flex-col gap-1" htmlFor="pack-to">
          <span className="text-[12px] font-semibold text-[var(--muted)]">{t("accountingPack.to")}</span>
          <input id="pack-to" type="date" className={inputCls} value={to} min={from}
            onChange={(e) => e.currentTarget.value && setTo(e.currentTarget.value)} />
        </label>
        <Button variant="secondary" disabled={isLastMonth}
          onClick={() => { setFrom(lastMonth[0]); setTo(lastMonth[1]); }}>
          {t("accountingPack.lastMonth")}
        </Button>
      </div>

      {!rangeOk ? (
        <Banner tone="warning" title={t("accountingPack.rangeTooLong")} />
      ) : isLoading ? (
        <LoadingState label={t("accountingPack.loading")} />
      ) : isError || !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <>
          {/* Phone layout (like UAT U4): one card per document type, so the total and the WHT
              are never off-screen (UI-QA-1). */}
          <ul className="flex flex-col gap-2 sm:hidden" aria-label={caption}>
            {data.documents.map((doc) => (
              <li key={doc.sheet} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-medium">{t(SHEET_LABEL[doc.sheet])}</span>
                  <MoneyDisplay value={doc.total} className="font-semibold" />
                </div>
                <div className="mt-1 flex flex-wrap justify-between gap-x-3 text-[12px] text-[var(--muted)]">
                  <span>
                    {t("accountingPack.issued")} {doc.issued}
                    {doc.void > 0 ? <> · {t("accountingPack.void")} {doc.void}</> : null}
                  </span>
                  {doc.wht != null ? <span>{t("accountingPack.wht")} <MoneyDisplay value={doc.wht} /></span> : null}
                </div>
              </li>
            ))}
          </ul>
          <ScrollRegion label={caption}
            className="hidden overflow-x-auto rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] sm:block"
            aria-busy={isFetching}>
            <table className="w-full border-collapse text-[13px]">
              <caption className="sr-only">{caption}</caption>
              <thead>
                <tr className="border-b border-[var(--border)] text-[12px] text-[var(--muted)]">
                  <th scope="col" className="px-3 py-2 text-left font-semibold">{t("accountingPack.document")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("accountingPack.issued")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("accountingPack.void")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("accountingPack.total")}</th>
                  <th scope="col" className={`${cell} font-semibold`}>{t("accountingPack.wht")}</th>
                </tr>
              </thead>
              <tbody>
                {data.documents.map((doc) => (
                  <tr key={doc.sheet} className="border-b border-[var(--border)] last:border-b-0">
                    <th scope="row" className="px-3 py-2 text-left font-medium">{t(SHEET_LABEL[doc.sheet])}</th>
                    <td className={cell}>{doc.issued}</td>
                    <td className={cell}>{doc.void > 0 ? doc.void : <span className="text-[var(--faint)]">—</span>}</td>
                    <td className={`${cell} font-semibold`}><MoneyDisplay value={doc.total} /></td>
                    <td className={cell}>
                      {doc.wht != null ? <MoneyDisplay value={doc.wht} /> : <span className="text-[var(--faint)]">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2">
              <Line label={t("accountingPack.whtByUs")} value={data.wht_withheld_by_us} />
              <Line label={t("accountingPack.whtFromUs")} value={data.wht_withheld_from_us} />
              <Line label={t("accountingPack.inventoryValue")} value={data.inventory_value} strong />
            </section>
            <section className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2">
              <Line label={t("accountingPack.revenue")} value={data.gross_profit.revenue} />
              <Line label={t("accountingPack.cogs")} value={data.gross_profit.cogs} />
              <Line label={t("accountingPack.grossProfit")} value={data.gross_profit.gross_profit} strong />
            </section>
          </div>
          {Number(data.inventory_unknown_quantity) > 0 ? (
            <Banner tone="warning" title={t("accountingPack.unknownCost", { qty: formatQty(data.inventory_unknown_quantity) })} />
          ) : null}
        </>
      )}
      <p className="text-[12px] text-[var(--muted)]">{t("accountingPack.note")}</p>
    </div>
  );
}
