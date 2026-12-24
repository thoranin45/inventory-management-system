"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { chatOrderDetailEnvelope, chatOrderPageEnvelope, chatOrderStatusEnvelope } from "@/lib/api/schemas/chat-orders";
import { splitThaiAddress } from "@/lib/split-thai-address";
import { queryKeys } from "./keys";

export interface ChatOrderQuery {
  page: number;
  page_size: number;
  search?: string;
  status?: string;
}

/** New ones come in by themselves, so the list asks again while the page is in view. */
export function useChatOrders(query: ChatOrderQuery, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.chatOrders.list({ ...query }),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/chat-orders", chatOrderPageEnvelope, { query: { ...query }, signal })).data,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
}

/** Not asked again behind the person's back: a form is filled from it. */
export function useChatOrder(id: number | null) {
  return useQuery({
    queryKey: queryKeys.chatOrders.detail(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      const { data } = await bffJson(`/api/bff/chat-orders/${id}`, chatOrderDetailEnvelope, { signal });
      return { ...data, address_parts: data.address ? await splitThaiAddress(data.address) : null };
    },
    refetchOnWindowFocus: false,
  });
}

/** Not an order after all, or back to the ones that wait. */
export function useSetChatOrderAside() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, to }: { id: number; to: "dismiss" | "reopen" }) =>
      (await bffJson(`/api/bff/chat-orders/${id}/${to}`, chatOrderStatusEnvelope, { method: "POST" })).data,
    retry: false,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.chatOrders.all });
      void qc.invalidateQueries({ queryKey: queryKeys.attentionBell });
    },
  });
}
