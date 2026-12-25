"use client";

import * as React from "react";
import { Mail, Paperclip, Send } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Panel, PanelHead } from "@/components/ui/panel";
import {
  documentEmailFormSchema,
  MAX_EMAIL_RECIPIENTS,
  testEmailFormSchema,
  type DocumentEmail,
  type DocumentEmailForm as DocumentEmailFormValues,
  type DocumentKind,
  type EmailDefaults,
  type EmailStatus,
} from "@/lib/api/schemas/integrations";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useLinger } from "@/lib/hooks/use-linger";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useDocumentEmails, useEmailDefaults, useSendDocumentEmail, useSendTestEmail } from "@/lib/query/integrations";
import { cn } from "@/lib/utils";
import { errorOf, FormAlert, MessageStatus, type FormError } from "./parts";

/**
 * I1: "Email" on an issued document. The server queues the email (outbox);
 * the dispatcher renders the PDF and sends it, or only builds it on UAT
 * (OUTBOUND_MODE=simulate). Admins only, like every finance action.
 */
export function EmailDocumentButton({ kind, docId }: { kind: DocumentKind; docId: number }) {
  const { t } = useI18n();
  const { user } = useSession();
  const [open, setOpen] = React.useState(false);
  if (!isAdmin(user.role)) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Mail aria-hidden className="h-4 w-4" />
        {t("integrations.emailButton")}
      </Button>
      <EmailDocument kind={kind} docId={docId} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The dialog alone, where something else opens it. */
export function EmailDocument({ kind, docId, open, onOpenChange }: { kind: DocumentKind; docId: number; open: boolean; onOpenChange: (open: boolean) => void }) {
  const shown = useLinger(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {shown ? <DocumentEmailDialog key={shown} kind={kind} docId={docId} onClose={() => onOpenChange(false)} /> : null}
    </Dialog>
  );
}

/** Why sending is not possible right now, if it is not. */
function blockedBy(d: EmailDefaults): MessageKey | null {
  if (!d.sendable) return "integrations.emailNotSendable";
  if (d.email.mode === "off") return "integrations.emailModeOff";
  if (d.email.mode === "live" && !d.email.configured) return "integrations.emailNotSetUp";
  return null;
}

function SendingNote({ defaults }: { defaults: EmailDefaults }) {
  const { t } = useI18n();
  const blocked = blockedBy(defaults);
  const simulate = defaults.email.mode === "simulate";
  const text = blocked
    ? t(blocked)
    : simulate
      ? t("integrations.emailModeSimulate")
      : t("integrations.emailModeLive", { from: defaults.email.from_address ?? "" });
  return (
    <p
      data-testid="email-note"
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

function History({ items }: { items: DocumentEmail[] }) {
  const { t, locale } = useI18n();
  if (!items.length) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-[var(--border)] pt-3" aria-label={t("integrations.emailHistory")}>
      <h3 className="text-[12px] font-semibold text-[var(--muted)]">{t("integrations.emailHistory")}</h3>
      <ul className="flex flex-col gap-2">
        {items.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
            <MessageStatus status={m.status} />
            <span className="min-w-0 break-all">{[...m.to, ...m.cc].join(", ")}</span>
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

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-[5px]">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      {children}
      {error || hint ? (
        <span id={`${id}-note`} className={cn("text-[11.5px]", error ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
          {error || hint}
        </span>
      ) : null}
    </div>
  );
}

function DocumentEmailDialog({ kind, docId, onClose }: { kind: DocumentKind; docId: number; onClose: () => void }) {
  const { t } = useI18n();
  const defaults = useEmailDefaults(kind, docId);
  const d = defaults.data;
  const title = d?.number ? t("integrations.emailTitle", { number: d.number }) : t("integrations.emailButton");
  return (
    <DialogContent title={title} description={t("integrations.emailLede")} className="w-[min(600px,94vw)]">
      {defaults.isError ? (
        <FormAlert error={errorOf(t, defaults.error)} />
      ) : !d ? (
        <p className="text-[13px] text-[var(--muted)]">{t("integrations.loading")}</p>
      ) : (
        <DocumentEmailForm kind={kind} docId={docId} defaults={d} onClose={onClose} />
      )}
    </DialogContent>
  );
}

function DocumentEmailForm({
  kind,
  docId,
  defaults: d,
  onClose,
}: {
  kind: DocumentKind;
  docId: number;
  defaults: EmailDefaults;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const history = useDocumentEmails(kind, docId);
  const send = useSendDocumentEmail();
  const [form, setForm] = React.useState<DocumentEmailFormValues>(() => ({
    to: d.to.join(", "),
    cc: "",
    subject: d.subject,
    message: d.message,
  }));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const set = (name: keyof DocumentEmailFormValues, value: string) => {
    setForm((f) => ({ ...f, [name]: value }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = documentEmailFormSchema.safeParse(form);
    if (!parsed.success) {
      const out: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key && !out[key]) out[key] = t(issue.message as MessageKey, { n: MAX_EMAIL_RECIPIENTS });
      }
      setErrors(out);
      return;
    }
    try {
      await send.mutateAsync({ ...parsed.data, kind, doc_id: docId });
      toast.success(t(d.email.mode === "simulate" ? "integrations.emailQueuedSimulate" : "integrations.emailQueued"));
      onClose();
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  const field = passwordFieldClass;
  const blocked = blockedBy(d);
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <SendingNote defaults={d} />
      <Field id="email-to" label={t("integrations.emailTo")} hint={t("integrations.emailToHint")} error={errors.to}>
        <input
          id="email-to"
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!errors.to}
          aria-describedby="email-to-note"
          className={cn(field, errors.to && "border-[var(--danger)]")}
          value={form.to}
          onChange={(e) => set("to", e.currentTarget.value)}
        />
      </Field>
      <Field id="email-cc" label={t("integrations.emailCc")} error={errors.cc}>
        <input
          id="email-cc"
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!errors.cc}
          className={cn(field, errors.cc && "border-[var(--danger)]")}
          value={form.cc}
          onChange={(e) => set("cc", e.currentTarget.value)}
        />
      </Field>
      <Field id="email-subject" label={t("integrations.emailSubject")} error={errors.subject}>
        <input
          id="email-subject"
          autoComplete="off"
          aria-invalid={!!errors.subject}
          className={cn(field, errors.subject && "border-[var(--danger)]")}
          value={form.subject}
          onChange={(e) => set("subject", e.currentTarget.value)}
        />
      </Field>
      <Field id="email-message" label={t("integrations.emailMessage")} error={errors.message}>
        <textarea
          id="email-message"
          rows={6}
          aria-invalid={!!errors.message}
          className={cn(
            field,
            "h-auto min-h-[132px] py-2 leading-relaxed max-[1023.98px]:h-auto",
            errors.message && "border-[var(--danger)]",
          )}
          value={form.message}
          onChange={(e) => set("message", e.currentTarget.value)}
        />
      </Field>
      <p className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
        <Paperclip aria-hidden className="h-4 w-4" />
        {t("integrations.emailAttachment", { file: `${d.number ?? kind}.pdf` })}
      </p>
      <FormAlert error={formError} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("integrations.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={!!blocked || send.isPending}>
          <Mail aria-hidden className="h-4 w-4" />
          {send.isPending ? t("integrations.emailSending") : t("integrations.emailSend")}
        </Button>
      </div>
      <History items={history.data ?? []} />
    </form>
  );
}

/** I1: the Integrations page's email card: the server's settings and a test email. */
export function EmailSettingsPanel({ email }: { email: EmailStatus | undefined }) {
  const { t } = useI18n();
  const sendTest = useSendTestEmail();
  const [to, setTo] = React.useState("");
  const [error, setError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  if (!email) return null;
  const blocked = email.mode === "off" || (email.mode === "live" && !email.configured);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = testEmailFormSchema.safeParse({ to });
    if (!parsed.success) {
      setError(t(parsed.error.issues[0].message as MessageKey, { n: MAX_EMAIL_RECIPIENTS }));
      return;
    }
    try {
      await sendTest.mutateAsync(parsed.data.to[0]);
      toast.success(t(email.mode === "simulate" ? "integrations.emailQueuedSimulate" : "integrations.emailQueued"));
      setTo("");
    } catch (err) {
      setFormError(errorOf(t, err));
    }
  };

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
      <span className="text-[var(--muted)]">{label}</span>
      <span className="min-w-0 break-all text-right">{value}</span>
    </div>
  );
  return (
    <Panel>
      <PanelHead
        title={t("integrations.emailPanelTitle")}
        aside={email.configured ? t("integrations.emailConfigured") : t("integrations.emailNotConfigured")}
      />
      <div className="grid gap-5 p-[18px] md:grid-cols-2">
        <div className="flex flex-col">
          {row(t("integrations.emailFrom"), email.from_address ? (
            <span className="mono">{email.from_name ? `${email.from_name} <${email.from_address}>` : email.from_address}</span>
          ) : "—")}
          {row(t("integrations.emailServer"), email.host ? <span className="mono">{`${email.host}:${email.port ?? ""} · ${email.security ?? ""}`}</span> : "—")}
          {row(t("integrations.emailReplyTo"), email.reply_to ? <span className="mono">{email.reply_to}</span> : "—")}
          {!email.configured ? (
            <p className="mt-2 text-[12px] text-[var(--muted)]">{t("integrations.emailSetupHint")}</p>
          ) : null}
        </div>
        <form onSubmit={submit} className="flex flex-col gap-2" noValidate>
          <label htmlFor="email-test-to" className="text-[12px] font-medium">
            {t("integrations.emailTestTo")}
          </label>
          <div className="flex gap-2">
            <input
              id="email-test-to"
              type="text"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!error}
              className={cn(passwordFieldClass, error && "border-[var(--danger)]")}
              value={to}
              onChange={(e) => {
                setTo(e.currentTarget.value);
                setError("");
              }}
            />
            <Button type="submit" variant="secondary" disabled={blocked || sendTest.isPending}>
              <Send aria-hidden className="h-4 w-4" />
              {t("integrations.emailTestSend")}
            </Button>
          </div>
          <span className={cn("text-[11.5px]", error ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
            {error || (blocked ? t(email.mode === "off" ? "integrations.emailModeOff" : "integrations.emailNotSetUp") : t("integrations.emailTestHint"))}
          </span>
          <FormAlert error={formError} />
        </form>
      </div>
    </Panel>
  );
}
