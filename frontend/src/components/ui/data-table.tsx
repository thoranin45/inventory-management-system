"use client";

import * as React from "react";
import { ChevronsUpDown, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";

import { useSoftSwap } from "@/lib/hooks/use-soft-swap";
import { useMediaQuery } from "@/lib/hooks/use-viewport";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { EmptyState, ErrorState, Skeleton } from "./states";

export interface Column<Row> {
  key: string;
  header: React.ReactNode;
  cell: (row: Row) => React.ReactNode;
  align?: "left" | "right";
  /** Comparable value for internal (uncontrolled) sorting; omit → not sortable. */
  sortVal?: (row: Row) => string | number;
  /** Backend sort field name — enables server-driven sorting for this column. */
  sortField?: string;
  /** Hidden on the compact (≤1199.98px) table to prioritise columns. */
  secondary?: boolean;
}

export interface SortState {
  field: string;
  order: "asc" | "desc";
}

export interface DataTablePagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

/**
 * Production DataTable.
 *  - Desktop / iPad-landscape: real table (compact hides `secondary` columns
 *    between 1024–1199px for column priority).
 *  - ≤1023.98px: `renderCard` card list — never a squeezed table.
 *  - Server-driven 3-state sort via `sort` + `onSort` (parent runs the
 *    DEFAULT→DESC→ASC→DEFAULT cycle, usually through the URL). Falls back to
 *    internal sorting when `onSort` is absent; internal sort tiebreaks on the
 *    row key for determinism.
 *  - Loading (grey rows in the table's own box) / empty / error states, server
 *    pagination footer.
 *  - Soft change of view (`useSoftSwap`): another tab, filter, page or order fades
 *    in as one block while the height eases; `isSwitching` dims the old rows until
 *    the new ones are here.
 *  - Sortable headers are buttons inside the `<th>` (Enter/Space), `aria-sort`
 *    on the `<th>`.
 *  - `onRowActivate`: rows are focusable and open on click or Enter; cards open
 *    from a title button stretched over the card. Neither is a button wrapping
 *    the row's own links or buttons (UI-QA-1 axe `nested-interactive`).
 *  - `fitColumns`: also hides `secondary` columns whenever all the columns do not
 *    fit the table's box, so no primary column is cut off on a mid-size desktop.
 */
/** Grey rows while the first page loads: the table's own box, so nothing jumps when the rows arrive. */
function ListSkeleton() {
  const t = useT();
  return (
    <div
      role="status"
      aria-live="polite"
      className="wc-skeleton-in overflow-hidden rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)]"
    >
      <span className="sr-only">{t("common.loading")}</span>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex h-11 items-center gap-6 border-b border-[var(--border)] px-3 last:border-b-0">
          <Skeleton className="h-3 w-[14%]" />
          <Skeleton className={cn("h-3", ["w-[34%]", "w-[26%]", "w-[30%]"][i % 3])} />
          <Skeleton className="ml-auto h-3 w-[10%]" />
          <Skeleton className="h-3 w-[8%]" />
        </div>
      ))}
    </div>
  );
}

export function DataTable<Row>({
  columns,
  rows,
  getRowKey,
  onRowActivate,
  renderCard,
  isLoading,
  isFetching,
  isSwitching,
  error,
  onRetry,
  emptyMessage,
  emptyState,
  sort,
  onSort,
  pagination,
  className,
  tabletLayout = "cards",
  fitColumns = false,
}: {
  columns: Column<Row>[];
  rows: Row[];
  getRowKey: (row: Row, index: number) => string;
  onRowActivate?: (row: Row) => void;
  renderCard?: (row: Row) => { title: React.ReactNode; meta: React.ReactNode; badge?: React.ReactNode };
  isLoading?: boolean;
  isFetching?: boolean;
  /** the rows shown still belong to the previous tab, filter or page (react-query's `isPlaceholderData`) */
  isSwitching?: boolean;
  error?: unknown;
  onRetry?: () => void;
  emptyMessage?: string;
  /** replaces the default empty box, e.g. to tell "nothing yet" from "nothing in this tab" */
  emptyState?: React.ReactNode;
  sort?: SortState | null;
  onSort?: (field: string) => void;
  pagination?: DataTablePagination;
  className?: string;
  /**
   * Concept B (D-R4-5): "table" keeps the dense table on iPad (768–1023 px,
   * secondary columns hidden) and switches to cards only on phones. The
   * default keeps the existing ≤1023 px card layout for every other screen.
   */
  tabletLayout?: "cards" | "table";
  /**
   * UI-QA-1: hide `secondary` columns not only on ≤1199.98px screens but whenever all
   * the columns are wider than the table's box (the box hides its scrollbar, so cut-off
   * columns are easy to miss). For tables with many columns, e.g. transfers.
   */
  fitColumns?: boolean;
}) {
  const t = useT();
  const belowDesktop = useMediaQuery("(max-width: 1023.98px)");
  const phone = useMediaQuery("(max-width: 767.98px)");
  const isMobile = tabletLayout === "table" ? phone : belowDesktop;
  const compact = useMediaQuery("(max-width: 1199.98px)");
  const [internalSort, setInternalSort] = React.useState<{ key: string; order: "asc" | "desc" } | null>(null);
  // fitColumns: the table's scroll box, the width all the columns needed when last
  // shown (0 = not measured yet), and whether that was wider than the box.
  const boxRef = React.useRef<HTMLDivElement>(null);
  const fullWidth = React.useRef(0);
  const [tooWide, setTooWide] = React.useState(false);
  const hideSecondary = (compact || (fitColumns && tooWide)) && !isMobile;

  const visibleColumns = React.useMemo(
    () => (hideSecondary ? columns.filter((c) => !c.secondary) : columns),
    [columns, hideSecondary],
  );

  const activeField = onSort ? (sort?.field ?? null) : internalSort?.key ?? null;
  const activeOrder = onSort ? (sort?.order ?? "desc") : internalSort?.order ?? "desc";

  const activate = React.useCallback(
    (col: Column<Row>) => {
      if (onSort && col.sortField) return onSort(col.sortField);
      if (!col.sortVal) return;
      setInternalSort((prev) => {
        if (!prev || prev.key !== col.key) return { key: col.key, order: "desc" };
        if (prev.order === "desc") return { key: col.key, order: "asc" };
        return null; // third activation → default order
      });
    },
    [onSort],
  );

  const displayRows = React.useMemo(() => {
    if (onSort || !internalSort) return rows;
    const col = columns.find((c) => c.key === internalSort.key);
    if (!col?.sortVal) return rows;
    return rows
      .map((r, i) => ({ r, i }))
      .sort((a, b) => {
        const va = col.sortVal!(a.r);
        const vb = col.sortVal!(b.r);
        let cmp = va < vb ? -1 : va > vb ? 1 : 0;
        if (cmp === 0) cmp = getRowKey(a.r, a.i) < getRowKey(b.r, b.i) ? -1 : 1;
        return internalSort.order === "asc" ? cmp : -cmp;
      })
      .map((x) => x.r);
  }, [rows, internalSort, onSort, columns, getRowKey]);

  // fitColumns: with every column shown, measure what they need; while the secondary
  // ones are hidden, show them again once the box is wide enough for that width.
  // A layout effect, so a table that does not fit never paints cut off first.
  React.useLayoutEffect(() => {
    const box = boxRef.current;
    if (!fitColumns || compact || !box) return;
    const check = () => {
      if (!tooWide) {
        fullWidth.current = box.scrollWidth;
        if (box.scrollWidth > box.clientWidth + 1) setTooWide(true);
      } else if (box.clientWidth >= fullWidth.current) {
        setTooWide(false);
      }
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(box);
    return () => observer.disconnect();
  }, [fitColumns, compact, tooWide, displayRows, visibleColumns, isLoading, error]);

  // What is on screen, for the soft change to another view. A layout switch (table,
  // cards) is not another view: it keeps the same rows.
  const listRef = React.useRef<HTMLDivElement>(null);
  useSoftSwap(
    listRef,
    isLoading ? ["loading"] : error ? ["error"] : rows.length ? displayRows.map((row, i) => getRowKey(row, i)) : ["empty"],
  );

  const body = (() => {
    if (isLoading) return <ListSkeleton />;
    if (error) return <ErrorState error={error} onRetry={onRetry} className="m-4" />;
    if (!rows.length) return emptyState ?? <EmptyState message={emptyMessage ?? t("common.emptyFilter")} />;

    if (isMobile && renderCard) {
      return (
        <div className="grid grid-cols-1 gap-[10px] min-[640px]:grid-cols-2">
          {displayRows.map((row, i) => {
            const c = renderCard(row);
            // The card is a plain box whose title is the button. The title button's
            // ::after stretches over the whole card, so a tap anywhere opens the row,
            // while links or buttons in `meta` (positioned, so they sit above it) stay
            // separate controls instead of being nested inside a button.
            return (
              <div
                key={getRowKey(row, i)}
                data-row={getRowKey(row, i)}
                className="relative flex flex-col gap-[6px] rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-[13px] text-left"
              >
                <div className="flex items-start justify-between gap-[10px]">
                  {onRowActivate ? (
                    <button
                      type="button"
                      onClick={() => onRowActivate(row)}
                      className="text-left text-[14px] font-semibold after:absolute after:inset-0 after:rounded-[var(--r-md)] after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-[var(--accent)]"
                    >
                      {c.title}
                    </button>
                  ) : (
                    <div className="text-[14px] font-semibold">{c.title}</div>
                  )}
                  {c.badge}
                </div>
                <div className="flex flex-wrap gap-x-[14px] gap-y-[6px] text-[12px] text-[var(--muted)] [&_a]:relative [&_button]:relative">
                  {c.meta}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    return (
      <div ref={boxRef} className="wc-scrollbar-none overflow-x-auto rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full border-separate border-spacing-0 text-[12.5px]">
          <thead>
            <tr>
              {visibleColumns.map((col) => {
                const sortable = !!(col.sortField && onSort) || !!col.sortVal;
                const isActive = sortable && activeField === (col.sortField ?? col.key);
                const Icon = !isActive ? ChevronsUpDown : activeOrder === "asc" ? ChevronUp : ChevronDown;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={isActive ? (activeOrder === "asc" ? "ascending" : "descending") : "none"}
                    className={cn(
                      "sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--border)] bg-[var(--surface)] px-3 py-[10px] text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--faint)]",
                      col.align === "right" ? "text-right" : "text-left",
                    )}
                  >
                    {sortable ? (
                      // A real button inside the header cell: `aria-sort` stays on the
                      // <th>, where it is allowed, and the button brings Enter/Space.
                      <button
                        type="button"
                        onClick={() => activate(col)}
                        className={cn(
                          "inline-flex cursor-pointer select-none items-center gap-1 rounded-[var(--r-sm)] uppercase hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                          col.align === "right" && "flex-row-reverse",
                        )}
                      >
                        {col.header}
                        <Icon aria-hidden className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className={cn("inline-flex items-center gap-1", col.align === "right" && "flex-row-reverse")}>
                        {col.header}
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {displayRows.map((row, i) => (
              <tr
                key={getRowKey(row, i)}
                data-row={getRowKey(row, i)}
                // Clickable rows keep their table semantics (no role="button": a button
                // cannot contain the links and buttons some rows have). The row itself
                // is focusable and Enter opens it; Enter on a control inside the row
                // belongs to that control only.
                {...(onRowActivate
                  ? {
                      tabIndex: 0,
                      onClick: () => onRowActivate(row),
                      onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key === "Enter" && e.target === e.currentTarget) onRowActivate(row);
                      },
                    }
                  : {})}
                className={cn(
                  onRowActivate && "cursor-pointer",
                  "hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
                )}
              >
                {visibleColumns.map((col) => (
                  <td
                    key={col.key}
                    className={cn(
                      "border-b border-[var(--border)] px-3 py-[11px] align-middle",
                      col.align === "right" && "text-right",
                    )}
                  >
                    {col.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  })();

  return (
    <div className={cn("flex flex-col gap-3", className)} aria-busy={isFetching || undefined}>
      <div ref={listRef} className="wc-list-body" data-switching={isSwitching || undefined}>
        {body}
      </div>
      {pagination && !isLoading && !error && rows.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-[12px] text-[var(--muted)]">
          <span className="tnum">
            {t("common.rangeOf", {
              from: (pagination.page - 1) * pagination.pageSize + 1,
              to: Math.min(pagination.page * pagination.pageSize, pagination.totalItems),
              total: pagination.totalItems,
            })}
          </span>
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("common.previousPage")}
              disabled={pagination.page <= 1}
              onClick={() => pagination.onPageChange(pagination.page - 1)}
            >
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </Button>
            <span className="tnum px-1">
              {pagination.page} / {Math.max(pagination.totalPages, 1)}
            </span>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("common.nextPage")}
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => pagination.onPageChange(pagination.page + 1)}
            >
              <ChevronRight aria-hidden className="h-4 w-4" />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
