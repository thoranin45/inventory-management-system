"use client";

import * as React from "react";

import { DataTable, type Column } from "@/components/ui/data-table";
import { MoneyDisplay, QuantityDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import { ReportShell } from "./report-shell";
import { ReportsFilterBar } from "./reports-filter-bar";
import { MiniBars } from "./mini-bars";
import { useSalesChart, useSalesReport, useSalesSummary } from "@/lib/query/reports";
import { useReportParams } from "@/lib/reports/use-report-params";
import { SO_STATUSES, SO_STATUS_LABEL, type SalesOrderRow } from "@/lib/api/schemas/sales";
import { formatIsoDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { statusText } from "@/lib/reports/report-copy";

const FILTERS = ["search", "status", "date_from", "date_to"] as const;
const CONTROLS = [...FILTERS, "page", "page_size"] as const;
/** Days in the chart: two weeks, or the whole month when a range asks for it. */
const CHART_DAYS = 14;
const CHART_DAYS_IN_RANGE = 31;

export function SalesReport() {
  const { t, locale } = useI18n();
  const rp = useReportParams([...CONTROLS], { page_size: 25 });
  // the list, the totals, the chart and the workbook all follow these
  const filters = {
    search: rp.values.search || undefined,
    status: rp.values.status || undefined,
    date_from: rp.values.date_from || undefined,
    date_to: rp.values.date_to || undefined,
  };
  const q = useSalesReport({ ...filters, page: rp.page, page_size: rp.pageSize });
  const summary = useSalesSummary(filters);
  const chart = useSalesChart(filters);
  const days = chart.data?.slice(-(filters.date_from ? CHART_DAYS_IN_RANGE : CHART_DAYS)) ?? [];

  const rows = q.data?.data.items ?? [];
  const pg = q.data?.data.pagination;

  const columns: Column<SalesOrderRow>[] = [
    { key: "so", header: t("reports.colSo"), cell: (r) => <span className="mono">{r.so_number}</span> },
    { key: "customer", header: t("reports.colCustomer"), cell: (r) => <span className="font-medium">{r.customer_name ?? t("reports.customerFallback", { id: r.customer_id ?? "—" })}</span> },
    { key: "status", header: t("reports.colStatus"), cell: (r) => <StatusBadge status={r.status} /> },
    { key: "items", header: t("reports.colLines"), align: "right", secondary: true, cell: (r) => <span className="tnum">{r.item_count}</span> },
    { key: "qty", header: t("reports.colTotalQty"), align: "right", cell: (r) => <QuantityDisplay value={r.total_quantity} /> },
    { key: "amount", header: t("reports.colTotalAmount"), align: "right", cell: (r) => <MoneyDisplay value={r.total_amount} className="font-semibold" /> },
    { key: "created", header: t("reports.colCreated"), secondary: true, cell: (r) => <span className="mono text-[var(--muted)]">{formatIsoDate(r.created_at, locale)}</span> },
  ];

  return (
    <ReportShell
      slug="sales"
      query={q}
      isEmpty={rows.length === 0}
      emptyMessage={t("reports.emptySales")}
      exportPath="/api/bff/reports/export/sales"
      exportQuery={filters}
      filters={
        <ReportsFilterBar
          controls={[...FILTERS]}
          searchPlaceholder={t("reports.phSales")}
          statusOptions={SO_STATUSES.map((s) => ({ value: s, label: statusText(t, s, SO_STATUS_LABEL) }))}
          values={rp.values}
          onChange={rp.setParams}
          onClear={rp.clearFilters}
        />
      }
    >
      <div className="flex flex-col gap-4">
        {summary.data ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-baseline gap-1 rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--muted)]">
              <span className="tnum text-[15px] font-semibold text-[var(--foreground)]">{summary.data.total_orders}</span>
              {t("reports.ordersSold")}
            </span>
            <span className="inline-flex items-baseline gap-1 rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--muted)]">
              <span className="tnum text-[15px] font-semibold text-[var(--foreground)]">{formatMoney(summary.data.total_sales_amount)}</span>
              {t("reports.salesAmount")}
            </span>
            <span className="text-[12px] text-[var(--muted)]">{t("reports.salesCountedHint")}</span>
          </div>
        ) : null}
        {days.length > 1 ? (
          <MiniBars
            twoColumns
            title={t("reports.salesByDay", { n: days.length })}
            data={days.map((d) => ({ label: formatIsoDate(d.date, locale), value: d.sales, hint: t(d.orders === 1 ? "reports.ordersOne" : "reports.ordersMany", { n: d.orders }) }))}
            format={(v) => formatMoney(v)}
          />
        ) : null}
        <DataTable<SalesOrderRow>
          columns={columns}
          rows={rows}
          getRowKey={(r) => String(r.id)}
          isFetching={q.isFetching}
          isSwitching={q.isPlaceholderData}
          pagination={
            pg
              ? { page: pg.page, pageSize: pg.page_size, totalItems: pg.total_items, totalPages: pg.total_pages, onPageChange: rp.setPage }
              : undefined
          }
          renderCard={(r) => ({
            title: r.customer_name ?? r.so_number,
            badge: <StatusBadge status={r.status} />,
            meta: (
              <>
                <span className="mono">{r.so_number}</span>
                <span>
                  {t("reports.qty")} <QuantityDisplay value={r.total_quantity} className="font-medium" />
                </span>
                <span>
                  <MoneyDisplay value={r.total_amount} className="font-medium" />
                </span>
                <span className="mono text-[var(--faint)]">{formatIsoDate(r.created_at, locale)}</span>
              </>
            ),
          })}
        />
      </div>
    </ReportShell>
  );
}
