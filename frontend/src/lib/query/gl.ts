"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import {
  changedPeriodsEnvelope,
  closeCheckEnvelope,
  documentPostingsEnvelope,
  fiscalYearEnvelope,
  fiscalYearsEnvelope,
  glAccountEnvelope,
  glAccountsEnvelope,
  glDeletedEnvelope,
  journalEntryEnvelope,
  journalListEnvelope,
  openingBalancesEnvelope,
  openingSuggestionEnvelope,
  postingEnvelope,
  postingListEnvelope,
  postingRunEnvelope,
  postingSetupEnvelope,
  postingStatusEnvelope,
  quickEntriesEnvelope,
  type CloseCheck,
  type DocumentPostings,
  type FiscalYear,
  type FiscalYearInput,
  type GlAccount,
  type GlAccountInput,
  type GlAccountUpdate,
  type GlPosting,
  type JournalEntryDetail,
  type JournalEntryRow,
  type JournalLineInput,
  type ManualEntryInput,
  type OpeningBalances,
  type OpeningSuggestion,
  type PostingRole,
  type PostingRun,
  type PostingSetup,
  type PostingStatus,
  type QuickEntry,
  type QuickEntryInput,
  type SourceType,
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
      void qc.invalidateQueries({ queryKey: queryKeys.bank.all }); // an entry can be for a bank transaction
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

/* ---------------------------------------------------------------- everyday entries: "pay rent" and its account */

export function useQuickEntries() {
  return useQuery<QuickEntry[]>({
    queryKey: queryKeys.gl.quickEntries,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/quick-entries", quickEntriesEnvelope, { signal })).data,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Adds a line (`id` null) or replaces one. */
export function useSaveQuickEntry() {
  return useGlMutation<{ id: number | null; values: QuickEntryInput }, QuickEntry[]>(async ({ id, values }) =>
    (
      await bffJson(id === null ? "/api/bff/gl/quick-entries" : `/api/bff/gl/quick-entries/${id}`, quickEntriesEnvelope, {
        method: id === null ? "POST" : "PUT",
        json: values,
      })
    ).data,
  );
}

export function useDeleteQuickEntry() {
  return useGlMutation<number, QuickEntry[]>(async (id) =>
    (await bffJson(`/api/bff/gl/quick-entries/${id}`, quickEntriesEnvelope, { method: "DELETE" })).data,
  );
}

export function useAddSuggestedQuickEntries() {
  return useGlMutation<void, QuickEntry[]>(async () =>
    (await bffJson("/api/bff/gl/quick-entries/suggested", quickEntriesEnvelope, { method: "POST" })).data,
  );
}

/* ---------------------------------------------------------------- GL1: posting documents */

type Query = Record<string, string | number | boolean | undefined | null>;
type Page<T> = { items: T[]; pagination: { page: number; page_size: number; total_items: number; total_pages: number } };

export function usePostingSetup() {
  return useQuery<PostingSetup>({
    queryKey: queryKeys.gl.postingSetup,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/posting-setup", postingSetupEnvelope, { signal })).data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useSavePostingSettings() {
  return useGlMutation<{ enabled: boolean; start_date: string | null }, PostingSetup>(async (json) =>
    (await bffJson("/api/bff/gl/posting-setup/settings", postingSetupEnvelope, { method: "PUT", json })).data,
  );
}

export function useSetPostingRule() {
  return useGlMutation<{ role: PostingRole; account_id: number }, PostingSetup>(async ({ role, account_id }) =>
    (await bffJson(`/api/bff/gl/posting-setup/rules/${role}`, postingSetupEnvelope, { method: "PUT", json: { account_id } })).data,
  );
}

export function useFillDefaultRules() {
  return useGlMutation<void, PostingSetup>(async () =>
    (await bffJson("/api/bff/gl/posting-setup/default-rules", postingSetupEnvelope, { method: "POST" })).data,
  );
}

// Documents post entries on other pages, so none of these are kept: a page shows the ledger as it is now.

export function usePostingStatus(enabled: boolean) {
  return useQuery<PostingStatus>({
    queryKey: queryKeys.gl.postingStatus,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/postings/status", postingStatusEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function usePostings(query: Query, enabled: boolean) {
  return useQuery<Page<GlPosting>>({
    queryKey: queryKeys.gl.postings(query),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/postings", postingListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** One step of catching up; the page repeats it with the returned `started_at` until nothing remains. */
export function useRunPostings() {
  return useGlMutation<string | null, PostingRun>(async (started_at) =>
    (await bffJson("/api/bff/gl/postings/run", postingRunEnvelope, { method: "POST", json: { started_at } })).data,
  );
}

export function useJournalEntries(query: Query, enabled: boolean) {
  return useQuery<Page<JournalEntryRow>>({
    queryKey: queryKeys.gl.journal(query),
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/journal-entries", journalListEnvelope, { query, signal })).data,
    placeholderData: keepPreviousData,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useJournalEntry(id: number | null) {
  return useQuery<JournalEntryDetail>({
    queryKey: queryKeys.gl.journalEntry(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/gl/journal-entries/${id}`, journalEntryEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** The ledger side of one document. `status` is part of the key, so issuing or voiding reads it again. */
export function useDocumentPostings(type: SourceType, id: number, status: string) {
  return useQuery<DocumentPostings>({
    queryKey: queryKeys.gl.document(type, id, status),
    enabled: status !== "DRAFT",
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/gl/documents/${type}/${id}`, documentPostingsEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/* ---------------------------------------------------------------- GL2: manual entries, opening balances, closing */

/** `key` stays the same for one opened form, so a retry after a lost answer returns the same entry. */
export function usePostManualEntry() {
  return useGlMutation<{ values: ManualEntryInput; key: string }, JournalEntryDetail>(async ({ values, key }) =>
    (
      await bffJson("/api/bff/gl/journal-entries", journalEntryEnvelope, {
        method: "POST",
        json: values,
        headers: { "Idempotency-Key": key },
      })
    ).data,
  );
}

export function useReverseManualEntry() {
  return useGlMutation<{ id: number; entry_date: string; reason: string }, JournalEntryDetail>(async ({ id, ...json }) =>
    (await bffJson(`/api/bff/gl/journal-entries/${id}/reverse`, journalEntryEnvelope, { method: "POST", json })).data,
  );
}

export function useOpeningBalances() {
  return useQuery<OpeningBalances>({
    queryKey: queryKeys.gl.opening,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/gl/opening-balances", openingBalancesEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Asked for with a button, and always worked out again. */
export function useSuggestOpeningBalances() {
  return useMutation<OpeningSuggestion, unknown, void>({
    mutationFn: async () => (await bffJson("/api/bff/gl/opening-balances/suggestion", openingSuggestionEnvelope)).data,
    retry: false,
  });
}

export function useSaveOpeningBalances() {
  return useGlMutation<{ replaces_entry_id: number | null; lines: JournalLineInput[] }, OpeningBalances>(async (json) =>
    (await bffJson("/api/bff/gl/opening-balances", openingBalancesEnvelope, { method: "PUT", json })).data,
  );
}

export function useRemoveOpeningBalances() {
  return useGlMutation<number, OpeningBalances>(async (entryId) =>
    (await bffJson(`/api/bff/gl/opening-balances/${entryId}`, openingBalancesEnvelope, { method: "DELETE" })).data,
  );
}

export function useCloseCheck(periodId: number) {
  return useQuery<CloseCheck>({
    queryKey: queryKeys.gl.closeCheck(periodId),
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/gl/periods/${periodId}/close-check`, closeCheckEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useClosePeriod() {
  return useGlMutation<number, Pick<CloseCheck, "periods">>(async (id) =>
    (await bffJson(`/api/bff/gl/periods/${id}/close`, changedPeriodsEnvelope, { method: "POST" })).data,
  );
}

export function useReopenPeriod() {
  return useGlMutation<{ id: number; reason: string }, Pick<CloseCheck, "periods">>(async ({ id, reason }) =>
    (await bffJson(`/api/bff/gl/periods/${id}/reopen`, changedPeriodsEnvelope, { method: "POST", json: { reason } })).data,
  );
}

/** Post a document whose own period is closed on a later date. */
export function useMovePosting() {
  return useGlMutation<{ id: number; entry_date: string }, GlPosting>(async ({ id, entry_date }) =>
    (await bffJson(`/api/bff/gl/postings/${id}/move`, postingEnvelope, { method: "POST", json: { entry_date } })).data,
  );
}
