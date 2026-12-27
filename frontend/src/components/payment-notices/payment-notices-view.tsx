"use client";

import * as React from "react";

import { useSession } from "@/components/session-provider";
import { DataTable, type Column } from "@/components/ui/data-table";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { NOTICE_STATUSES, NOTICE_TONE, type PaymentNotice } from "@/lib/api/schemas/payment-notices";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { usePaymentNotices } from "@/lib/query/payment-notices";
import { PaymentNoticeDrawer } from "./payment-notice-drawer";

const TABS = [...NOTICE_STATUSES, "all"] as const;

/** Slips customers sent, waiting for someone to find the money in the bank (Admin only). */
export function PaymentNoticesView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { state, setSearch, setPage, setFilter } = useListParams({ filter: "WAITING", filterKey: "status" });
  const filter = TABS.find((tab) => tab === state.filter) ?? "WAITING";
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = usePaymentNotices(
    { page: state.page, page_size: state.pageSize, search: state.search || undefined, status: filter === "all" ? undefined : filter },
    admin,
  );
  const [noticeId, setNoticeId] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState(false);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("paymentNotices.title")} />
        <EmptyState title={t("integrations.adminsOnlyTitle")} message={t("paymentNotices.adminsOnlyBody")} />
      </div>
    );
  }

  const customer = (row: PaymentNotice) => <span className="font-medium">{row.customer_name ?? "—"}</span>;
  const about = (row: PaymentNotice) => <span className="mono">{row.sales_order?.number ?? row.invoices.map((i) => i.number).join(", ")}</span>;
  const sent = (row: PaymentNotice) => <span className="tnum whitespace-nowrap">{formatBusinessDateTime(row.created_at, locale)}</span>;
  const status = (row: PaymentNotice) => <StatusBadge tone={NOTICE_TONE[row.status]} label={t(`paymentNotices.st_${row.status}`)} />;
  const outcome = (row: PaymentNotice) =>
    row.status === "WAITING" ? (
      <span className={row.money_in_count ? "font-medium text-[var(--success)]" : "text-[var(--muted)]"}>{t(row.money_in_count ? "paymentNotices.found" : "paymentNotices.notFound")}</span>
    ) : (
      <span className="break-words">{row.receipt ? <span className="mono">{row.receipt.number}</span> : (row.refuse_reason ?? t("paymentNotices.marked"))}</span>
    );
  const columns: Column<PaymentNotice>[] = [
    { key: "sent", header: t("paymentNotices.colSent"), cell: sent },
    { key: "customer", header: t("paymentNotices.colCustomer"), cell: customer },
    { key: "about", header: t("paymentNotices.colFor"), cell: about },
    { key: "amount", header: t("paymentNotices.colAmount"), cell: (row) => <MoneyDisplay value={row.amount} />, align: "right" },
    { key: "status", header: t("paymentNotices.colStatus"), cell: status },
    { key: "outcome", header: t("paymentNotices.colBank"), cell: outcome },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("paymentNotices.title")} subtitle={t("paymentNotices.subtitle")} />
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("paymentNotices.filterLabel")}
          options={TABS.map((key) => ({ key, label: t(key === "all" ? "orders.tabAll" : `paymentNotices.st_${key}`) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput value={state.search} onCommit={setSearch} placeholder={t("paymentNotices.searchPlaceholder")} ariaLabel={t("paymentNotices.searchLabel")} className="max-w-[320px]" />
      </div>
      <DataTable<PaymentNotice>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(row) => String(row.id)}
        onRowActivate={(row) => {
          setNoticeId(row.id);
          setOpen(true);
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={error ?? undefined}
        onRetry={() => void refetch()}
        emptyMessage={t(filter === "WAITING" && !state.search ? "paymentNotices.emptyWaiting" : "paymentNotices.empty")}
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
        renderCard={(row) => ({
          title: (
            <span className="flex flex-wrap items-baseline justify-between gap-2">
              {customer(row)}
              <MoneyDisplay value={row.amount} className="font-semibold" />
            </span>
          ),
          badge: status(row),
          meta: (
            <>
              {sent(row)}
              {about(row)}
              {outcome(row)}
            </>
          ),
        })}
      />
      <PaymentNoticeDrawer id={noticeId} open={open} onOpenChange={setOpen} />
    </div>
  );
}
