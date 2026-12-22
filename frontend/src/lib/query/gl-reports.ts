"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { z } from "zod";

import { bffJson } from "@/lib/api/browser";
import { apiEnvelope } from "@/lib/api/schemas/common";
import {
  accountLedgerSchema,
  balanceSheetSchema,
  profitAndLossSchema,
  trialBalanceSchema,
  vatReportSchema,
  whtReportSchema,
} from "@/lib/api/schemas/gl-reports";
import { queryKeys } from "./keys";

type Query = Record<string, string | number | undefined>;

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "not_found") return false;
  return failureCount < 1;
};

// Documents post entries on other pages, so nothing is kept fresh: a report shows the books as they are now.
function report<Data>(path: string, schema: z.ZodType<Data>) {
  const envelope = apiEnvelope(schema);
  return (query: Query) =>
    useQuery<Data>({
      queryKey: queryKeys.gl.report(path, query),
      queryFn: async ({ signal }) => (await bffJson(`/api/bff/gl/reports/${path}`, envelope, { query, signal })).data,
      placeholderData: keepPreviousData,
      retry: RETRY_ONCE_NOT_AUTH,
    });
}

export const useTrialBalance = report("trial-balance", trialBalanceSchema);
export const useProfitAndLoss = report("profit-and-loss", profitAndLossSchema);
export const useBalanceSheet = report("balance-sheet", balanceSheetSchema);
export const useAccountLedger = report("ledger", accountLedgerSchema);
export const useVatReport = report("vat", vatReportSchema);
export const useWhtReport = report("withholding-tax", whtReportSchema);
