"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { deletedEnvelope } from "@/lib/api/schemas/invoices";
import {
  candidatesEnvelope,
  employeeDetailEnvelope,
  employeeListEnvelope,
  filingsEnvelope,
  payAccessEnvelope,
  payRunDetailEnvelope,
  payRunListEnvelope,
  ruleSetsEnvelope,
  type EmployeeDetail,
  type EmployeePayload,
  type FilingPayload,
  type Filings,
  type PayAccess,
  type PayRatePayload,
  type PayRunChange,
  type PayRunDetail,
  type PayRunPayment,
  type RuleSet,
  type RuleSetPayload,
} from "@/lib/api/schemas/payroll";
import { queryKeys } from "./keys";

/** Employees and pay runs (admins who may see pay). */

const API = "/api/bff/payroll";
const RETRY_ONCE_NOT_REFUSED = (failureCount: number, error: unknown) => {
  const status = (error as { status?: number })?.status ?? 0;
  return (status < 400 || status >= 500) && failureCount < 1;
};

export function usePayAccess(enabled: boolean) {
  return useQuery<PayAccess>({
    queryKey: queryKeys.payroll.access,
    enabled,
    queryFn: async ({ signal }) => (await bffJson(`${API}/access`, payAccessEnvelope, { signal })).data,
    staleTime: 60_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

export function useEmployees() {
  return useQuery({
    queryKey: queryKeys.payroll.employees,
    queryFn: async ({ signal }) => (await bffJson(`${API}/employees`, employeeListEnvelope, { signal })).data.items,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

export function useEmployee(id: number) {
  return useQuery<EmployeeDetail>({
    queryKey: queryKeys.payroll.employee(id),
    queryFn: async ({ signal }) => (await bffJson(`${API}/employees/${id}`, employeeDetailEnvelope, { signal })).data,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

export function usePayRuns(query: Record<string, string | number | undefined>) {
  return useQuery({
    queryKey: queryKeys.payroll.runs(query),
    queryFn: async ({ signal }) => (await bffJson(`${API}/runs`, payRunListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

export function usePayRun(id: number) {
  return useQuery<PayRunDetail>({
    queryKey: queryKeys.payroll.run(id),
    queryFn: async ({ signal }) => (await bffJson(`${API}/runs/${id}`, payRunDetailEnvelope, { signal })).data,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

/** Who works in a month, and why some can't be in a new run. */
export function usePayCandidates(month: string) {
  return useQuery({
    queryKey: queryKeys.payroll.candidates(month),
    queryFn: async ({ signal }) =>
      (await bffJson(`${API}/candidates`, candidatesEnvelope, { query: { period_month: month }, signal })).data.items,
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

/** A change in the register reaches the drafts and the other way round, so everything of payroll is read again. */
function usePayrollMutation<Vars, Result>(run: (vars: Vars) => Promise<Result>, store?: (data: Result) => readonly unknown[]) {
  const qc = useQueryClient();
  return useMutation<Result, unknown, Vars>({
    mutationFn: run,
    retry: false,
    onSuccess: (data) => {
      if (store) qc.setQueryData(store(data), data);
      void qc.invalidateQueries({ queryKey: queryKeys.payroll.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}
const asEmployee = (e: EmployeeDetail) => queryKeys.payroll.employee(e.id);
const asRun = (r: PayRunDetail) => queryKeys.payroll.run(r.id);

export function useClaimPayAccess() {
  return usePayrollMutation<void, PayAccess>(
    async () => (await bffJson(`${API}/access/claim`, payAccessEnvelope, { method: "POST" })).data,
    () => queryKeys.payroll.access,
  );
}

export function useSaveEmployee() {
  return usePayrollMutation<{ id: number | null; payload: EmployeePayload }, EmployeeDetail>(
    async ({ id, payload }) =>
      (await bffJson(id ? `${API}/employees/${id}` : `${API}/employees`, employeeDetailEnvelope, { method: id ? "PUT" : "POST", json: payload })).data,
    asEmployee,
  );
}

export function useDeleteEmployee() {
  return usePayrollMutation<number, { id: number }>(
    async (id) => (await bffJson(`${API}/employees/${id}`, deletedEnvelope, { method: "DELETE" })).data,
  );
}

export function useSavePayRate(id: number) {
  return usePayrollMutation<PayRatePayload, EmployeeDetail>(
    async (json) => (await bffJson(`${API}/employees/${id}/rates`, employeeDetailEnvelope, { method: "POST", json })).data,
    asEmployee,
  );
}

export function useDeletePayRate(id: number) {
  return usePayrollMutation<number, EmployeeDetail>(
    async (rateId) => (await bffJson(`${API}/employees/${id}/rates/${rateId}`, employeeDetailEnvelope, { method: "DELETE" })).data,
    asEmployee,
  );
}

export function usePayrollRules() {
  return useQuery<RuleSet[]>({
    queryKey: queryKeys.payroll.rules,
    queryFn: async ({ signal }) => (await bffJson(`${API}/rules`, ruleSetsEnvelope, { signal })).data.items,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

export type RuleSetStep = { save: RuleSetPayload } | { check: number; checked_by_name: string } | { remove: number };

/** Save rates (which then need a check), record who checked them, or remove them. */
export function useChangePayrollRules() {
  return usePayrollMutation<RuleSetStep, RuleSet[]>(
    async (step) => {
      const [path, options] =
        "save" in step
          ? ["", { method: "POST", json: step.save } as const]
          : "check" in step
            ? [`/${step.check}/check`, { method: "POST", json: { checked_by_name: step.checked_by_name } } as const]
            : [`/${step.remove}`, { method: "DELETE" } as const];
      return (await bffJson(`${API}/rules${path}`, ruleSetsEnvelope, options)).data.items;
    },
    () => queryKeys.payroll.rules,
  );
}

export function usePayrollFilings(year: number) {
  return useQuery<Filings>({
    queryKey: queryKeys.payroll.filings(year),
    queryFn: async ({ signal }) => (await bffJson(`${API}/filings`, filingsEnvelope, { query: { year }, signal })).data,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_REFUSED,
  });
}

/** Record that a form was sent in or a certificate handed over, or take that back. */
export function useChangePayrollFilings(year: number) {
  const qc = useQueryClient();
  return usePayrollMutation<{ send: FilingPayload } | { undo: number }, Filings>(
    async (step) => {
      const { data } =
        "send" in step
          ? await bffJson(`${API}/filings`, filingsEnvelope, { method: "POST", json: step.send })
          : await bffJson(`${API}/filings/${step.undo}`, filingsEnvelope, { method: "DELETE" });
      void qc.invalidateQueries({ queryKey: queryKeys.attentionBell });
      return data;
    },
    () => queryKeys.payroll.filings(year),
  );
}

export function useCreatePayRun() {
  return usePayrollMutation<{ period_month: string; employee_ids: number[] }, PayRunDetail>(
    async (json) => (await bffJson(`${API}/runs`, payRunDetailEnvelope, { method: "POST", json })).data,
    asRun,
  );
}

export function useUpdatePayRun(id: number) {
  return usePayrollMutation<PayRunChange, PayRunDetail>(
    async (json) => (await bffJson(`${API}/runs/${id}`, payRunDetailEnvelope, { method: "PUT", json })).data,
    asRun,
  );
}

export function useDeletePayRun() {
  return usePayrollMutation<number, { id: number }>(
    async (id) => (await bffJson(`${API}/runs/${id}`, deletedEnvelope, { method: "DELETE" })).data,
  );
}

export type PayRunStep =
  | { step: "confirm"; expected_net_total: string }
  | { step: "reopen" }
  | ({ step: "pay"; expected_net_total: string } & PayRunPayment)
  | { step: "void"; reason: string };

/** Confirm, reopen, pay or void. The total goes along: nobody confirms or pays an amount they didn't see. */
export function usePayRunStep(id: number) {
  const qc = useQueryClient();
  return usePayrollMutation<PayRunStep, PayRunDetail>(async ({ step, ...json }) => {
    const { data } = await bffJson(`${API}/runs/${id}/${step}`, payRunDetailEnvelope, { method: "POST", json });
    if (step === "pay" || step === "void") void qc.invalidateQueries({ queryKey: queryKeys.gl.all }); // it posts an entry
    return data;
  }, asRun);
}
