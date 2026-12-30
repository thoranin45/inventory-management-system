"use client";

import * as React from "react";
import { Copy, Link2, Link2Off, Send } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  MAX_LINE_NOTE,
  type DocumentLink,
  type LineDefaults,
  type LineKind,
  type LineMessage,
  type LineStatus,
  type MessengerStatus,
} from "@/lib/api/schemas/integrations";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useLinger } from "@/lib/hooks/use-linger";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import {
  useDocumentLinks,
  useLineDefaults,
  useLineMessages,
  useRevokeDocumentLink,
  useSendLineDocument,
} from "@/lib/query/integrations";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";
import { errorOf, FormAlert, MessageStatus, type FormError } from "./parts";

/**
 * I2: an issued customer document, through LINE. The server queues one message
 * (outbox); the dispatcher sends the details and a link to the PDF to the
 * customer's LINE chat (LINE cannot carry a PDF file), or only builds it on
 * UAT (OUTBOUND_MODE=simulate). Admins only, like every finance action.
 */
export function LineDocument({ kind, docId, open, onOpenChange }: { kind: LineKind; docId: number; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useSession();
  const shown = useLinger(open);
  if (!isAdmin(user.role)) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {shown ? <LineDocumentDialog key={shown} kind={kind} docId={docId} onClose={() => onOpenChange(false)} /> : null}
    </Dialog>
  );
}

/** Why sending is not possible right now, if it is not. */
function blockedBy(d: LineDefaults): MessageKey | null {
  if (!d.sendable) return "integrations.lineNotSendable";
  if (d.line.mode === "off") return "integrations.lineModeOff";
  if (d.line.mode === "live" && !d.line.configured) return "integrations.lineNotSetUp";
  if (!d.line.public_base_url) return "integrations.lineNoPublicUrl";
  if (d.customer_line_status === "NONE") return "integrations.lineNotLinked";
  if (d.customer_line_status === "BLOCKED") return "integrations.lineBlocked";
  return null;
}

function SendingNote({ defaults: d }: { defaults: LineDefaults }) {
  const { t } = useI18n();
  const blocked = blockedBy(d);
  const simulate = d.line.mode === "simulate";
  const name = d.customer_name ?? "";
  const text = blocked
    ? t(blocked, { name })
    : simulate
      ? t("integrations.lineModeSimulate")
      : t("integrations.lineModeLive", { oa: d.line.oa_basic_id ?? "LINE OA" });
  return (
    <p
      data-testid="line-note"
      className={cn(
        "rounded-[var(--r-sm)] border px-3 py-2 text-[12.5px]",
        blocked
          ? "border-[var(--border)] bg-[var(--surface-sunken)] text-[var(--muted)]"
          : simulate
            ? "border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[var(--warning-subtle)]"
            : "border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--success-subtle)]",
      )}
    >
      {text}
    </p>
  );
}

const LINK_STATE: Record<DocumentLink["state"], { tone: Tone; label: MessageKey }> = {
  ACTIVE: { tone: "success", label: "integrations.linkActive" },
  EXPIRED: { tone: "neutral", label: "integrations.linkExpired" },
  REVOKED: { tone: "neutral", label: "integrations.linkRevoked" },
};

function Links({ kind, docId }: { kind: LineKind; docId: number }) {
  const { t, locale } = useI18n();
  const links = useDocumentLinks(kind, docId);
  const revoke = useRevokeDocumentLink();
  const [error, setError] = React.useState<FormError | null>(null);
  const items = links.data ?? [];
  if (!items.length) return null;
  const cancel = async (id: number) => {
    setError(null);
    try {
      await revoke.mutateAsync(id);
      toast.success(t("integrations.linkRevokedToast"));
    } catch (err) {
      setError(errorOf(t, err));
    }
  };
  return (
    <section className="flex flex-col gap-2 border-t border-[var(--border)] pt-3" aria-label={t("integrations.lineLinks")}>
      <h3 className="text-[12px] font-semibold text-[var(--muted)]">{t("integrations.lineLinks")}</h3>
      <ul className="flex flex-col gap-2">
        {items.map((link) => {
          const view = LINK_STATE[link.state];
          return (
            <li key={link.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
              <StatusBadge tone={view.tone} label={t(view.label)} />
              <span className="tnum text-[var(--muted)]">
                {t("integrations.linkExpires", { date: formatBusinessDateTime(link.expires_at, locale) })}
              </span>
              <span className="tnum text-[var(--muted)]">{t("integrations.linkOpened", { n: link.open_count })}</span>
              {link.state === "ACTIVE" ? (
                <Button
                  variant="ghost"
                  className="ml-auto h-8 px-2 text-[12px]"
                  disabled={revoke.isPending}
                  onClick={() => void cancel(link.id)}
                >
                  <Link2Off aria-hidden className="h-4 w-4" />
                  {t("integrations.linkRevoke")}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <FormAlert error={error} />
    </section>
  );
}

function History({ items }: { items: LineMessage[] }) {
  const { t, locale } = useI18n();
  if (!items.length) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-[var(--border)] pt-3" aria-label={t("integrations.lineHistory")}>
      <h3 className="text-[12px] font-semibold text-[var(--muted)]">{t("integrations.lineHistory")}</h3>
      <ul className="flex flex-col gap-2">
        {items.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
            <MessageStatus status={m.status} />
            <span className="min-w-0">{m.customer_name ?? "—"}</span>
            <span className="tnum text-[var(--muted)]">
              {formatBusinessDateTime(m.sent_at ?? m.created_at ?? "", locale)}
            </span>
            {m.last_error ? <span className="w-full text-[12px] text-[var(--danger)]">{m.last_error}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function LineDocumentDialog({ kind, docId, onClose }: { kind: LineKind; docId: number; onClose: () => void }) {
  const { t } = useI18n();
  const defaults = useLineDefaults(kind, docId);
  const d = defaults.data;
  const title = d?.number ? t("integrations.lineTitle", { number: d.number }) : t("integrations.lineButton");
  return (
    <DialogContent title={title} description={t("integrations.lineLede")} className="w-[min(600px,94vw)]">
      {defaults.isError ? (
        <FormAlert error={errorOf(t, defaults.error)} />
      ) : !d ? (
        <p className="text-[13px] text-[var(--muted)]">{t("integrations.loading")}</p>
      ) : (
        <LineDocumentForm kind={kind} docId={docId} defaults={d} onClose={onClose} />
      )}
    </DialogContent>
  );
}

function LineDocumentForm({
  kind,
  docId,
  defaults: d,
  onClose,
}: {
  kind: LineKind;
  docId: number;
  defaults: LineDefaults;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const history = useLineMessages(kind, docId);
  const send = useSendLineDocument();
  const [note, setNote] = React.useState("");
  const [noteError, setNoteError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const blocked = blockedBy(d);
  const preview = note.trim() ? `${note.trim()}\n\n${d.preview}` : d.preview;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (note.length > MAX_LINE_NOTE) {
      setNoteError(t("integrations.errLineNoteLong"));
      return;
    }
    try {
      await send.mutateAsync({ kind, doc_id: docId, note: note.trim() || null });
      toast.success(t(d.line.mode === "simulate" ? "integrations.lineQueuedSimulate" : "integrations.lineQueued"));
      onClose();
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <SendingNote defaults={d} />
      <div className="flex flex-col gap-[5px] text-[13px]">
        <span className="text-[12px] font-medium">{t("integrations.lineTo")}</span>
        <span>{d.customer_name ?? "—"}</span>
      </div>
      <div className="flex flex-col gap-[5px]">
        <label htmlFor="line-note" className="text-[12px] font-medium">
          {t("integrations.lineNote")}
        </label>
        <textarea
          id="line-note"
          rows={3}
          aria-invalid={!!noteError}
          aria-describedby="line-note-hint"
          className={cn(
            passwordFieldClass,
            "h-auto min-h-[76px] py-2 leading-relaxed max-[1023.98px]:h-auto",
            noteError && "border-[var(--danger)]",
          )}
          value={note}
          onChange={(e) => {
            setNote(e.currentTarget.value);
            setNoteError("");
          }}
        />
        <span id="line-note-hint" className={cn("text-[11.5px]", noteError ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
          {noteError || t("integrations.lineNoteHint")}
        </span>
      </div>
      <div className="flex flex-col gap-[5px]">
        <span className="text-[12px] font-medium">{t("integrations.linePreview")}</span>
        <pre
          data-testid="line-preview"
          className="whitespace-pre-wrap break-words rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 font-[inherit] text-[12.5px] leading-relaxed"
        >
          {preview}
        </pre>
        <span className="text-[11.5px] text-[var(--faint)]">
          {t("integrations.lineLinkNote", { days: d.line.document_link_days })}
        </span>
      </div>
      <FormAlert error={formError} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("integrations.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={!!blocked || send.isPending}>
          <Send aria-hidden className="h-4 w-4" />
          {send.isPending ? t("integrations.lineSending") : t("integrations.lineSend")}
        </Button>
      </div>
      <History items={history.data ?? []} />
      <Links kind={kind} docId={docId} />
    </form>
  );
}

/** A value with a copy button (the webhook address to paste into LINE Developers). */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const { t } = useI18n();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("integrations.lineCopied"));
    } catch {
      toast.error(t("common.somethingWrong"));
    }
  };
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="mono min-w-0 break-all">{value}</span>
      <Button type="button" variant="ghost" className="h-8 shrink-0 px-2" aria-label={label} onClick={() => void copy()}>
        <Copy aria-hidden className="h-4 w-4" />
      </Button>
    </span>
  );
}

const row = (label: string, value: React.ReactNode) => (
  <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
    <span className="text-[var(--muted)]">{label}</span>
    <span className="min-w-0 break-all text-right">{value}</span>
  </div>
);

/** I2: the Integrations page's LINE card: the server's settings (never the secret or token). */
export function LineSettingsPanel({ line }: { line: LineStatus | undefined }) {
  const { t } = useI18n();
  if (!line) return null;
  return (
    <Panel>
      <PanelHead
        title={t("integrations.linePanelTitle")}
        aside={line.configured ? t("integrations.emailConfigured") : t("integrations.emailNotConfigured")}
      />
      <div className="grid gap-5 p-[18px] md:grid-cols-2">
        <div className="flex flex-col">
          {row(
            t("integrations.lineOa"),
            line.oa_basic_id ? (
              line.add_friend_url ? (
                <a className="mono inline-flex items-center gap-1 underline" href={line.add_friend_url} target="_blank" rel="noreferrer">
                  <Link2 aria-hidden className="h-4 w-4" />
                  {line.oa_basic_id}
                </a>
              ) : (
                <span className="mono">{line.oa_basic_id}</span>
              )
            ) : (
              "—"
            ),
          )}
          {row(
            t("integrations.lineWebhookUrl"),
            line.webhook_url ? <CopyValue value={line.webhook_url} label={t("integrations.lineCopyWebhook")} /> : "—",
          )}
          {row(t("integrations.linePublicUrl"), line.public_base_url ? <span className="mono">{line.public_base_url}</span> : "—")}
          {row(t("integrations.lineLinkDays"), t("integrations.lineDays", { n: line.document_link_days }))}
        </div>
        <div className="flex flex-col gap-2 text-[12.5px] text-[var(--muted)]">
          {!line.configured || !line.public_base_url ? <p>{t("integrations.lineSetupHint")}</p> : null}
          <p>{t("integrations.lineHowLink")}</p>
          <p>{t("integrations.lineCost")}</p>
        </div>
      </div>
    </Panel>
  );
}

/** The same of the shop's Facebook Page. */
export function MessengerSettingsPanel({ messenger }: { messenger: MessengerStatus | undefined }) {
  const { t } = useI18n();
  if (!messenger) return null;
  const { page_id: page, webhook_url: webhook, templates_approved: approved } = messenger;
  return (
    <Panel>
      <PanelHead title={t("integrations.messengerPanelTitle")} aside={messenger.configured ? t("integrations.emailConfigured") : t("integrations.emailNotConfigured")} />
      <div className="grid gap-5 p-[18px] md:grid-cols-2">
        <div className="flex flex-col">
          {row(
            t("integrations.messengerPage"),
            page ? (
              <a className="mono inline-flex items-center gap-1 underline" href={`https://www.facebook.com/${page}`} target="_blank" rel="noreferrer">
                <Link2 aria-hidden className="h-4 w-4" />
                {page}
              </a>
            ) : (
              "—"
            ),
          )}
          {row(t("integrations.messengerWebhookUrl"), webhook ? <CopyValue value={webhook} label={t("integrations.lineCopyWebhook")} /> : "—")}
          {row(t("integrations.messengerTemplates"), t(approved ? "integrations.messengerTemplatesOn" : "integrations.messengerTemplatesOff"))}
        </div>
        <div className="flex flex-col gap-2 text-[12.5px] text-[var(--muted)]">
          {messenger.configured ? null : <p>{t("integrations.messengerSetupHint")}</p>}
          <p>{t("integrations.messengerWindow")}</p>
        </div>
      </div>
    </Panel>
  );
}
