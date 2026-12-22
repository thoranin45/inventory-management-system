"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import {
  fiscalYearEnvelope,
  fiscalYearsEnvelope,
  glAccountEnvelope,
  glAccountsEnvelope,
  glDeletedEnvelope,
  type FiscalYear,
  type FiscalYearInput,
  type GlAccount,
  type GlAccountInput,
  type GlAccountUpdate,
} from "@/lib/api/schemas/gl";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden") return false;
  return failureCount < 1;
};

/** The whole chart in tree order (each group followed by what is inside it). */
export function useGlAccounts({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<GlAccount[]>({
    queryKey: queryKeys.gl.accounts,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/accounts", glAccountsEnvelope, { signal })).data,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useFiscalYears({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<FiscalYear[]>({
    queryKey: queryKeys.gl.fiscalYears,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/fiscal-years", fiscalYearsEnvelope, { signal })).data,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

function useGlMutation<Vars, Result>(run: (vars: Vars) => Promise<Result>) {
  const qc = useQueryClient();
  return useMutation<Result, unknown, Vars>({
    mutationFn: run,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.gl.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

export function useInstallChartTemplate() {
  return useGlMutation<void, GlAccount[]>(async () =>
    (await bffJson("/api/bff/gl/accounts/template", glAccountsEnvelope, { method: "POST", json: { template: "thai_sme" } })).data,
  );
}

export function useCreateGlAccount() {
  return useGlMutation<GlAccountInput, GlAccount>(async (json) =>
    (await bffJson("/api/bff/gl/accounts", glAccountEnvelope, { method: "POST", json })).data,
  );
}

export function useUpdateGlAccount() {
  return useGlMutation<{ id: number; values: GlAccountUpdate }, GlAccount>(async ({ id, values }) =>
    (await bffJson(`/api/bff/gl/accounts/${id}`, glAccountEnvelope, { method: "PUT", json: values })).data,
  );
}

export function useDeleteGlAccount() {
  return useGlMutation<number, { id: number; deleted: boolean }>(async (id) =>
    (await bffJson(`/api/bff/gl/accounts/${id}`, glDeletedEnvelope, { method: "DELETE" })).data,
  );
}

export function useCreateFiscalYear() {
  return useGlMutation<FiscalYearInput, FiscalYear>(async (json) =>
    (await bffJson("/api/bff/gl/fiscal-years", fiscalYearEnvelope, { method: "POST", json })).data,
  );
}

export function useDeleteFiscalYear() {
  return useGlMutation<number, { id: number; deleted: boolean }>(async (id) =>
    (await bffJson(`/api/bff/gl/fiscal-years/${id}`, glDeletedEnvelope, { method: "DELETE" })).data,
  );
}
