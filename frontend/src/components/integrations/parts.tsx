"use client";

import { useI18n } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { isApiError } from "@/lib/api/errors";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

/** Pieces shared by the Integrations page (I0), the "email this document" dialog (I1) and LINE (I2). */

export type T = (key: MessageKey, vars?: MessageVars) => string;

export const STATUS_VIEW: Record<string, { tone: Tone; label: MessageKey }> = {
  PENDING: { tone: "info", label: "integrations.stPending" },
  SENDING: { tone: "info", label: "integrations.stSending" },
  SENT: { tone: "success", label: "integrations.stSent" },
  SIMULATED: { tone: "accent", label: "integrations.stSimulated" },
  DEAD: { tone: "danger", label: "integrations.stDead" },
  CANCELLED: { tone: "neutral", label: "integrations.stCancelled" },
};

export function MessageStatus({ status }: { status: string }) {
  const { t } = useI18n();
  const view = STATUS_VIEW[status];
  return <StatusBadge tone={view?.tone ?? "neutral"} label={view ? t(view.label) : status} />;
}

export interface FormError {
  message: string;
  requestId?: string;
}

/** Server messages from app/services/outbox_service.py that have a translation. */
const SERVER_MESSAGE: [RegExp, MessageKey][] = [
  [/^Webhook not found$/, "integrations.errNotFound"],
  [/^Message not found$/, "integrations.errMessageNotFound"],
  [/^Turn the webhook on before/, "integrations.errTurnOnFirst"],
  [/only a failed or cancelled one can be retried$/, "integrations.errNotRetryable"],
  // I1: email
  [/^Sending is turned off on this server/, "integrations.errSendingOff"],
  [/^Email is not set up on this server/, "integrations.errEmailNotSetUp"],
  [/only an issued one that is not voided can be emailed$/, "integrations.errNotSendable"],
  // I2: LINE
  [/^LINE is not set up on this server/, "integrations.errLineNotSetUp"],
  [/^PUBLIC_BASE_URL is not set/, "integrations.errLineNoPublicUrl"],
  [/^This customer has not linked LINE yet$/, "integrations.errLineNotLinked"],
  [/blocked or removed the shop's LINE account$/, "integrations.errLineBlocked"],
  [/only an issued one that is not voided can be sent$/, "integrations.errLineNotSendable"],
  [/^Only documents for customers can be sent through LINE$/, "integrations.errLineCustomersOnly"],
  [/^This order did not come from an account we can write to$/, "integrations.errLineNoAccount"],
  [/^This server is not set up to send to Messenger$/, "integrations.errMessengerNotSetUp"],
  [/^More than 24 hours have passed since the customer last wrote/, "sales.lineLate"],
  [/there is nothing to tell the customer yet$/, "integrations.errLineNothingYet"],
  [/^Someone has already handled this chat order$/, "chatOrders.errHandled"],
  [/^Link not found$/, "integrations.errLinkNotFound"],
  [/^Customer not found$/, "integrations.errCustomerNotFound"],
];

export function errorOf(t: T, error: unknown): FormError {
  if (!isApiError(error)) return { message: t("common.somethingWrong") };
  const known = SERVER_MESSAGE.find(([pattern]) => pattern.test(error.message));
  return {
    message: known ? t(known[1]) : error.userMessage || t("common.somethingWrong"),
    requestId: error.requestId,
  };
}

export function FormAlert({ error }: { error: FormError | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-subtle)] px-3 py-2 text-[12px] text-[var(--danger)]"
    >
      <span>{error.message}</span>
      {error.requestId ? (
        <span className="text-[11px] text-[var(--muted)]">
          {t("common.requestId")} <span className="mono select-all">{error.requestId}</span>
        </span>
      ) : null}
    </div>
  );
}

/** Which mode the server runs in, in words (the mode itself is a server setting). */
export function ModeNotice({ mode }: { mode: string | undefined }) {
  const { t } = useI18n();
  if (!mode) return null;
  const view =
    mode === "live"
      ? { tone: "success" as const, title: t("integrations.modeLiveTitle"), body: t("integrations.modeLiveBody") }
      : mode === "simulate"
        ? { tone: "warning" as const, title: t("integrations.modeSimulateTitle"), body: t("integrations.modeSimulateBody") }
        : { tone: "neutral" as const, title: t("integrations.modeOffTitle"), body: t("integrations.modeOffBody") };
  return (
    <div
      data-mode={mode}
      className={cn(
        "flex flex-col gap-1 rounded-[var(--r-md)] border px-4 py-3 text-[13px]",
        view.tone === "success" && "border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--success-subtle)]",
        view.tone === "warning" && "border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[var(--warning-subtle)]",
        view.tone === "neutral" && "border-[var(--border)] bg-[var(--surface-sunken)]",
      )}
    >
      <span className="font-semibold">{view.title}</span>
      <span className="text-[var(--muted)]">{view.body}</span>
    </div>
  );
}
