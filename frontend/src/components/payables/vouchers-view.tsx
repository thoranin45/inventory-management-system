"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import { useSession } from "@/components/session-provider";
import { FileCount } from "@/components/documents/attachments";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/states";
import { FinanceStatusBadge } from "@/components/invoices/doc-parts";
import { useOpenFromUrl } from "@/components/invoices/finance-drawers";
import { methodLabel } from "@/components/payments/payment-parts";
import { startTrail } from "@/lib/doc-trail";
import { VOUCHER_FILTER_TABS, type VoucherRow } from "@/lib/api/schemas/payables";
import { isAdmin } from "@/lib/auth/permissions";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useListParams } from "@/lib/list-params";
import { useVouchers } from "@/lib/query/payables";
import { usePayablesDrawers } from "./payables-drawers";

const TAB_LABEL: Record<(typeof VOUCHER_FILTER_TABS)[number], MessageKey> = {
  all: "orders.tabAll",
  ISSUED: "status.ISSUED",
  VOID: "status.VOID",
};

/** F4b: payment vouchers (Admin only). A voucher is issued as soon as it is recorded. */
export function VouchersView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const sp = useSearchParams();
  const { state, setSearch, setPage, setFilter, cycleSort } = useListParams({
    sortOrder: "desc",
    filter: "all",
    filterKey: "status",
  });
  const filter = (VOUCHER_FILTER_TABS as readonly string[]).includes(state.filter ?? "") ? state.filter! : "all";
  const query = React.useMemo(
    () => ({
      page: state.page,
      page_size: state.pageSize,
      search: state.search || undefined,
      status: filter === "all" ? undefined : filter,
      sort_by: state.sortBy || undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    }),
    [state.page, state.pageSize, state.search, state.sortBy, state.sortOrder, filter],
  );
  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = useVouchers(query, admin);
  const { openVoucher, openPay, drawers } = usePayablesDrawers();
  useOpenFromUrl(admin ? sp.get("open") : null, openVoucher);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("payables.vouchersTitle")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const columns: Column<VoucherRow>[] = [
    {
      key: "number",
      header: t("payments.colNumber"),
      sortField: "voucher_number",
      cell: (r) => (
        <span className="whitespace-nowrap">
          <span className="mono font-medium">{r.voucher_number}</span>
          <FileCount n={r.attachment_count} />
        </span>
      ),
    },
    { key: "supplier", header: t("payables.supplier"), cell: (r) => <span>{r.supplier_name ?? "—"}</span> },
    {
      key: "date",
      header: t("payables.paidDate"),
      sortField: "paid_date",
      secondary: true,
      cell: (r) => <span className="mono text-[var(--muted)]">{formatDocDate(r.paid_date, locale)}</span>,
    },
    { key: "method", header: t("payments.method"), secondary: true, cell: (r) => <span>{methodLabel(t, r.method)}</span> },
    { key: "status", header: t("sales.colStatus"), sortField: "status", cell: (r) => <FinanceStatusBadge status={r.status} /> },
    {
      key: "amount",
      header: t("payables.cashPaid"),
      sortField: "settled_total",
      align: "right",
      cell: (r) => <MoneyDisplay value={r.amount_total} />,
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("payables.vouchersTitle")}
        subtitle={data ? t("payables.vouchersSubtitle", { n: data.pagination.total_items }) : t("payables.loadingVouchers")}
        actions={<Button variant="primary" onClick={() => openPay(null)}>{t("payables.payBills")}</Button>}
      />
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("payables.vouchersFilterLabel")}
          options={VOUCHER_FILTER_TABS.map((key) => ({ key, label: t(TAB_LABEL[key]) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput
          value={state.search}
          onCommit={setSearch}
          placeholder={t("payables.vouchersSearchPlaceholder")}
          ariaLabel={t("payables.vouchersSearchLabel")}
          className="max-w-[320px]"
        />
      </div>
      <DataTable<VoucherRow>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(r) => String(r.id)}
        onRowActivate={(r) => {
          startTrail("PAYMENT_VOUCHER");
          openVoucher(r.id);
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("payables.vouchersEmpty")}
        sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
        onSort={cycleSort}
        tabletLayout="table"
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.page_size,
                totalItems: data.pagination.total_items,
                totalPages: data.pagination.total_pages,
                onPageChange: setPage,
              }
            : undefined
        }
        renderCard={(r) => ({
          title: (
            <>
              <span className="mono">{r.voucher_number}</span>
              <FileCount n={r.attachment_count} />
            </>
          ),
          badge: <FinanceStatusBadge status={r.status} />,
          meta: (
            <>
              <span>{r.supplier_name ?? "—"}</span>
              <span>
                <MoneyDisplay value={r.amount_total} className="font-medium" />
              </span>
              <span>{formatDocDate(r.paid_date, locale)}</span>
            </>
          ),
        })}
      />
      {drawers}
    </div>
  );
}
