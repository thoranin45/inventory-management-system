"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import {
  apiKeysEnvelope,
  deletedEnvelope,
  documentEmailEnvelope,
  documentEmailsEnvelope,
  emailDefaultsEnvelope,
  integrationStatusEnvelope,
  newApiKeyEnvelope,
  outboxMessageEnvelope,
  outboxPageEnvelope,
  webhookEnvelope,
  webhooksEnvelope,
  webhookWithSecretEnvelope,
  type DocumentEmail,
  type DocumentEmailInput,
  type DocumentKind,
  type EmailDefaults,
  type IntegrationStatus,
  type OutboxMessage,
  type Webhook,
  type WebhookInput,
  type WebhookWithSecret,
  customerLineEnvelope,
  documentLinkEnvelope,
  documentLinksEnvelope,
  lineDefaultsEnvelope,
  lineLinkCodeEnvelope,
  lineMessageEnvelope,
  lineMessagesEnvelope,
  type CustomerLine,
  type DocumentLink,
  type LineDefaults,
  type LineDocumentInput,
  type LineKind,
  type LineLinkCode,
  type LineMessage,
} from "@/lib/api/schemas/integrations";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden") return false;
  return failureCount < 1;
};

export function useIntegrationStatus({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<IntegrationStatus>({
    queryKey: queryKeys.integrations.status,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/integrations/status", integrationStatusEnvelope, { signal })).data,
    staleTime: 60_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useWebhooks({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<Webhook[]>({
    queryKey: queryKeys.integrations.webhooks,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/integrations/webhooks", webhooksEnvelope, { signal })).data,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export interface OutboxParams {
  page: number;
  status?: string;
}

export function useOutbox(params: OutboxParams, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.integrations.outbox({ ...params }),
    enabled,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ page: String(params.page), page_size: "20" });
      if (params.status) query.set("status", params.status);
      return (await bffJson(`/api/bff/integrations/outbox?${query}`, outboxPageEnvelope, { signal })).data;
    },
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    // Queued messages change on their own while the dispatcher works.
    refetchInterval: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

function useIntegrationMutation<Vars, Result>(run: (vars: Vars) => Promise<Result>) {
  const qc = useQueryClient();
  return useMutation<Result, unknown, Vars>({
    mutationFn: run,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
      // the history of a document says that it was sent
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[1] === "trail" });
    },
  });
}

export function useCreateWebhook() {
  return useIntegrationMutation<WebhookInput, WebhookWithSecret>(async (json) =>
    (await bffJson("/api/bff/integrations/webhooks", webhookWithSecretEnvelope, { method: "POST", json })).data,
  );
}

export function useUpdateWebhook() {
  return useIntegrationMutation<{ id: number; changes: Partial<WebhookInput> & { is_active?: boolean } }, Webhook>(
    async ({ id, changes }) =>
      (await bffJson(`/api/bff/integrations/webhooks/${id}`, webhookEnvelope, { method: "PATCH", json: changes })).data,
  );
}

export function useRotateWebhookSecret() {
  return useIntegrationMutation<number, WebhookWithSecret>(async (id) =>
    (await bffJson(`/api/bff/integrations/webhooks/${id}/rotate-secret`, webhookWithSecretEnvelope, { method: "POST" })).data,
  );
}

export function useDeleteWebhook() {
  return useIntegrationMutation<number, { id: number; deleted: boolean }>(async (id) =>
    (await bffJson(`/api/bff/integrations/webhooks/${id}`, deletedEnvelope, { method: "DELETE" })).data,
  );
}

export function useTestWebhook() {
  return useIntegrationMutation<number, OutboxMessage>(async (id) =>
    (await bffJson(`/api/bff/integrations/webhooks/${id}/test`, outboxMessageEnvelope, { method: "POST" })).data,
  );
}

export function useRetryOutboxMessage() {
  return useIntegrationMutation<number, OutboxMessage>(async (id) =>
    (await bffJson(`/api/bff/integrations/outbox/${id}/retry`, outboxMessageEnvelope, { method: "POST" })).data,
  );
}

/* ---------------------------------------------------------------- I1: email a document */

export function useEmailDefaults(kind: DocumentKind, id: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<EmailDefaults>({
    queryKey: queryKeys.integrations.emailDefaults(kind, id),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/email/defaults?kind=${kind}&doc_id=${id}`, emailDefaultsEnvelope, { signal })).data,
    staleTime: 0,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

const WAITING = new Set(["PENDING", "SENDING"]);

export function useDocumentEmails(kind: DocumentKind, id: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<DocumentEmail[]>({
    queryKey: queryKeys.integrations.documentEmails(kind, id),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/email/messages?kind=${kind}&doc_id=${id}`, documentEmailsEnvelope, { signal })).data,
    staleTime: 5_000,
    // While an email waits in the queue its status changes on its own.
    refetchInterval: (query) => ((query.state.data ?? []).some((m) => WAITING.has(m.status)) ? 5_000 : false),
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useSendDocumentEmail() {
  return useIntegrationMutation<DocumentEmailInput, DocumentEmail>(async (json) =>
    (await bffJson("/api/bff/integrations/email/send", documentEmailEnvelope, { method: "POST", json })).data,
  );
}

export function useSendTestEmail() {
  return useIntegrationMutation<string, DocumentEmail>(async (to) =>
    (await bffJson("/api/bff/integrations/email/test", documentEmailEnvelope, { method: "POST", json: { to } })).data,
  );
}

/* ---------------------------------------------------------------- I2: LINE */

export function useCustomerLine(customerId: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<CustomerLine>({
    queryKey: queryKeys.integrations.customerLine(customerId),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/line/customers/${customerId}`, customerLineEnvelope, { signal })).data,
    staleTime: 0,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Link changes also change the customer rows (their LINE status). */
function useLineLinkMutation<Vars, Result>(run: (vars: Vars) => Promise<Result>) {
  const qc = useQueryClient();
  return useMutation<Result, unknown, Vars>({
    mutationFn: run,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

export function useCreateLineLinkCode() {
  return useLineLinkMutation<number, LineLinkCode>(async (customerId) =>
    (await bffJson(`/api/bff/integrations/line/customers/${customerId}/link-code`, lineLinkCodeEnvelope, { method: "POST" }))
      .data,
  );
}

export function useRemoveMessengerLink() {
  return useLineLinkMutation<number, CustomerLine>(async (customerId) =>
    (await bffJson(`/api/bff/integrations/messenger/customers/${customerId}/link`, customerLineEnvelope, { method: "DELETE" })).data,
  );
}

export function useRemoveLineLink() {
  return useLineLinkMutation<number, CustomerLine>(async (customerId) =>
    (await bffJson(`/api/bff/integrations/line/customers/${customerId}/link`, customerLineEnvelope, { method: "DELETE" })).data,
  );
}

export function useLineDefaults(kind: LineKind, id: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<LineDefaults>({
    queryKey: queryKeys.integrations.lineDefaults(kind, id),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/line/defaults?kind=${kind}&doc_id=${id}`, lineDefaultsEnvelope, { signal })).data,
    staleTime: 0,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useLineMessages(kind: LineKind, id: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<LineMessage[]>({
    queryKey: queryKeys.integrations.lineMessages(kind, id),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/line/messages?kind=${kind}&doc_id=${id}`, lineMessagesEnvelope, { signal })).data,
    staleTime: 5_000,
    refetchInterval: (query) => ((query.state.data ?? []).some((m) => WAITING.has(m.status)) ? 5_000 : false),
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useDocumentLinks(kind: LineKind, id: number, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<DocumentLink[]>({
    queryKey: queryKeys.integrations.documentLinks(kind, id),
    enabled,
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/integrations/line/document-links?kind=${kind}&doc_id=${id}`, documentLinksEnvelope, { signal }))
        .data,
    staleTime: 5_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useSendLineDocument() {
  return useIntegrationMutation<LineDocumentInput, LineMessage>(async (json) =>
    (await bffJson("/api/bff/integrations/line/send", lineMessageEnvelope, { method: "POST", json })).data,
  );
}

export function useRevokeDocumentLink() {
  return useIntegrationMutation<number, DocumentLink>(async (id) =>
    (await bffJson(`/api/bff/integrations/line/document-links/${id}/revoke`, documentLinkEnvelope, { method: "POST" })).data,
  );
}

/* ---------------------------------------------------- keys to hand in chat orders with */

export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.integrations.apiKeys,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/integrations/api-keys", apiKeysEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useCreateApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name: string }) =>
      (await bffJson("/api/bff/integrations/api-keys", newApiKeyEnvelope, { method: "POST", json: input })).data,
    retry: false,
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.integrations.apiKeys }),
  });
}

export function useDeleteApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      await bffJson(`/api/bff/integrations/api-keys/${id}`, deletedEnvelope, { method: "DELETE" });
    },
    retry: false,
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.integrations.apiKeys }),
  });
}
