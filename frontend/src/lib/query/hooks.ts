"use client";

import * as React from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { useSession } from "@/components/session-provider";
import { bffJson } from "@/lib/api/browser";
import {
  attentionBellEnvelope,
  attentionSummaryEnvelope,
  dashboardSummaryEnvelope,
  type AttentionSummary,
  type BellItem,
  type DashboardSummary,
} from "@/lib/api/schemas/dashboard";
import { dailyInOutEnvelope, ledgerEnvelope, type DailyInOut, type LedgerItem } from "@/lib/api/schemas/inventory-movements";
import { searchResponseEnvelope, type SearchResponse } from "@/lib/api/schemas/search";
import { productListEnvelope, type ProductListEnvelope } from "@/lib/api/schemas/products";
import { stockBalanceListEnvelope, type StockBalanceListEnvelope } from "@/lib/api/schemas/stock";
import { queryKeys } from "./keys";

type Query = Record<string, string | number | boolean | undefined | null>;

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation") return false;
  return failureCount < 1;
};

export function useDashboardSummary() {
  return useQuery<DashboardSummary>({
    queryKey: queryKeys.dashboardSummary,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/dashboard/summary", dashboardSummaryEnvelope, { signal });
      return env.data;
    },
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useAttentionSummary() {
  return useQuery<AttentionSummary>({
    queryKey: queryKeys.attentionSummary,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/attention/summary", attentionSummaryEnvelope, { signal });
      return env.data;
    },
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** The topbar bell. It asks again every few minutes while the page is in view, and when it is opened. */
export function useAttentionBell() {
  return useQuery<BellItem[]>({
    queryKey: queryKeys.attentionBell,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/attention/bell", attentionBellEnvelope, { signal })).data.items,
    staleTime: 60_000,
    refetchInterval: 180_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Rows the dashboard's Recent activity shows. */
export const RECENT_ACTIVITY_LIMIT = 8;

/**
 * UI-1 — the dashboard's Recent activity: the newest inventory ledger rows,
 * in the ledger page's own order (chronological, transit legs hidden), so
 * each row carries its product, lot and source document. Every
 * stock-changing mutation already invalidates `queryKeys.recentActivity`;
 * the viewer id is part of the key because ledger rows are redacted per user.
 */
export function useRecentActivity() {
  const { user } = useSession();
  return useQuery<LedgerItem[]>({
    queryKey: [...queryKeys.recentActivity, String(user.id)],
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/inventory-movements", ledgerEnvelope, {
        query: {
          page: 1,
          page_size: RECENT_ACTIVITY_LIMIT,
          sort_order: "desc",
          order_mode: "chronological",
          include_transit: false,
        },
        signal,
      });
      return env.data.items;
    },
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Days the stock in/out chart shows, today included. */
export const DAILY_IN_OUT_DAYS = 14;

/** Stock in and out per business day; under the recent-activity key, so every stock change refreshes it. */
export function useDailyInOut(productId?: number) {
  return useQuery<DailyInOut>({
    queryKey: [...queryKeys.recentActivity, "daily", String(productId ?? "all")],
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/inventory-movements/daily", dailyInOutEnvelope, {
        query: { days: DAILY_IN_OUT_DAYS, product_id: productId },
        signal,
      });
      return env.data;
    },
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/* ---------------- Phase 2: Products & Stock ---------------- */

export function useProducts(query: Query) {
  return useQuery<ProductListEnvelope["data"]>({
    queryKey: queryKeys.products.list(query as Record<string, unknown>),
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/products", productListEnvelope, { query, signal });
      return env.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useProductStock(productId: number | string | null, query: Query = {}) {
  return useQuery<StockBalanceListEnvelope["data"]>({
    queryKey: queryKeys.stock.byProduct(productId ?? "none", query as Record<string, unknown>),
    enabled: productId !== null && productId !== undefined,
    queryFn: async ({ signal }) => {
      const env = await bffJson(
        `/api/bff/stock-balances/product/${productId}`,
        stockBalanceListEnvelope,
        { query: { page_size: 50, ...query }, signal },
      );
      return env.data;
    },
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Backend MAX_PAGE_SIZE (app/core/pagination.py). */
const BALANCE_PAGE_SIZE = 100;
/** Hard stop so a misbehaving total can never loop forever (10,000 rows). */
export const MAX_BALANCE_PAGES = 100;

function balancesInconsistent(detail: string): Error {
  return new Error(`This product's stock balances changed while loading (${detail}). Try again.`);
}

/**
 * Phase 14D — EVERY balance of one product, walking all pages in `id asc`
 * order. Each page is verified independently: its page number, page_size
 * and total_pages must match the request and total_items, it must hold
 * exactly the expected row count, and ids must be valid and strictly
 * ascending within and across pages (so repeated, overlapping, shifted or
 * out-of-order pages are rejected). Any inconsistency, a failed page, a
 * changed total or more than MAX_BALANCE_PAGES throws -- never a partial
 * or silently truncated list.
 */
export async function fetchAllProductStock(
  productId: number | string,
  signal?: AbortSignal,
): Promise<StockBalanceListEnvelope["data"]> {
  const items: StockBalanceListEnvelope["data"]["items"] = [];
  let lastId = 0;
  let total: number | null = null;
  for (let page = 1; ; page++) {
    const env = await bffJson(`/api/bff/stock-balances/product/${productId}`, stockBalanceListEnvelope, {
      query: { page, page_size: BALANCE_PAGE_SIZE, sort_by: "id", sort_order: "asc" },
      signal,
    });
    const { items: rows, pagination } = env.data;
    if (pagination.page !== page) throw balancesInconsistent(`asked for page ${page}, got ${pagination.page}`);
    if (pagination.page_size !== BALANCE_PAGE_SIZE) throw balancesInconsistent(`unexpected page size ${pagination.page_size}`);
    if (!Number.isSafeInteger(pagination.total_items) || pagination.total_items < 0) {
      throw balancesInconsistent("invalid total");
    }
    if (pagination.total_pages !== Math.ceil(pagination.total_items / BALANCE_PAGE_SIZE)) {
      throw balancesInconsistent("page count does not match the total");
    }
    if (total === null) {
      total = pagination.total_items;
      if (pagination.total_pages > MAX_BALANCE_PAGES) {
        throw new Error(`This product has too many stock balances to list (${total}).`);
      }
    } else if (pagination.total_items !== total) {
      throw balancesInconsistent("total changed");
    }
    const expected = Math.min(BALANCE_PAGE_SIZE, Math.max(0, total - (page - 1) * BALANCE_PAGE_SIZE));
    if (rows.length === 0 && expected > 0) {
      throw new Error("This product's stock balances ended early while loading. Try again.");
    }
    if (rows.length !== expected) throw balancesInconsistent(`page ${page} has ${rows.length} of ${expected} rows`);
    for (const row of rows) {
      if (!Number.isSafeInteger(row.id) || row.id <= 0) throw balancesInconsistent("invalid balance id");
      if (row.id <= lastId) throw balancesInconsistent("duplicate or out-of-order balance");
      lastId = row.id;
      items.push(row);
    }
    if (page >= pagination.total_pages) break;
  }
  return { items, pagination: { page: 1, page_size: items.length, total_items: total, total_pages: items.length ? 1 : 0 } };
}

export function useAllProductStock(productId: number | null) {
  return useQuery<StockBalanceListEnvelope["data"]>({
    queryKey: queryKeys.stock.byProduct(productId ?? "none", { all: true }),
    enabled: productId !== null,
    queryFn: ({ signal }) => fetchAllProductStock(productId as number, signal),
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useStockBalances(query: Query) {
  return useQuery<StockBalanceListEnvelope["data"]>({
    queryKey: queryKeys.stock.list(query as Record<string, unknown>),
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/stock-balances", stockBalanceListEnvelope, { query, signal });
      return env.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useInTransitStock(query: Query) {
  return useQuery<StockBalanceListEnvelope["data"]>({
    queryKey: queryKeys.stock.inTransit(query as Record<string, unknown>),
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/stock-balances/in-transit", stockBalanceListEnvelope, {
        query,
        signal,
      });
      return env.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useGlobalSearch(query: string, enabled: boolean) {
  const q = query.trim();
  return useQuery<SearchResponse>({
    queryKey: queryKeys.search(q),
    enabled: enabled && q.length >= 2,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/search", searchResponseEnvelope, {
        query: { q, limit: 20 },
        signal,
      });
      return env.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Page size of the product-detail balance list (D-R4-7: load more on request). */
export const PRODUCT_BALANCE_PAGE_SIZE = 50;

export type ProductBalancePages = {
  rows: StockBalanceListEnvelope["data"]["items"];
  total: number;
  /** pages disagree (total changed, or ids repeat / go backwards): reload */
  inconsistent: boolean;
};

/**
 * R4 (D-R4-7) — a product's balances, ONE verified page at a time: the detail
 * shows the first page and the operator loads more explicitly (never an
 * automatic walk of every page). Pages are requested in `id asc` order; each
 * page must match the request (page number, page size, a page count that fits
 * the total, the expected row count). Across pages the total must not change
 * and ids must keep rising; otherwise `inconsistent` asks for a reload instead
 * of showing a silently shifted list.
 */
export function useProductBalancePages(productId: number | null) {
  const q = useInfiniteQuery({
    queryKey: queryKeys.stock.byProduct(productId ?? "none", { pages: PRODUCT_BALANCE_PAGE_SIZE }),
    enabled: productId !== null,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const env = await bffJson(`/api/bff/stock-balances/product/${productId}`, stockBalanceListEnvelope, {
        query: { page: pageParam, page_size: PRODUCT_BALANCE_PAGE_SIZE, sort_by: "id", sort_order: "asc" },
        signal,
      });
      const { items, pagination } = env.data;
      if (pagination.page !== pageParam) throw balancesInconsistent(`asked for page ${pageParam}, got ${pagination.page}`);
      if (pagination.page_size !== PRODUCT_BALANCE_PAGE_SIZE) throw balancesInconsistent(`unexpected page size ${pagination.page_size}`);
      if (pagination.total_pages !== Math.ceil(pagination.total_items / PRODUCT_BALANCE_PAGE_SIZE)) {
        throw balancesInconsistent("page count does not match the total");
      }
      const expected = Math.min(PRODUCT_BALANCE_PAGE_SIZE, Math.max(0, pagination.total_items - (pageParam - 1) * PRODUCT_BALANCE_PAGE_SIZE));
      if (items.length !== expected) throw balancesInconsistent(`page ${pageParam} has ${items.length} of ${expected} rows`);
      return env.data;
    },
    getNextPageParam: (last) => (last.pagination.page < last.pagination.total_pages ? last.pagination.page + 1 : undefined),
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });

  const result = React.useMemo<ProductBalancePages | null>(() => {
    const pages = q.data?.pages;
    if (!pages || pages.length === 0) return null;
    const total = pages[0].pagination.total_items;
    let inconsistent = false;
    let lastId = 0;
    const rows: ProductBalancePages["rows"] = [];
    for (const page of pages) {
      if (page.pagination.total_items !== total) inconsistent = true;
      for (const row of page.items) {
        if (!(row.id > lastId)) inconsistent = true;
        lastId = Math.max(lastId, row.id);
        rows.push(row);
      }
    }
    return { rows, total, inconsistent };
  }, [q.data]);

  return { ...q, balances: result };
}
