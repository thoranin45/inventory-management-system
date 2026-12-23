"use client";

import * as React from "react";
import Link from "next/link";

import { PageHeader } from "@/components/ui/page-header";
import { FilterStrip } from "@/components/ui/filter-strip";
import { SearchInput } from "@/components/ui/search-input";
import { DataTable, type Column } from "@/components/ui/data-table";
import { QuantityDisplay, MoneyDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/components/session-provider";
import { ProductActions } from "./product-actions";
import { ProductDetailDrawer } from "./product-detail";
import { CreateProductDrawer } from "./create-product";
import { useProducts } from "@/lib/query/hooks";
import { useAllCategories } from "@/lib/query/master-data";
import { useListParams } from "@/lib/list-params";
import { compareDecimals, isZero } from "@/lib/decimal";
import { PRODUCT_FILTERS, type ProductRow } from "@/lib/api/schemas/products";
import { canShowAction } from "@/lib/auth/permissions";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";

/** low stock = operational available < max(safety_stock, minimum_stock) */
function isLowStock(p: ProductRow): boolean {
  const a = p.safety_stock ?? "0";
  const b = p.minimum_stock ?? "0";
  const threshold = compareDecimals(a, b) >= 0 ? a : b;
  if (compareDecimals(threshold, "0") === 0) return false;
  return compareDecimals(p.operational_available_quantity, threshold) < 0;
}

function healthLabel(p: ProductRow): { tone: "success" | "warning" | "danger" | "neutral"; label: MessageKey } {
  if (!p.is_active) return { tone: "neutral", label: "product.inactive" };
  if (!isZero(p.expired_quantity)) return { tone: "danger", label: "product.healthExpired" };
  if (isLowStock(p)) return { tone: "warning", label: "product.healthLow" };
  if (!isZero(p.near_expiry_quantity)) return { tone: "warning", label: "product.healthNear" };
  return { tone: "success", label: "product.healthy" };
}

type ChipTone = "success" | "warning" | "danger" | "neutral" | "info";

/**
 * UI pack 3 (canvas "Tables"): one "stock status" cell instead of five
 * mostly-zero quantity columns. It names only what needs attention (expired,
 * low, near expiry, reserved, in transit, each with its quantity), or "Healthy".
 */
function stockChips(p: ProductRow): { tone: ChipTone; label: MessageKey; qty?: string }[] {
  const chips: { tone: ChipTone; label: MessageKey; qty?: string }[] = [];
  if (!isZero(p.expired_quantity)) chips.push({ tone: "danger", label: "product.colExpired", qty: p.expired_quantity });
  if (isLowStock(p)) chips.push({ tone: "warning", label: "product.healthLow" });
  if (!isZero(p.near_expiry_quantity)) chips.push({ tone: "warning", label: "product.colNearExpiry", qty: p.near_expiry_quantity });
  if (!isZero(p.reserved_quantity)) chips.push({ tone: "neutral", label: "product.colReserved", qty: p.reserved_quantity });
  if (!isZero(p.transit_quantity)) chips.push({ tone: "info", label: "product.colInTransit", qty: p.transit_quantity });
  return chips.length ? chips : [{ tone: "success", label: "product.healthy" }];
}

/** PRODUCT_FILTERS key → label key (the English labels there stay for tests and URLs). */
const FILTER_LABEL: Record<string, MessageKey> = {
  all: "product.filterAll",
  low: "product.filterLow",
  expired: "product.filterExpired",
  near: "product.filterNear",
  transit: "product.filterTransit",
  inactive: "product.filterInactive",
};

/** Client-computed (page-local) filters — the backend has no such query. */
const DERIVED = new Set(["low", "expired", "near"]);

export function ProductsView() {
  const t = useT();
  const { user } = useSession();
  const canCreate = canShowAction(user.role, "product:create");
  const { state, setSearch, setPage, setFilter, cycleSort } = useListParams({ sortOrder: "desc", filter: "all" });

  const filter = state.filter ?? "all";
  const derived = DERIVED.has(filter);

  const categoriesQ = useAllCategories();
  const categoryName = React.useCallback(
    (id: number | null) => {
      if (id == null) return "—";
      return categoriesQ.data?.find((c) => c.id === id)?.category_name ?? t("product.categoryShort", { id });
    },
    [categoriesQ.data, t],
  );

  const query = React.useMemo(
    () => ({
      page: derived ? 1 : state.page,
      page_size: derived ? 100 : state.pageSize,
      search: state.search || undefined,
      // `inactive` is a real backend filter; low/expired/near are page-local.
      status: filter === "inactive" ? "inactive" : undefined,
      sort_by: state.sortBy || undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    }),
    [derived, filter, state.page, state.pageSize, state.search, state.sortBy, state.sortOrder],
  );

  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = useProducts(query);

  const rows = React.useMemo(() => {
    const items = data?.items ?? [];
    if (filter === "low") return items.filter(isLowStock);
    if (filter === "expired") return items.filter((p) => !isZero(p.expired_quantity));
    if (filter === "near") return items.filter((p) => !isZero(p.near_expiry_quantity) && isZero(p.expired_quantity));
    return items;
  }, [data, filter]);

  const [selected, setSelected] = React.useState<ProductRow | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);

  const openProduct = (p: ProductRow) => {
    setSelected(p);
    setDrawerOpen(true);
  };

  const columns: Column<ProductRow>[] = [
    {
      key: "name",
      header: t("product.colProduct"),
      sortField: "product_name",
      cell: (p) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium">{p.product_name}</span>
            {!p.is_active ? <StatusBadge tone="neutral" label={t("product.inactive")} /> : null}
          </div>
          <div className="text-[11px] text-[var(--faint)]">
            <span className="mono">{p.sku}</span>
            {" · "}
            {p.track_batch ? t("product.batch") : t("product.nonBatch")}
            {p.track_expiry ? ` + ${t("product.expiryTag")}` : ""}
            {p.brand_name ? ` · ${p.brand_name}` : ""}
          </div>
        </div>
      ),
    },
    {
      key: "category",
      header: t("product.category"),
      secondary: true,
      cell: (p) => <span className="text-[var(--muted)]">{categoryName(p.category_id)}</span>,
    },
    { key: "available", header: t("product.colOpAvailable"), align: "right", cell: (p) => <><QuantityDisplay value={p.operational_available_quantity} />{p.unit_name ? <span className="ml-1 text-[12px] text-[var(--muted)]">{p.unit_name}</span> : null}</> },
    { key: "owned", header: t("product.colOwned"), align: "right", sortField: "stock_qty", cell: (p) => <QuantityDisplay value={p.owned_quantity} className="text-[var(--muted)]" /> },
    {
      key: "stock-status",
      header: t("product.colStockStatus"),
      cell: (p) => (
        <div className="flex flex-wrap gap-1">
          {stockChips(p).map((c) => (
            <StatusBadge
              key={c.label}
              tone={c.tone}
              label={
                c.qty ? (
                  <>
                    {t(c.label)} <QuantityDisplay value={c.qty} />
                  </>
                ) : (
                  t(c.label)
                )
              }
            />
          ))}
        </div>
      ),
    },
    { key: "price", header: t("product.colPrice"), align: "right", cell: (p) => (p.price ? <MoneyDisplay value={p.price} /> : "—") },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("product.listTitle")}
        subtitle={
          data ? t("product.listSubtitle", { n: data.pagination.total_items }) : t("product.loadingProducts")
        }
        actions={<ProductActions role={user.role} onNew={() => setCreateOpen(true)} />}
      />

      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("product.filterAria")}
          options={PRODUCT_FILTERS.map((f) => ({ key: f.key, label: t(FILTER_LABEL[f.key]) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput
          value={state.search}
          onCommit={setSearch}
          placeholder={t("product.searchPlaceholder")}
          ariaLabel={t("product.searchAria")}
          className="max-w-[320px]"
        />
      </div>

      {filter === "transit" ? (
        <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4 text-[12.5px] text-[var(--muted)]">
          {t("product.transitNote")}{" "}
          <Link href="/stock?tab=in-transit" className="font-medium text-[var(--accent)] underline">
            {t("product.transitLink")}
          </Link>
          .
        </div>
      ) : (
        <>
          {derived ? (
            <p className="text-[11.5px] text-[var(--faint)]">
              {t("product.derivedNote", {
                shown: rows.length,
                total: data?.items.length ?? 0,
                filter: t(FILTER_LABEL[filter] ?? "product.filterAll"),
              })}{" "}
              <Link href="/dashboard" className="underline">
                {t("product.derivedLink")}
              </Link>{" "}
              {t("product.derivedNoteEnd")}
            </p>
          ) : null}
          {filter === "inactive" ? (
            <p className="text-[11.5px] text-[var(--faint)]">{t("product.inactiveNote")}</p>
          ) : null}
          <DataTable<ProductRow>
            columns={columns}
            rows={rows}
            getRowKey={(p) => String(p.id)}
            onRowActivate={openProduct}
            isLoading={isLoading}
            isFetching={isFetching}
            isSwitching={isPlaceholderData}
            error={isError ? error : undefined}
            onRetry={() => void refetch()}
            emptyMessage={t("product.emptyFilter")}
            sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
            onSort={cycleSort}
            pagination={
              derived || !data
                ? undefined
                : {
                    page: data.pagination.page,
                    pageSize: data.pagination.page_size,
                    totalItems: data.pagination.total_items,
                    totalPages: data.pagination.total_pages,
                    onPageChange: setPage,
                  }
            }
            renderCard={(p) => {
              const h = healthLabel(p);
              return {
                title: p.product_name,
                badge: <StatusBadge tone={h.tone} label={t(h.label)} />,
                meta: (
                  <>
                    <span className="mono">{p.sku}</span>
                    <span>{categoryName(p.category_id)}</span>
                    <span>
                      {t("product.avail")} <QuantityDisplay value={p.operational_available_quantity} className="font-medium" />
                      {p.unit_name ? ` ${p.unit_name}` : null}
                    </span>
                    <span>
                      {t("product.colOwned")} <QuantityDisplay value={p.owned_quantity} className="font-medium" />
                    </span>
                    {p.price ? (
                      <span>
                        <MoneyDisplay value={p.price} className="font-medium" />
                      </span>
                    ) : null}
                    <span className={cn(!p.is_active && "text-[var(--faint)]")}>{p.is_active ? t("product.active") : t("product.inactive")}</span>
                  </>
                ),
              };
            }}
          />
        </>
      )}

      <ProductDetailDrawer product={selected} open={drawerOpen} onOpenChange={setDrawerOpen} />
      {canCreate ? (
        <CreateProductDrawer open={createOpen} onOpenChange={setCreateOpen} onCreated={() => void refetch()} />
      ) : null}
    </div>
  );
}
