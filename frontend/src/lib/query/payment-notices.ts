"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { noticeDetailEnvelope, noticePageEnvelope } from "@/lib/api/schemas/payment-notices";
import { queryKeys } from "./keys";

export interface NoticeQuery {
  page: number;
  page_size: number;
  search?: string;
  status?: string;
}

/** New ones come in by themselves, so the list asks again while the page is in view. */
export function usePaymentNotices(query: NoticeQuery, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.paymentNotices.list({ ...query }),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/payment-notices", noticePageEnvelope, { query: { ...query }, signal })).data,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
}

export function usePaymentNotice(id: number) {
  return useQuery({
    queryKey: queryKeys.paymentNotices.detail(id),
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/payment-notices/${id}`, noticeDetailEnvelope, { signal })).data,
  });
}

export const slipUrl = (id: number) => `/api/bff/payment-notices/${id}/slip`;

export type NoticeAnswer =
  | { action: "paid"; json: { amount: string; paid_on: string } }
  | { action: "receipt"; json: { payment_receipt_id: number } }
  | { action: "refuse"; json: { reason: string } };

/** After any answer, also one given while recording a receipt: what the notice was about has changed too. */
export function useNoticesChanged() {
  const qc = useQueryClient();
  return () => {
    for (const queryKey of [queryKeys.paymentNotices.all, queryKeys.attentionBell, queryKeys.sales.all, queryKeys.attachments.all, queryKeys.audit.all]) {
      void qc.invalidateQueries({ queryKey });
    }
  };
}

/** What came of a notice, other than a new receipt (useRecordPayment with `payment_notice_id`). */
export function useAnswerNotice(id: number) {
  const changed = useNoticesChanged();
  return useMutation({
    mutationFn: async ({ action, json }: NoticeAnswer) =>
      (await bffJson(`/api/bff/payment-notices/${id}/${action}`, noticeDetailEnvelope, { method: "POST", json })).data,
    retry: false,
    onSettled: changed,
  });
}
