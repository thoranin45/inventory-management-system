"use client";

import * as React from "react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/states";
import { SHIFT_FILTERS, type ShiftFigures } from "@/lib/api/schemas/counter-sales";
import { isAdmin } from "@/lib/auth/permissions";
import { sumDecimals } from "@/lib/decimal";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { useShifts } from "@/lib/query/counter-sales";
import { DiscountLimitDialog } from "./discount-limit-dialog";
import { ShiftDrawer } from "./shift-drawer";
import { ShiftStatus } from "./shift-status";

/** Everybody's shifts at the counter: who had the drawer, and if the money was right. Admins only. */
export function ShiftsView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { state, setSearch, setPage, setFilter, cycleSort } = useListParams({ sortOrder: "desc", filter: "all", filterKey: "status" });
  const filter = SHIFT_FILTERS.find((f) => f === state.filter) ?? "all";
  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = useShifts(
    {
      page: state.page,
      page_size: state.pageSize,
      search: state.search || undefined,
      status: filter === "all" ? undefined : filter,
      sort_by: state.sortBy ?? undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    },
    admin,
  );
  const [shown, setShown] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState(false);
  const [limit, setLimit] = React.useState(false);

  if (!admin)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("counterShifts.title")} />
        <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("counterShifts.adminsOnly")} />
      </div>
    );

  const when = (iso: string | null) => (iso ? formatBusinessDateTime(iso, locale) : "—");
  const sales = (s: ShiftFigures) => sumDecimals([s.cash_sales, s.transfer_sales], 2);
  const columns: Column<ShiftFigures>[] = [
    { key: "person", header: t("counterShifts.colPerson"), sortField: "username", cell: (s) => <span className="font-medium">{s.username}</span> },
    { key: "opened", header: t("counterShifts.colOpened"), sortField: "opened_at", cell: (s) => <span className="tnum whitespace-nowrap">{when(s.opened_at)}</span> },
    { key: "closed", header: t("counterShifts.colClosed"), secondary: true, cell: (s) => <span className="tnum whitespace-nowrap text-[var(--muted)]">{when(s.closed_at)}</span> },
    { key: "sales", header: t("counterShifts.colSales"), align: "right", cell: (s) => <MoneyDisplay value={sales(s)} /> },
    { key: "expected", header: t("counterShifts.colExpected"), align: "right", secondary: true, cell: (s) => <MoneyDisplay value={s.expected_cash} /> },
    { key: "counted", header: t("counterShifts.colCounted"), align: "right", secondary: true, cell: (s) => (s.counted_cash === null ? "—" : <MoneyDisplay value={s.counted_cash} />) },
    { key: "difference", header: t("counterShifts.colDifference"), cell: (s) => <ShiftStatus shift={s} /> },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("counterShifts.title")}
        subtitle={data ? t("counterShifts.subtitle", { n: data.pagination.total_items }) : t("counterShifts.loading")}
        actions={<Button onClick={() => setLimit(true)}>{t("counterShifts.limit")}</Button>}
      />
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("counterShifts.filterLabel")}
          options={SHIFT_FILTERS.map((key) => ({ key, label: t(`counterShifts.${key}`) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput value={state.search} onCommit={setSearch} placeholder={t("counterShifts.search")} ariaLabel={t("counterShifts.searchLabel")} className="max-w-[320px]" />
      </div>
      <DataTable<ShiftFigures>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(s) => String(s.id)}
        onRowActivate={(s) => {
          setShown(s.id);
          setOpen(true);
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("counterShifts.empty")}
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
        renderCard={(s) => ({
          title: s.username,
          badge: <ShiftStatus shift={s} />,
          meta: (
            <>
              <span>{when(s.opened_at)}</span>
              <MoneyDisplay value={sales(s)} className="font-medium" />
            </>
          ),
        })}
      />
      <ShiftDrawer id={shown} open={open} onOpenChange={setOpen} />
      <DiscountLimitDialog open={limit} onOpenChange={setLimit} />
    </div>
  );
}
