"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { accountingPackEnvelope, type AccountingPack } from "@/lib/api/schemas/accounting-pack";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "conflict") return false;
  return failureCount < 1;
};

/** F5: what the accounting pack for a period contains (Admin only). */
export function useAccountingPack(dateFrom: string, dateTo: string, enabled = true) {
  return useQuery<AccountingPack>({
    queryKey: queryKeys.accountingPack.summary(dateFrom, dateTo),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/accounting-pack", accountingPackEnvelope, {
        query: { date_from: dateFrom, date_to: dateTo }, signal,
      })).data,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}
