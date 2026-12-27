"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { lineNewsEnvelope, shortNewsEnvelope, type LineNews, type NewsKind, type ShortLine, type ShortNews } from "@/lib/api/schemas/line-orders";
import { queryKeys } from "./keys";

const WAITING = ["PENDING", "SENDING"];

export function useOrderNews(orderId: number, enabled: boolean) {
  return useQuery<LineNews>({
    queryKey: queryKeys.sales.line(orderId),
    enabled,
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/sales-orders/${orderId}/line`, lineNewsEnvelope, { signal })).data,
    // until the message has left
    refetchInterval: ({ state }) => (state.data?.news.some((n) => WAITING.includes(n.sent[0]?.status)) ? 5_000 : false),
  });
}

/** Pressing twice tells the customer once: the server knows the words it has sent. */
export function useSendOrderNews(orderId: number) {
  const qc = useQueryClient();
  return useMutation<LineNews, unknown, NewsKind>({
    mutationFn: async (kind) => (await bffJson(`/api/bff/sales-orders/${orderId}/line/${kind}`, lineNewsEnvelope, { method: "POST" })).data,
    retry: false,
    onSuccess: (data) => qc.setQueryData(queryKeys.sales.line(orderId), data),
  });
}

export function useShortNews(chatOrderId: number) {
  return useQuery<ShortNews>({
    queryKey: queryKeys.chatOrders.line(chatOrderId),
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/chat-orders/${chatOrderId}/line`, shortNewsEnvelope, { signal })).data,
  });
}

export function useSendShort(chatOrderId: number) {
  const qc = useQueryClient();
  return useMutation<ShortNews, unknown, ShortLine[]>({
    mutationFn: async (lines) => (await bffJson(`/api/bff/chat-orders/${chatOrderId}/line-short`, shortNewsEnvelope, { method: "POST", json: { lines } })).data,
    retry: false,
    onSuccess: (data) => qc.setQueryData(queryKeys.chatOrders.line(chatOrderId), data),
  });
}
