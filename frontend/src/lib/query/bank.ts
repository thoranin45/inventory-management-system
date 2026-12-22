"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffUpload } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import {
  autoMatchEnvelope,
  bankAccountEnvelope,
  bankAccountsEnvelope,
  bankStatementsEnvelope,
  bankTransactionEnvelope,
  bankTransactionsEnvelope,
  statementImportedEnvelope,
  statementPreviewEnvelope,
  statementRemovedEnvelope,
  type BankAccount,
  type BankAccountInput,
  type BankStatement,
  type BankTransaction,
  type BankTransactionPage,
  type MatchKind,
  type StatementImported,
  type StatementLayout,
  type StatementPreview,
} from "@/lib/api/schemas/bank";
import { queryKeys } from "./keys";

type Query = Record<string, string | number | boolean | undefined | null>;

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "not_found" || kind === "validation") return false;
  return failureCount < 1;
};

export function useBankAccounts(enabled = true) {
  return useQuery<BankAccount[]>({
    queryKey: queryKeys.bank.accounts,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/bank/accounts", bankAccountsEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useBankStatements(accountId: number | null) {
  return useQuery<BankStatement[]>({
    queryKey: queryKeys.bank.statements(accountId ?? 0),
    enabled: accountId !== null,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/bank/accounts/${accountId}/statements`, bankStatementsEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useBankTransactions(query: Query, enabled: boolean) {
  return useQuery<BankTransactionPage>({
    queryKey: queryKeys.bank.transactions(query as Record<string, unknown>),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson("/api/bff/bank/transactions", bankTransactionsEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useBankTransaction(id: number | null) {
  return useQuery<BankTransaction>({
    queryKey: queryKeys.bank.transaction(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/bank/transactions/${id}`, bankTransactionEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

function useBankMutation<V, R>(mutationFn: (values: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation<R, unknown, V>({
    mutationFn,
    retry: false,
    // A refusal often means someone else changed the transaction: show how it is now either way.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.bank.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

export function useSaveBankAccount() {
  return useBankMutation<{ id: number | null; values: BankAccountInput }, BankAccount>(async ({ id, values }) =>
    (
      await bffJson(id ? `/api/bff/bank/accounts/${id}` : "/api/bff/bank/accounts", bankAccountEnvelope, {
        method: id ? "PUT" : "POST",
        json: values,
      })
    ).data,
  );
}

type StatementFile = { accountId: number; file: File; layout: StatementLayout | null };
const statementForm = ({ file, layout }: StatementFile) => {
  const form = new FormData();
  form.append("file", file, file.name);
  if (layout) form.append("layout", JSON.stringify(layout));
  return form;
};

/** Reads the file and says what an import would add. Saves nothing. */
export function usePreviewStatement() {
  return useMutation<StatementPreview, unknown, StatementFile>({
    mutationFn: async (values) =>
      (await bffUpload(`/api/bff/bank/accounts/${values.accountId}/statements/preview`, statementForm(values), statementPreviewEnvelope)).data,
    retry: false,
  });
}

/** Rows an earlier file already brought are left out, so a retry never brings anything in twice. */
export function useImportStatement() {
  return useBankMutation<StatementFile, StatementImported>(async (values) =>
    (await bffUpload(`/api/bff/bank/accounts/${values.accountId}/statements`, statementForm(values), statementImportedEnvelope)).data,
  );
}

export function useRemoveStatement() {
  return useBankMutation<number, { id: number; removed: number }>(async (id) =>
    (await bffJson(`/api/bff/bank/statements/${id}`, statementRemovedEnvelope, { method: "DELETE" })).data,
  );
}

export function useAutoMatch() {
  return useBankMutation<number, { matched: number }>(async (accountId) =>
    (await bffJson(`/api/bff/bank/accounts/${accountId}/auto-match`, autoMatchEnvelope, { method: "POST" })).data,
  );
}

type TransactionAction =
  | { id: number; action: "match"; json: { kind: MatchKind; id: number } }
  | { id: number; action: "ignore"; json: { reason: string } }
  | { id: number; action: "reopen"; json?: undefined };

export function useTransactionAction() {
  return useBankMutation<TransactionAction, BankTransaction>(async ({ id, action, json }) =>
    (await bffJson(`/api/bff/bank/transactions/${id}/${action}`, bankTransactionEnvelope, { method: "POST", ...(json ? { json } : {}) })).data,
  );
}
