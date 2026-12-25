"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { openPdf } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import { deletedEnvelope } from "@/lib/api/schemas/invoices";
import {
  apAgingEnvelope,
  billablePosEnvelope,
  billDetailEnvelope,
  billListEnvelope,
  expenseAccountsEnvelope,
  poLinesEnvelope,
  voucherDetailEnvelope,
  voucherListEnvelope,
  type ApAging,
  type BillablePos,
  type BillDetail,
  type BillPayload,
  type BillRow,
  type ExpenseAccounts,
  type PoLines,
  type VoucherDetail,
  type VoucherPayload,
  type VoucherRow,
} from "@/lib/api/schemas/payables";
import { queryKeys } from "./keys";

/** F4b: supplier bills, payment vouchers and AP aging (all Admin only). */

type Query = Record<string, string | number | boolean | undefined | null>;
type Page<T> = { items: T[]; pagination: { page: number; page_size: number; total_items: number; total_pages: number } };

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "conflict") return false;
  return failureCount < 1;
};

/** Bills and vouchers change each other's balances, AP aging and what a PO can still bill. */
function useSettle() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.bills.all });
    void qc.invalidateQueries({ queryKey: queryKeys.vouchers.all });
    void qc.invalidateQueries({ queryKey: queryKeys.bank.all }); // a transaction it is matched with
    void qc.invalidateQueries({ queryKey: queryKeys.apAging.all });
    void qc.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }); // its page shows the bills made from it
    void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
  };
}

/* ---------------------------------------------------------------- bills */

export function useBills(query: Query, enabled = true) {
  return useQuery<Page<BillRow>>({
    queryKey: queryKeys.bills.list(query as Record<string, unknown>),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/supplier-bills", billListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useBill(id: number | null) {
  return useQuery<BillDetail>({
    queryKey: queryKeys.bills.detail(id ?? "none"),
    enabled: id !== null,
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/supplier-bills/${id}`, billDetailEnvelope, { signal })).data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Received POs of a supplier with something left to bill. */
export function useBillablePos(supplierId: number | null) {
  return useQuery<BillablePos>({
    queryKey: queryKeys.bills.billablePos(supplierId ?? "none"),
    enabled: supplierId !== null,
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/supplier-bills/billable-pos", billablePosEnvelope, { query: { supplier_id: supplierId }, signal }))
        .data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** What a line without a product can be a cost of, and what this supplier's latest bill was for. */
export function useExpenseAccounts(supplierId: number) {
  return useQuery<ExpenseAccounts>({
    queryKey: queryKeys.bills.expenseAccounts(supplierId),
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/supplier-bills/expense-accounts", expenseAccountsEnvelope, { query: { supplier_id: supplierId }, signal }))
        .data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** PO lines with received / billed / billable quantity (the bill being edited does not count). */
export function usePoLines(purchaseOrderId: number | null, excludeBillId: number | null) {
  return useQuery<PoLines>({
    queryKey: queryKeys.bills.poLines(purchaseOrderId ?? "none", excludeBillId ?? "none"),
    enabled: purchaseOrderId !== null,
    queryFn: async ({ signal }) =>
      (
        await bffJson("/api/bff/supplier-bills/po-lines", poLinesEnvelope, {
          query: { purchase_order_id: purchaseOrderId, exclude_bill_id: excludeBillId ?? undefined },
          signal,
        })
      ).data,
    staleTime: 5_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useSaveBillDraft() {
  const settle = useSettle();
  const qc = useQueryClient();
  return useMutation<BillDetail, unknown, { id: number | null; payload: BillPayload }>({
    mutationFn: async ({ id, payload }) =>
      (
        await bffJson(id ? `/api/bff/supplier-bills/${id}` : "/api/bff/supplier-bills", billDetailEnvelope, {
          method: id ? "PUT" : "POST",
          json: payload,
        })
      ).data,
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.bills.detail(data.id), data);
      settle();
    },
  });
}

export function useDeleteBillDraft() {
  const settle = useSettle();
  const qc = useQueryClient();
  return useMutation<{ id: number }, unknown, number>({
    mutationFn: async (id) => (await bffJson(`/api/bff/supplier-bills/${id}`, deletedEnvelope, { method: "DELETE" })).data,
    retry: false,
    onSuccess: ({ id }) => {
      qc.removeQueries({ queryKey: queryKeys.bills.detail(id) });
      settle();
    },
  });
}

export function useBillAction() {
  const settle = useSettle();
  const qc = useQueryClient();
  return useMutation<BillDetail, unknown, { id: number; action: "issue" | "void"; reason?: string }>({
    mutationFn: async ({ id, action, reason }) =>
      (
        await bffJson(`/api/bff/supplier-bills/${id}/${action}`, billDetailEnvelope, {
          method: "POST",
          ...(action === "void" ? { json: { reason } } : {}),
        })
      ).data,
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.bills.detail(data.id), data);
      settle();
    },
  });
}

/* ---------------------------------------------------------------- vouchers */

export function useVouchers(query: Query, enabled = true) {
  return useQuery<Page<VoucherRow>>({
    queryKey: queryKeys.vouchers.list(query as Record<string, unknown>),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/payment-vouchers", voucherListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useVoucher(id: number | null) {
  return useQuery<VoucherDetail>({
    queryKey: queryKeys.vouchers.detail(id ?? "none"),
    enabled: id !== null,
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/payment-vouchers/${id}`, voucherDetailEnvelope, { signal })).data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** POST /payment-vouchers. The payload carries a client_request_id, so a retry returns the same voucher. */
export function useRecordVoucher() {
  const settle = useSettle();
  const qc = useQueryClient();
  return useMutation<VoucherDetail, unknown, VoucherPayload>({
    mutationFn: async (payload) =>
      (await bffJson("/api/bff/payment-vouchers", voucherDetailEnvelope, { method: "POST", json: payload })).data,
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.vouchers.detail(data.id), data);
      settle();
    },
  });
}

export function useVoidVoucher() {
  const settle = useSettle();
  const qc = useQueryClient();
  return useMutation<VoucherDetail, unknown, { id: number; reason: string }>({
    mutationFn: async ({ id, reason }) =>
      (await bffJson(`/api/bff/payment-vouchers/${id}/void`, voucherDetailEnvelope, { method: "POST", json: { reason } })).data,
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.vouchers.detail(data.id), data);
      settle();
    },
  });
}

export async function openVoucherPdf(id: number): Promise<{ opened: boolean }> {
  return { opened: await openPdf(`/api/bff/payment-vouchers/${id}/pdf`) };
}

/* ---------------------------------------------------------------- AP aging */

export function useApAging(asOf: string, enabled = true) {
  return useQuery<ApAging>({
    queryKey: queryKeys.apAging.report(asOf),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/supplier-bills/ap-aging", apAgingEnvelope, { query: { as_of: asOf || undefined }, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}
