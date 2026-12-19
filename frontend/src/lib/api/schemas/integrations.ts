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

export const integrationStatusSchema = z.object({
  outbound_mode: z.string(),
  event_types: z.array(z.string()),
  max_attempts: z.number(),
  signature_header: z.string(),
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
