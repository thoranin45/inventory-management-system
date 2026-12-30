import { z } from "zod";

import { apiEnvelope, paginated } from "./common";

/**
 * I0: /api/v1/integrations (Admin only). Mirrors app/services/outbox_service.py:
 * endpoint_view, message_view and status_service.
 */

export const OUTBOUND_MODES = ["off", "simulate", "live"] as const;
export type OutboundMode = (typeof OUTBOUND_MODES)[number];

export const OUTBOX_STATUSES = ["PENDING", "SENDING", "SENT", "SIMULATED", "DEAD", "CANCELLED"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** I1: email settings as the server reports them (never the password). */
export const emailStatusSchema = z.object({
  mode: z.string(),
  configured: z.boolean(),
  from_address: z.string().nullish(),
  from_name: z.string().nullish(),
  reply_to: z.string().nullish(),
  host: z.string().nullish(),
  port: z.number().nullish(),
  security: z.string().nullish(),
});
export type EmailStatus = z.infer<typeof emailStatusSchema>;

/** I2: the server's LINE Official Account settings (never the secret or token). */
export const lineStatusSchema = z.object({
  mode: z.string(),
  configured: z.boolean(),
  oa_basic_id: z.string().nullish(),
  add_friend_url: z.string().nullish(),
  public_base_url: z.string().nullish(),
  webhook_url: z.string().nullish(),
  document_link_days: z.number(),
  link_code_days: z.number(),
});
export type LineStatus = z.infer<typeof lineStatusSchema>;

/** The server's settings for the shop's Facebook Page (never the secret, the token or the verify token). */
export const messengerStatusSchema = z.object({
  mode: z.string(),
  configured: z.boolean(),
  page_id: z.string().nullish(),
  webhook_url: z.string().nullish(),
  templates_approved: z.boolean(),
});
export type MessengerStatus = z.infer<typeof messengerStatusSchema>;

export const integrationStatusSchema = z.object({
  outbound_mode: z.string(),
  event_types: z.array(z.string()),
  max_attempts: z.number(),
  signature_header: z.string(),
  email: emailStatusSchema.optional(),
  line: lineStatusSchema.optional(),
  messenger: messengerStatusSchema.optional(),
});
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>;

export const webhookSchema = z.object({
  id: z.number(),
  name: z.string(),
  url: z.string(),
  event_types: z.array(z.string()),
  is_active: z.boolean(),
  secret_version: z.number(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  pending_count: z.number(),
  dead_count: z.number(),
});
export type Webhook = z.infer<typeof webhookSchema>;

export const webhookWithSecretSchema = z.object({ endpoint: webhookSchema, secret: z.string() });
export type WebhookWithSecret = z.infer<typeof webhookWithSecretSchema>;

export const outboxMessageSchema = z.object({
  id: z.number(),
  channel: z.string(),
  event_type: z.string(),
  event_id: z.string(),
  webhook_id: z.number().nullish(),
  webhook_name: z.string().nullish(),
  status: z.string(),
  attempts: z.number(),
  next_attempt_at: z.string().nullish(),
  last_status_code: z.number().nullish(),
  last_error: z.string().nullish(),
  created_at: z.string().nullish(),
  sent_at: z.string().nullish(),
  payload: z.unknown(),
});
export type OutboxMessage = z.infer<typeof outboxMessageSchema>;

export const integrationStatusEnvelope = apiEnvelope(integrationStatusSchema);
export const webhooksEnvelope = apiEnvelope(z.array(webhookSchema));
export const webhookEnvelope = apiEnvelope(webhookSchema);
export const webhookWithSecretEnvelope = apiEnvelope(webhookWithSecretSchema);
export const outboxMessageEnvelope = apiEnvelope(outboxMessageSchema);
export const outboxPageEnvelope = apiEnvelope(paginated(outboxMessageSchema));
export const deletedEnvelope = apiEnvelope(z.object({ id: z.number(), deleted: z.boolean() }));

/**
 * Same rules as app/schemas/outbox_schema.py, so most mistakes show before a
 * round trip. Each message is a dictionary key; the form translates it.
 */
export const webhookFormSchema = z.object({
  name: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length > 0, "integrations.errNameRequired")
    .refine((v) => v.length <= 100, "integrations.errNameLong"),
  url: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length <= 500, "integrations.errUrlLong")
    .refine((v) => /^https?:\/\/[^/?#@\s]+([/?#]\S*)?$/.test(v), "integrations.errUrl"),
  event_types: z.array(z.string()).min(1, "integrations.errEvents"),
});
export type WebhookForm = z.input<typeof webhookFormSchema>;
export type WebhookInput = z.output<typeof webhookFormSchema>;

/* ---------------------------------------------------------------- I1: email a document */

/** Mirrors app/services/document_pdf.py KINDS. */
export const DOCUMENT_KINDS = [
  "quotation",
  "invoice",
  "adjustment_note",
  "billing_note",
  "payment_receipt",
  "purchase_order",
  "payment_voucher",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const MAX_EMAIL_RECIPIENTS = 5;

export const documentEmailSchema = z.object({
  id: z.number(),
  event_type: z.string(),
  kind: z.string().nullish(),
  doc_id: z.number().nullish(),
  number: z.string().nullish(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string().nullish(),
  requested_by: z.string().nullish(),
  status: z.string(),
  attempts: z.number(),
  last_error: z.string().nullish(),
  created_at: z.string().nullish(),
  sent_at: z.string().nullish(),
});
export type DocumentEmail = z.infer<typeof documentEmailSchema>;

export const emailDefaultsSchema = z.object({
  kind: z.string(),
  doc_id: z.number(),
  number: z.string().nullish(),
  status: z.string(),
  sendable: z.boolean(),
  party: z.enum(["customer", "supplier"]),
  party_name: z.string().nullish(),
  to: z.array(z.string()),
  subject: z.string(),
  message: z.string(),
  email: emailStatusSchema,
});
export type EmailDefaults = z.infer<typeof emailDefaultsSchema>;

export const documentEmailEnvelope = apiEnvelope(documentEmailSchema);
export const documentEmailsEnvelope = apiEnvelope(z.array(documentEmailSchema));
export const emailDefaultsEnvelope = apiEnvelope(emailDefaultsSchema);

// Same practical check as app/schemas/outbox_schema.py (_EMAIL_PATTERN).
const EMAIL_PATTERN = /^[^@\s,;<>"']+@[^@\s,;<>"']+\.[^@\s,;<>"']+$/;

/** Addresses typed one per line, or separated by commas / semicolons; duplicates dropped. */
export function splitAddresses(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const value = part.trim();
    if (value && !out.some((v) => v.toLowerCase() === value.toLowerCase())) out.push(value);
  }
  return out;
}

const addressList = (required: boolean) =>
  z
    .string()
    .transform(splitAddresses)
    .refine((list) => !required || list.length > 0, "integrations.errEmailTo")
    .refine((list) => list.every((a) => a.length <= 254 && EMAIL_PATTERN.test(a)), "integrations.errEmailAddress")
    .refine((list) => list.length <= MAX_EMAIL_RECIPIENTS, "integrations.errEmailMany");

/** The "email this document" form. Each message is a dictionary key. */
export const documentEmailFormSchema = z.object({
  to: addressList(true),
  cc: addressList(false),
  subject: z
    .string()
    .transform((v) => v.split(/\s+/).filter(Boolean).join(" "))
    .refine((v) => v.length > 0, "integrations.errEmailSubject")
    .refine((v) => v.length <= 200, "integrations.errEmailSubjectLong"),
  message: z.string().refine((v) => v.length <= 4000, "integrations.errEmailMessageLong"),
});
export type DocumentEmailForm = z.input<typeof documentEmailFormSchema>;
export type DocumentEmailInput = z.output<typeof documentEmailFormSchema> & { kind: DocumentKind; doc_id: number };

export const testEmailFormSchema = z.object({ to: addressList(true).refine((l) => l.length === 1, "integrations.errEmailOne") });

/** Statuses in which a document can be emailed (app/services/document_pdf.py ``sendable``). */
const EMAILABLE: Record<DocumentKind, readonly string[]> = {
  quotation: ["ISSUED", "ACCEPTED", "REJECTED", "CONVERTED"],
  invoice: ["ISSUED"],
  adjustment_note: ["ISSUED"],
  billing_note: ["ISSUED"],
  payment_receipt: ["ISSUED"],
  purchase_order: ["CONFIRMED", "PARTIALLY_RECEIVED", "RECEIVED"],
  payment_voucher: ["ISSUED"],
};

export function canEmail(kind: DocumentKind, status: string | null | undefined): boolean {
  return !!status && EMAILABLE[kind].includes(status);
}

/* ---------------------------------------------------------------- I2: LINE */

/** Customer documents (LINE goes to customers only). Mirrors app/services/line_service.py. */
export const LINE_KINDS = ["quotation", "invoice", "adjustment_note", "billing_note", "payment_receipt"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export function canSendLine(kind: DocumentKind, status: string | null | undefined): boolean {
  return (LINE_KINDS as readonly string[]).includes(kind) && canEmail(kind, status);
}

export const LINE_LINK_STATUSES = ["NONE", "LINKED", "BLOCKED"] as const;
export type LineLinkStatus = (typeof LINE_LINK_STATUSES)[number];

export const customerLineSchema = z.object({
  customer_id: z.number(),
  status: z.enum(LINE_LINK_STATUSES),
  linked_at: z.string().nullish(),
  unfollowed_at: z.string().nullish(),
  open_code_expires_at: z.string().nullish(),
  /** false for the walk-in customer */
  can_link: z.boolean().nullish(),
  line: lineStatusSchema,
  messenger: z
    .object({ configured: z.boolean(), status: z.enum(["NONE", "LINKED"]), linked_at: z.string().nullish(), name: z.string().nullish() })
    .optional(),
});
export type CustomerLine = z.infer<typeof customerLineSchema>;

export const lineLinkCodeSchema = z.object({
  customer_id: z.number(),
  code: z.string(),
  expires_at: z.string(),
  line: lineStatusSchema,
});
export type LineLinkCode = z.infer<typeof lineLinkCodeSchema>;

export const lineDefaultsSchema = z.object({
  kind: z.string(),
  doc_id: z.number(),
  number: z.string().nullish(),
  status: z.string(),
  sendable: z.boolean(),
  customer_id: z.number().nullish(),
  customer_name: z.string().nullish(),
  customer_line_status: z.enum(LINE_LINK_STATUSES),
  preview: z.string(),
  line: lineStatusSchema,
});
export type LineDefaults = z.infer<typeof lineDefaultsSchema>;

export const lineMessageSchema = z.object({
  id: z.number(),
  event_type: z.string(),
  kind: z.string().nullish(),
  doc_id: z.number().nullish(),
  number: z.string().nullish(),
  customer_id: z.number().nullish(),
  customer_name: z.string().nullish(),
  link_id: z.number().nullish(),
  requested_by: z.string().nullish(),
  status: z.string(),
  attempts: z.number(),
  last_error: z.string().nullish(),
  created_at: z.string().nullish(),
  sent_at: z.string().nullish(),
});
export type LineMessage = z.infer<typeof lineMessageSchema>;

export const documentLinkSchema = z.object({
  id: z.number(),
  kind: z.string(),
  doc_id: z.number(),
  state: z.enum(["ACTIVE", "EXPIRED", "REVOKED"]),
  created_by: z.string().nullish(),
  created_at: z.string().nullish(),
  expires_at: z.string(),
  revoked_at: z.string().nullish(),
  revoked_by: z.string().nullish(),
  open_count: z.number(),
  last_opened_at: z.string().nullish(),
});
export type DocumentLink = z.infer<typeof documentLinkSchema>;

export const MAX_LINE_NOTE = 1000;
export interface LineDocumentInput {
  kind: LineKind;
  doc_id: number;
  note?: string | null;
}

export const customerLineEnvelope = apiEnvelope(customerLineSchema);
export const lineLinkCodeEnvelope = apiEnvelope(lineLinkCodeSchema);
export const lineDefaultsEnvelope = apiEnvelope(lineDefaultsSchema);
export const lineMessageEnvelope = apiEnvelope(lineMessageSchema);
export const lineMessagesEnvelope = apiEnvelope(z.array(lineMessageSchema));
export const documentLinkEnvelope = apiEnvelope(documentLinkSchema);
export const documentLinksEnvelope = apiEnvelope(z.array(documentLinkSchema));

/* ---------------------------------------------------- keys to hand in chat orders with */

export const apiKeySchema = z.object({
  id: z.number(),
  name: z.string(),
  last_characters: z.string(),
  created_at: z.string(),
  created_by: z.string().nullish(),
  last_used_at: z.string().nullish(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;
export const apiKeysEnvelope = apiEnvelope(z.array(apiKeySchema));
/** The only answer that holds the key itself. */
export const newApiKeyEnvelope = apiEnvelope(apiKeySchema.extend({ key: z.string() }));
export const apiKeyInput = z.object({ name: z.string().trim().min(1).max(100) });
