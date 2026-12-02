"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { grossProfitEnvelope, type GrossProfit, type ProfitGroup } from "@/lib/api/schemas/costing";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "conflict") return false;
  return failureCount < 1;
};

export type ProfitQuery = { date_from: string; date_to: string; group_by: ProfitGroup };

/** F4a: gross profit of issued invoices in a date range (Admin only). */
export function useGrossProfit(query: ProfitQuery, enabled = true) {
  return useQuery<GrossProfit>({
    queryKey: queryKeys.profit.report(query),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/invoices/gross-profit", grossProfitEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}
