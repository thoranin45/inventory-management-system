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
import { PaymentStatusBadge } from "@/components/payments/payment-parts";
import { startTrail } from "@/lib/doc-trail";
import { BILL_FILTER_TABS, billTabQuery, type BillRow } from "@/lib/api/schemas/payables";
import { isAdmin } from "@/lib/auth/permissions";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useListParams } from "@/lib/list-params";
import { useBills } from "@/lib/query/payables";
import { billRef } from "./payables-parts";
import { usePayablesDrawers } from "./payables-drawers";

const TAB_LABEL: Record<(typeof BILL_FILTER_TABS)[number], MessageKey> = {
  all: "orders.tabAll",
  OPEN: "invoices.tabOpen",
  OVERDUE: "status.OVERDUE",
  PAID: "status.PAID",
  DRAFT: "status.DRAFT",
  VOID: "status.VOID",
};

/** F4b: supplier bills (Admin only). */
export function BillsView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const sp = useSearchParams();
  const { state, setSearch, setPage, setFilter, cycleSort } = useListParams({
    sortOrder: "desc",
    filter: "all",
    filterKey: "status",
  });
  const filter = (BILL_FILTER_TABS as readonly string[]).includes(state.filter ?? "") ? state.filter! : "all";
  const query = React.useMemo(
    () => ({
      page: state.page,
      page_size: state.pageSize,
      search: state.search || undefined,
      ...billTabQuery(filter),
      sort_by: state.sortBy || undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    }),
    [state.page, state.pageSize, state.search, state.sortBy, state.sortOrder, filter],
  );
  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = useBills(query, admin);
  const { openBill, openBillForm, openPay, drawers } = usePayablesDrawers();
  useOpenFromUrl(admin ? sp.get("open") : null, openBill);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("payables.billsTitle")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("invoices.adminsOnlyBody")} />
      </div>
    );
  }

  const columns: Column<BillRow>[] = [
    {
      key: "number",
      header: t("payments.colNumber"),
      sortField: "bill_number",
      cell: (r) => (
        <span className="whitespace-nowrap">
          <span className="mono font-medium">{billRef(t, r)}</span>
          <FileCount n={r.attachment_count} />
        </span>
      ),
    },
    { key: "supplier", header: t("payables.supplier"), cell: (r) => <span>{r.supplier_name ?? "—"}</span> },
    {
      key: "their",
      header: t("payables.supplierInvoiceNo"),
      secondary: true,
      cell: (r) => <span className="mono text-[var(--muted)]">{r.supplier_invoice_no ?? "—"}</span>,
    },
    {
      key: "due",
      header: t("payables.dueDate"),
      sortField: "due_date",
      secondary: true,
      cell: (r) => <span className="mono text-[var(--muted)]">{formatDocDate(r.due_date, locale)}</span>,
    },
    { key: "status", header: t("sales.colStatus"), sortField: "status", cell: (r) => <FinanceStatusBadge status={r.status} overdue={r.is_overdue} /> },
    { key: "payment", header: t("payables.colPayment"), secondary: true, cell: (r) => <PaymentStatusBadge status={r.payment_status} /> },
    { key: "total", header: t("payables.grandTotal"), sortField: "grand_total", align: "right", cell: (r) => <MoneyDisplay value={r.grand_total} /> },
    {
      key: "balance",
      header: t("payments.balanceLabel"),
      align: "right",
      cell: (r) => (r.status === "ISSUED" ? <MoneyDisplay value={r.balance} /> : <span className="text-[var(--faint)]">—</span>),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("payables.billsTitle")}
        subtitle={data ? t("payables.billsSubtitle", { n: data.pagination.total_items }) : t("payables.loadingBills")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => openPay(null)}>{t("payables.payBills")}</Button>
            <Button variant="primary" onClick={() => openBillForm(null)}>{t("payables.newBill")}</Button>
          </div>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("payables.billsFilterLabel")}
          options={BILL_FILTER_TABS.map((key) => ({ key, label: t(TAB_LABEL[key]) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput
          value={state.search}
          onCommit={setSearch}
          placeholder={t("payables.billsSearchPlaceholder")}
          ariaLabel={t("payables.billsSearchLabel")}
          className="max-w-[320px]"
        />
      </div>
      <DataTable<BillRow>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(r) => String(r.id)}
        onRowActivate={(r) => {
          startTrail("SUPPLIER_BILL");
          openBill(r.id);
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("payables.billsEmpty")}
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
              <span className="mono">{billRef(t, r)}</span>
              <FileCount n={r.attachment_count} />
            </>
          ),
          badge: <FinanceStatusBadge status={r.status} overdue={r.is_overdue} />,
          meta: (
            <>
              <span>{r.supplier_name ?? "—"}</span>
              <span>
                <MoneyDisplay value={r.status === "ISSUED" ? r.balance : r.grand_total} className="font-medium" />
              </span>
              <span>{formatDocDate(r.due_date, locale)}</span>
            </>
          ),
        })}
      />
      {drawers}
    </div>
  );
}
