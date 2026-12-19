"use client";

import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Copy, Ellipsis, KeyRound, Pencil, Plus, Power, PowerOff, RotateCcw, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { Panel, PanelHead } from "@/components/ui/panel";
import { EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { passwordFieldClass } from "@/components/account/change-password-form";
import { isApiError } from "@/lib/api/errors";
import {
  webhookFormSchema,
  type OutboxMessage,
  type Webhook,
  type WebhookForm,
  type WebhookWithSecret,
} from "@/lib/api/schemas/integrations";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import {
  useCreateWebhook,
  useDeleteWebhook,
  useIntegrationStatus,
  useOutbox,
  useRetryOutboxMessage,
  useRotateWebhookSecret,
  useTestWebhook,
  useUpdateWebhook,
  useWebhooks,
} from "@/lib/query/integrations";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

/**
 * I0: the Admin's Integrations page. Webhooks receive signed business events
 * (an invoice issued, a payment received, an order shipped) for n8n, an
 * accounting connector or any other system. The server decides whether
 * anything is really sent (OUTBOUND_MODE: off / simulate on UAT / live); this
 * page shows which one is in force, every webhook, and the delivery log.
 */

type T = (key: MessageKey, vars?: MessageVars) => string;

const EVENT_LABEL: Record<string, MessageKey> = {
  "invoice.issued": "integrations.evInvoiceIssued",
  "invoice.voided": "integrations.evInvoiceVoided",
  "payment_receipt.issued": "integrations.evReceiptIssued",
  "payment_receipt.voided": "integrations.evReceiptVoided",
  "sales_order.confirmed": "integrations.evOrderConfirmed",
  "sales_order.shipped": "integrations.evOrderShipped",
  "webhook.test": "integrations.evTest",
};

function eventText(t: T, event: string): string {
  const key = EVENT_LABEL[event];
  return key ? t(key) : event;
}

const STATUS_VIEW: Record<string, { tone: Tone; label: MessageKey }> = {
  PENDING: { tone: "info", label: "integrations.stPending" },
  SENDING: { tone: "info", label: "integrations.stSending" },
  SENT: { tone: "success", label: "integrations.stSent" },
  SIMULATED: { tone: "accent", label: "integrations.stSimulated" },
  DEAD: { tone: "danger", label: "integrations.stDead" },
  CANCELLED: { tone: "neutral", label: "integrations.stCancelled" },
};

function MessageStatus({ status }: { status: string }) {
  const { t } = useI18n();
  const view = STATUS_VIEW[status];
  return <StatusBadge tone={view?.tone ?? "neutral"} label={view ? t(view.label) : status} />;
}

const MENU_ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

type Pending =
  | { kind: "create" }
  | { kind: "edit"; webhook: Webhook }
  | { kind: "rotate"; webhook: Webhook }
  | { kind: "delete"; webhook: Webhook }
  | { kind: "secret"; result: WebhookWithSecret; rotated: boolean }
  | null;

interface FormError {
  message: string;
  requestId?: string;
}

/** Server messages from app/services/outbox_service.py that have a translation. */
const SERVER_MESSAGE: [RegExp, MessageKey][] = [
  [/^Webhook not found$/, "integrations.errNotFound"],
  [/^Message not found$/, "integrations.errMessageNotFound"],
  [/^Turn the webhook on before/, "integrations.errTurnOnFirst"],
  [/only a failed or cancelled one can be retried$/, "integrations.errNotRetryable"],
];

function errorOf(t: T, error: unknown): FormError {
  if (!isApiError(error)) return { message: t("common.somethingWrong") };
  const known = SERVER_MESSAGE.find(([pattern]) => pattern.test(error.message));
  return {
    message: known ? t(known[1]) : error.userMessage || t("common.somethingWrong"),
    requestId: error.requestId,
  };
}

function FormAlert({ error }: { error: FormError | null }) {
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
function ModeNotice({ mode }: { mode: string | undefined }) {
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

function WebhookDialog({
  webhook,
  events,
  onClose,
  onCreated,
}: {
  webhook?: Webhook;
  events: string[];
  onClose: () => void;
  onCreated: (result: WebhookWithSecret) => void;
}) {
  const { t } = useI18n();
  const create = useCreateWebhook();
  const update = useUpdateWebhook();
  const [values, setValues] = React.useState<WebhookForm>(() => ({
    name: webhook?.name ?? "",
    url: webhook?.url ?? "",
    event_types: webhook?.event_types ?? [],
  }));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const busy = create.isPending || update.isPending;

  const set = <K extends keyof WebhookForm>(name: K, value: WebhookForm[K]) => {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };
  const toggleEvent = (event: string, on: boolean) =>
    set("event_types", on ? [...values.event_types, event] : values.event_types.filter((e) => e !== event));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = webhookFormSchema.safeParse(values);
    if (!parsed.success) {
      const out: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key && !out[key]) out[key] = t(issue.message as MessageKey);
      }
      setErrors(out);
      return;
    }
    try {
      if (webhook) {
        await update.mutateAsync({ id: webhook.id, changes: parsed.data });
        toast.success(t("integrations.saved", { name: parsed.data.name }));
        onClose();
      } else {
        onCreated(await create.mutateAsync(parsed.data));
      }
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  const field = passwordFieldClass;
  return (
    <DialogContent
      title={webhook ? t("integrations.editTitle", { name: webhook.name }) : t("integrations.add")}
      description={t("integrations.formLede")}
      className="w-[min(560px,94vw)]"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-[5px]">
          <label htmlFor="webhook-name" className="text-[12px] font-medium">
            {t("integrations.name")}
          </label>
          <input
            id="webhook-name"
            autoComplete="off"
            autoFocus
            aria-invalid={!!errors.name}
            aria-describedby="webhook-name-note"
            className={cn(field, errors.name && "border-[var(--danger)]")}
            value={values.name}
            onChange={(e) => set("name", e.currentTarget.value)}
          />
          <span id="webhook-name-note" className={cn("text-[11.5px]", errors.name ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
            {errors.name || t("integrations.nameHint")}
          </span>
        </div>
        <div className="flex flex-col gap-[5px]">
          <label htmlFor="webhook-url" className="text-[12px] font-medium">
            {t("integrations.url")}
          </label>
          <input
            id="webhook-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://"
            aria-invalid={!!errors.url}
            aria-describedby="webhook-url-note"
            className={cn(field, "mono", errors.url && "border-[var(--danger)]")}
            value={values.url}
            onChange={(e) => set("url", e.currentTarget.value)}
          />
          <span id="webhook-url-note" className={cn("text-[11.5px]", errors.url ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
            {errors.url || t("integrations.urlHint")}
          </span>
        </div>
        <fieldset className="flex flex-col gap-[6px]" aria-describedby="webhook-events-note">
          <legend className="mb-[5px] text-[12px] font-medium">{t("integrations.events")}</legend>
          <div className="grid gap-x-5 gap-y-1 sm:grid-cols-2">
            {events.map((event) => (
              <label key={event} className="flex min-h-9 items-center gap-2 text-[13px] max-[1023.98px]:min-h-11">
                <input
                  type="checkbox"
                  checked={values.event_types.includes(event)}
                  onChange={(e) => toggleEvent(event, e.currentTarget.checked)}
                />
                <span className="flex flex-col leading-tight">
                  <span>{eventText(t, event)}</span>
                  <span className="mono text-[11px] text-[var(--faint)]">{event}</span>
                </span>
              </label>
            ))}
          </div>
          {errors.event_types ? (
            <span id="webhook-events-note" className="text-[11.5px] text-[var(--danger)]">
              {errors.event_types}
            </span>
          ) : null}
        </fieldset>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("integrations.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("integrations.saving") : webhook ? t("integrations.save") : t("integrations.add")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

/** Shown once, right after a webhook is created or its secret replaced. */
function SecretDialog({ result, rotated, onClose }: { result: WebhookWithSecret; rotated: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.secret);
      toast.success(t("integrations.copied"));
    } catch {
      toast.error(t("integrations.copyFailed"));
    }
  };
  return (
    <DialogContent
      title={rotated ? t("integrations.secretNewTitle") : t("integrations.secretTitle", { name: result.endpoint.name })}
      description={t("integrations.secretLede")}
      className="w-[min(560px,94vw)]"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-[5px]">
          <label htmlFor="webhook-secret" className="text-[12px] font-medium">
            {t("integrations.secret")}
          </label>
          <div className="flex gap-2">
            <input
              id="webhook-secret"
              readOnly
              className={cn(passwordFieldClass, "mono select-all")}
              value={result.secret}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button type="button" className="h-[38px] flex-none max-[1023.98px]:h-11" onClick={() => void copy()}>
              <Copy aria-hidden className="h-4 w-4" />
              {t("integrations.copy")}
            </Button>
          </div>
        </div>
        <p className="text-[12.5px] text-[var(--muted)]">{t("integrations.verifyHint")}</p>
        <div className="flex justify-end">
          <Button type="button" variant="primary" onClick={onClose}>
            {t("integrations.secretDone")}
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

function ConfirmDialog({
  title,
  body,
  danger,
  busy,
  confirmLabel,
  onConfirm,
  onClose,
  error,
}: {
  title: string;
  body: string;
  danger?: boolean;
  busy: boolean;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  error: FormError | null;
}) {
  const { t } = useI18n();
  return (
    <DialogContent title={title} description={body}>
      <FormAlert error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("integrations.cancel")}
        </Button>
        <Button type="button" variant={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>
          {busy ? t("integrations.saving") : confirmLabel}
        </Button>
      </div>
    </DialogContent>
  );
}

function RotateDialog({ webhook, onClose, onRotated }: { webhook: Webhook; onClose: () => void; onRotated: (r: WebhookWithSecret) => void }) {
  const { t } = useI18n();
  const rotate = useRotateWebhookSecret();
  const [error, setError] = React.useState<FormError | null>(null);
  return (
    <ConfirmDialog
      title={t("integrations.rotateTitle", { name: webhook.name })}
      body={t("integrations.rotateBody")}
      busy={rotate.isPending}
      confirmLabel={t("integrations.rotate")}
      error={error}
      onClose={onClose}
      onConfirm={() => {
        setError(null);
        rotate.mutateAsync(webhook.id).then(onRotated, (e) => setError(errorOf(t, e)));
      }}
    />
  );
}

function DeleteDialog({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const { t } = useI18n();
  const remove = useDeleteWebhook();
  const [error, setError] = React.useState<FormError | null>(null);
  return (
    <ConfirmDialog
      title={t("integrations.deleteTitle", { name: webhook.name })}
      body={t("integrations.deleteBody")}
      danger
      busy={remove.isPending}
      confirmLabel={t("integrations.delete")}
      error={error}
      onClose={onClose}
      onConfirm={() => {
        setError(null);
        remove.mutateAsync(webhook.id).then(
          () => {
            toast.success(t("integrations.deleted", { name: webhook.name }));
            onClose();
          },
          (e) => setError(errorOf(t, e)),
        );
      }}
    />
  );
}

function RowActions({ webhook, onPick }: { webhook: Webhook; onPick: (p: Pending) => void }) {
  const { t } = useI18n();
  const update = useUpdateWebhook();
  const test = useTestWebhook();
  const toggle = () =>
    update.mutateAsync({ id: webhook.id, changes: { is_active: !webhook.is_active } }).then(
      () => toast.success(webhook.is_active ? t("integrations.turnedOff", { name: webhook.name }) : t("integrations.turnedOn", { name: webhook.name })),
      (e) => toast.error(errorOf(t, e).message),
    );
  const sendTest = () =>
    test.mutateAsync(webhook.id).then(
      () => toast.success(t("integrations.testQueued", { name: webhook.name })),
      (e) => toast.error(errorOf(t, e).message),
    );
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button size="icon" variant="ghost" aria-label={t("integrations.actionsFor", { name: webhook.name })} className="max-[1023.98px]:h-11 max-[1023.98px]:w-11">
          <Ellipsis aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-[70] min-w-[220px] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
        >
          <DropdownMenu.Item className={MENU_ITEM} disabled={!webhook.is_active} onSelect={() => void sendTest()}>
            <Send aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("integrations.sendTest")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "edit", webhook })}>
            <Pencil aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("integrations.edit")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void toggle()}>
            {webhook.is_active ? (
              <PowerOff aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            ) : (
              <Power aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            )}
            {webhook.is_active ? t("integrations.turnOff") : t("integrations.turnOn")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "rotate", webhook })}>
            <KeyRound aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("integrations.rotate")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "delete", webhook })}>
            <Trash2 aria-hidden className="h-4 w-4 flex-none text-[var(--danger)]" />
            {t("integrations.delete")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const LOG_FILTERS = ["all", "PENDING", "SENT", "SIMULATED", "DEAD", "CANCELLED"] as const;

function OutboxLog({ enabled }: { enabled: boolean }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = React.useState<(typeof LOG_FILTERS)[number]>("all");
  const [page, setPage] = React.useState(1);
  const { data, isLoading, isFetching, error, refetch } = useOutbox(
    { page, status: filter === "all" ? undefined : filter },
    { enabled },
  );
  const retry = useRetryOutboxMessage();

  const when = (m: OutboxMessage) => (m.created_at ? formatBusinessDateTime(m.created_at, locale) : "—");
  const result = (m: OutboxMessage) => {
    if (m.last_error) {
      return (
        <span className="text-[12px] text-[var(--danger)]">
          {m.last_error}
          {m.status === "PENDING" && m.next_attempt_at
            ? ` · ${t("integrations.nextTry", { time: formatBusinessDateTime(m.next_attempt_at, locale) })}`
            : ""}
        </span>
      );
    }
    if (m.sent_at) return <span className="tnum text-[12px] text-[var(--muted)]">{formatBusinessDateTime(m.sent_at, locale)}</span>;
    return <span className="text-[var(--faint)]">—</span>;
  };
  const retryCell = (m: OutboxMessage) =>
    m.status === "DEAD" || m.status === "CANCELLED" ? (
      <Button
        size="sm"
        variant="ghost"
        disabled={retry.isPending}
        onClick={() =>
          retry.mutateAsync(m.id).then(
            () => toast.success(t("integrations.retried")),
            (e) => toast.error(errorOf(t, e).message),
          )
        }
      >
        <RotateCcw aria-hidden className="h-4 w-4" />
        {t("integrations.retry")}
      </Button>
    ) : null;

  const columns: Column<OutboxMessage>[] = [
    { key: "time", header: t("integrations.colTime"), cell: (m) => <span className="tnum">{when(m)}</span> },
    {
      key: "event",
      header: t("integrations.colEvent"),
      cell: (m) => (
        <span className="flex flex-col leading-tight">
          <span>{eventText(t, m.event_type)}</span>
          <span className="mono text-[11px] text-[var(--faint)]">#{m.id}</span>
        </span>
      ),
    },
    { key: "to", header: t("integrations.colTo"), cell: (m) => m.webhook_name ?? "—", secondary: true },
    { key: "status", header: t("integrations.colStatus"), cell: (m) => <MessageStatus status={m.status} /> },
    { key: "attempts", header: t("integrations.colAttempts"), cell: (m) => <span className="tnum">{m.attempts}</span>, align: "right" },
    { key: "result", header: t("integrations.colResult"), cell: result, secondary: true },
    { key: "actions", header: t("integrations.colActions"), cell: retryCell, align: "right" },
  ];

  return (
    <Panel>
      <PanelHead title={t("integrations.logTitle")} aside={t("integrations.logAside")} />
      <div className="flex flex-col gap-3 p-[18px]">
        <FilterStrip
          ariaLabel={t("integrations.logFilter")}
          value={filter}
          onChange={(key) => {
            setFilter(key as (typeof LOG_FILTERS)[number]);
            setPage(1);
          }}
          options={LOG_FILTERS.map((key) => ({
            key,
            label: key === "all" ? t("integrations.fAll") : t(STATUS_VIEW[key].label),
          }))}
        />
        <DataTable
          columns={columns}
          rows={data?.items ?? []}
          getRowKey={(m) => String(m.id)}
          isLoading={isLoading}
          isFetching={isFetching}
          error={error}
          onRetry={() => void refetch()}
          emptyMessage={t("integrations.logEmpty")}
          tabletLayout="table"
          pagination={
            data
              ? {
                  page: data.pagination.page,
                  pageSize: data.pagination.page_size,
                  totalItems: data.pagination.total_items,
                  totalPages: data.pagination.total_pages,
                  onPageChange: setPage,
                }
              : undefined
          }
          renderCard={(m) => ({
            title: eventText(t, m.event_type),
            badge: <MessageStatus status={m.status} />,
            meta: (
              <>
                <span className="tnum">{when(m)}</span>
                <span>{m.webhook_name ?? "—"}</span>
                {result(m)}
                <span className="ml-auto">{retryCell(m)}</span>
              </>
            ),
          })}
        />
      </div>
    </Panel>
  );
}

export function IntegrationsView() {
  const { t } = useI18n();
  const { user: me } = useSession();
  const admin = isAdmin(me.role);
  const status = useIntegrationStatus({ enabled: admin });
  const { data, isLoading, error, refetch } = useWebhooks({ enabled: admin });
  const [pending, setPending] = React.useState<Pending>(null);
  const close = React.useCallback(() => setPending(null), []);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("integrations.title")} />
        <EmptyState title={t("integrations.adminsOnlyTitle")} message={t("integrations.adminsOnlyBody")} />
      </div>
    );
  }

  const events = status.data?.event_types ?? Object.keys(EVENT_LABEL).filter((e) => e !== "webhook.test");
  const nameCell = (w: Webhook) => (
    <span className="flex min-w-0 flex-col leading-tight">
      <span className="font-semibold">{w.name}</span>
      <span className="mono truncate text-[11.5px] text-[var(--muted)]" title={w.url}>
        {w.url}
      </span>
    </span>
  );
  const eventsCell = (w: Webhook) => (
    <span className="flex flex-wrap gap-1">
      {w.event_types.map((e) => (
        <span key={e} className="rounded-[6px] bg-[var(--surface-sunken)] px-[6px] py-[2px] text-[11.5px]">
          {eventText(t, e)}
        </span>
      ))}
    </span>
  );
  const stateCell = (w: Webhook) => (
    <StatusBadge tone={w.is_active ? "success" : "neutral"} label={w.is_active ? t("integrations.on") : t("integrations.off")} />
  );
  const queueCell = (w: Webhook) => (
    <span className="flex flex-col text-[12px] leading-tight">
      <span className="tnum">{t("integrations.waiting", { n: w.pending_count })}</span>
      {w.dead_count ? <span className="tnum text-[var(--danger)]">{t("integrations.failed", { n: w.dead_count })}</span> : null}
    </span>
  );
  const actionsCell = (w: Webhook) => <RowActions webhook={w} onPick={setPending} />;

  const columns: Column<Webhook>[] = [
    { key: "name", header: t("integrations.colWebhook"), cell: nameCell, sortVal: (w) => w.name.toLowerCase() },
    { key: "events", header: t("integrations.colEvents"), cell: eventsCell, secondary: true },
    { key: "state", header: t("integrations.colState"), cell: stateCell },
    { key: "queue", header: t("integrations.colQueue"), cell: queueCell },
    { key: "actions", header: t("integrations.colActions"), cell: actionsCell, align: "right" },
  ];

  const dialogOpen = pending !== null;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("integrations.title")}
        subtitle={t("integrations.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setPending({ kind: "create" })}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("integrations.add")}
          </Button>
        }
      />

      <ModeNotice mode={status.data?.outbound_mode} />

      <DataTable
        columns={columns}
        rows={data ?? []}
        getRowKey={(w) => String(w.id)}
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        emptyMessage={t("integrations.empty")}
        tabletLayout="table"
        renderCard={(w) => ({
          title: nameCell(w),
          badge: stateCell(w),
          meta: (
            <>
              {eventsCell(w)}
              {queueCell(w)}
              <span className="ml-auto">{actionsCell(w)}</span>
            </>
          ),
        })}
      />

      <OutboxLog enabled={admin} />

      <Dialog open={dialogOpen} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "create" ? (
          <WebhookDialog events={events} onClose={close} onCreated={(result) => setPending({ kind: "secret", result, rotated: false })} />
        ) : null}
        {pending?.kind === "edit" ? (
          <WebhookDialog webhook={pending.webhook} events={events} onClose={close} onCreated={() => close()} />
        ) : null}
        {pending?.kind === "rotate" ? (
          <RotateDialog webhook={pending.webhook} onClose={close} onRotated={(result) => setPending({ kind: "secret", result, rotated: true })} />
        ) : null}
        {pending?.kind === "delete" ? <DeleteDialog webhook={pending.webhook} onClose={close} /> : null}
        {pending?.kind === "secret" ? <SecretDialog result={pending.result} rotated={pending.rotated} onClose={close} /> : null}
      </Dialog>
    </div>
  );
}
