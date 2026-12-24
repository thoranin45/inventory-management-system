"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffBinary } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import {
  counterBasketEnvelope,
  counterCustomersEnvelope,
  counterProductsEnvelope,
  counterQrEnvelope,
  counterQuickEnvelope,
  counterRecentEnvelope,
  counterSaleEnvelope,
  counterStartEnvelope,
} from "@/lib/api/schemas/counter-sales";
import type { z } from "zod";
import type { toSale } from "@/lib/counter-bill";
import { queryKeys } from "./keys";

const BASE = "/api/bff/counter-sales";

export function useCounterStart() {
  return useQuery({
    queryKey: queryKeys.counter.start,
    queryFn: async ({ signal }) => (await bffJson(`${BASE}/start`, counterStartEnvelope, { signal })).data,
  });
}

/** One lookup, as fresh as the scan that asked for it. */
export const findCounterProducts = async (search: string, signal?: AbortSignal) =>
  (await bffJson(`${BASE}/products`, counterProductsEnvelope, { query: { search }, signal })).data;

/** The list under the scan field while a name is typed. */
export function useCounterProducts(search: string) {
  return useQuery({
    queryKey: queryKeys.counter.products(search),
    enabled: search !== "",
    queryFn: ({ signal }) => findCounterProducts(search, signal),
    staleTime: 10_000,
  });
}

/** The products of a bill as they are now. */
export const counterBasket = async (ids: number[]) =>
  (await bffJson(`${BASE}/basket`, counterBasketEnvelope, { query: { ids: [...new Set(ids)].join(",") } })).data;

export function useCounterCustomers(search: string) {
  return useQuery({
    queryKey: queryKeys.counter.customers(search),
    enabled: search.length >= 2,
    queryFn: async ({ signal }) => (await bffJson(`${BASE}/customers`, counterCustomersEnvelope, { query: { search }, signal })).data,
  });
}

/** A code for exactly this amount. The one of another amount is never shown while it loads. */
export function useCounterQr(amount: string | null) {
  return useQuery({
    queryKey: queryKeys.counter.qr(amount ?? ""),
    enabled: amount !== null,
    queryFn: async ({ signal }) => (await bffJson(`${BASE}/payment-qr`, counterQrEnvelope, { query: { amount }, signal })).data,
    staleTime: 5 * 60_000,
  });
}

export function useSell() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: ReturnType<typeof toSale>) =>
      (await bffJson(BASE, counterSaleEnvelope, { method: "POST", json: body })).data,
    // never by itself: what went wrong is shown first, and the cashier sends it again
    retry: false,
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.counter.start }),
  });
}

/** Put these products on the buttons, in this order; none: what sells most. Admins only. */
export function useChooseQuick() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: number[]) =>
      (await bffJson(`${BASE}/quick`, counterQuickEnvelope, { method: "PUT", json: { product_ids: ids } })).data,
    onSuccess: (quick) =>
      qc.setQueryData<z.infer<typeof counterStartEnvelope>["data"]>(queryKeys.counter.start, (start) => start && { ...start, ...quick }),
  });
}

/** The last sales, looked up each time the list is opened. */
export function useRecentSales() {
  return useQuery({
    queryKey: queryKeys.counter.recent,
    queryFn: async ({ signal }) => (await bffJson(`${BASE}/recent`, counterRecentEnvelope, { signal })).data,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export const counterReceipt = async (saleId: number) => (await bffBinary(`${BASE}/${saleId}/receipt`)).blob;
