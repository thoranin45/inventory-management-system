"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { bffBinary } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import {
  counterApprovalEnvelope,
  counterBasketEnvelope,
  counterCustomersEnvelope,
  counterProductsEnvelope,
  counterQrEnvelope,
  counterQuickEnvelope,
  counterRecentEnvelope,
  counterRefundEnvelope,
  counterSaleEnvelope,
  counterSettingsEnvelope,
  counterShiftEnvelope,
  counterStartEnvelope,
  refundableSaleEnvelope,
  shiftDetailEnvelope,
  shiftFiguresEnvelope,
  shiftListEnvelope,
} from "@/lib/api/schemas/counter-sales";
import type { z } from "zod";
import type { toSale } from "@/lib/counter-bill";
import { queryKeys } from "./keys";

const BASE = "/api/bff/counter-sales";
const SHIFTS = "/api/bff/counter-shifts";

type Start = z.infer<typeof counterStartEnvelope>["data"];
const changeStart = (qc: QueryClient, part: Partial<Start>) =>
  qc.setQueryData<Start>(queryKeys.counter.start, (start) => start && { ...start, ...part });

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
    onSuccess: (quick) => changeStart(qc, quick),
  });
}

/** How much a cashier takes off a bill without asking. Admins only. */
export function useSaveCounterSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (cashier_discount_percent: string) =>
      (await bffJson(`${BASE}/settings`, counterSettingsEnvelope, { method: "PUT", json: { cashier_discount_percent } })).data,
    onSuccess: (settings) => changeStart(qc, settings),
  });
}

/** An admin's name and password, for one bill (DISCOUNT) or one refund of a sale. */
export interface ApprovalAsk {
  purpose: "DISCOUNT" | "REFUND";
  client_request_id: string;
  sale_id?: number;
  amount: string;
}
export function useApprove() {
  return useMutation({
    mutationFn: async (body: ApprovalAsk & { username: string; password: string }) =>
      (await bffJson(`${BASE}/approvals`, counterApprovalEnvelope, { method: "POST", json: body })).data,
    retry: false,
    gcTime: 0, // the password is not kept
  });
}

/* ------------------------------------------------------------ the shift */

export function useOpenShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (opening_cash: string) => (await bffJson(SHIFTS, counterShiftEnvelope, { method: "POST", json: { opening_cash } })).data,
    onSuccess: (shift) => changeStart(qc, { shift }),
    // opened on another till meanwhile: that one is shown
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.counter.start }),
  });
}

export interface CashMove {
  client_request_id: string;
  direction: "IN" | "OUT";
  amount: string;
  reason: string;
}
export function useMoveCash() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CashMove) => (await bffJson(`${SHIFTS}/mine/cash`, counterShiftEnvelope, { method: "POST", json: body })).data,
    retry: false,
    onSuccess: (shift) => changeStart(qc, { shift }),
  });
}

/** Closing twice changes nothing: the second answer is the count that was kept. */
export function useCloseShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; counted_cash: string; note?: string }) =>
      (await bffJson(`${SHIFTS}/${id}/close`, shiftFiguresEnvelope, { method: "POST", json: body })).data,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.counter.start });
      void qc.invalidateQueries({ queryKey: queryKeys.counterShifts.all });
    },
  });
}

/** Everybody's shifts. Admins only. */
export function useShifts(query: Record<string, string | number | undefined>, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.counterShifts.list(query),
    enabled,
    queryFn: async ({ signal }) => (await bffJson(SHIFTS, shiftListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
  });
}
export function useShift(id: number) {
  return useQuery({
    queryKey: queryKeys.counterShifts.detail(id),
    queryFn: async ({ signal }) => (await bffJson(`${SHIFTS}/${id}`, shiftDetailEnvelope, { signal })).data,
  });
}

/* ------------------------------------------------------------ giving money back */

/** The sale of a receipt, as it is now: what came back a minute ago can't come back again. */
export function useRefundableSale(receipt: string) {
  return useQuery({
    queryKey: queryKeys.counter.refundable(receipt),
    enabled: receipt !== "",
    queryFn: async ({ signal }) => (await bffJson(`${BASE}/sale`, refundableSaleEnvelope, { query: { receipt }, signal })).data,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export interface RefundAsk {
  client_request_id: string;
  items: { invoice_item_id: number; quantity: string }[];
  expected_amount: string;
  method: "CASH" | "TRANSFER";
  reason: string;
  approval?: string;
}
export function useRefund() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ sale_id, ...body }: RefundAsk & { sale_id: number }) =>
      (await bffJson(`${BASE}/${sale_id}/refunds`, counterRefundEnvelope, { method: "POST", json: body })).data,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.counter.recent });
      void qc.invalidateQueries({ queryKey: queryKeys.counter.start }); // the goods can be sold again
    },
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
export const counterRefundSlip = async (refundId: number) => (await bffBinary(`${BASE}/refunds/${refundId}/slip`)).blob;
