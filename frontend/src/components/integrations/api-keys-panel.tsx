"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { detailInputCls, Labelled } from "@/components/sales/order-details";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Panel, PanelHead } from "@/components/ui/panel";
import { apiKeyInput, type ApiKey } from "@/lib/api/schemas/integrations";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useApiKeys, useCreateApiKey, useDeleteApiKey } from "@/lib/query/integrations";
import { ConfirmDialog, CopyField, SecretDialog } from "./dialogs";
import { errorOf, FormAlert, type FormError } from "./parts";

/** Where a program hands in chat orders (app/api/public/chat-orders). */
const HAND_IN_PATH = "/api/public/chat-orders";

type Pending = { kind: "create" } | { kind: "made"; name: string; key: string } | { kind: "delete"; row: ApiKey };

function CreateDialog({ onClose, onMade }: { onClose: () => void; onMade: (name: string, key: string) => void }) {
  const { t } = useI18n();
  const create = useCreateApiKey();
  const [name, setName] = React.useState("n8n");
  const [error, setError] = React.useState<FormError | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = apiKeyInput.safeParse({ name });
    if (!parsed.success) return setError({ message: t("integrations.keyNameNeeded") });
    try {
      onMade(parsed.data.name, (await create.mutateAsync(parsed.data)).key);
    } catch (failure) {
      setError(errorOf(t, failure));
    }
  };
  return (
    <DialogContent title={t("integrations.keyAdd")} description={t("integrations.keyLede")} className="w-[min(560px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Labelled id="api-key-name" label={t("integrations.keyName")} hint={t("integrations.keyNameHint")}>
          <input id="api-key-name" className={detailInputCls} autoComplete="off" autoFocus maxLength={100} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        </Labelled>
        <FormAlert error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("integrations.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {create.isPending ? t("integrations.saving") : t("integrations.keyAdd")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function DeleteDialog({ row, onClose }: { row: ApiKey; onClose: () => void }) {
  const { t } = useI18n();
  const remove = useDeleteApiKey();
  const [error, setError] = React.useState<FormError | null>(null);
  const confirm = async () => {
    try {
      await remove.mutateAsync(row.id);
      toast.success(t("integrations.deleted", { name: row.name }));
      onClose();
    } catch (failure) {
      setError(errorOf(t, failure));
    }
  };
  return (
    <ConfirmDialog
      title={t("integrations.deleteTitle", { name: row.name })}
      body={t("integrations.keyDeleteBody")}
      danger
      busy={remove.isPending}
      confirmLabel={t("integrations.delete")}
      error={error}
      onClose={onClose}
      onConfirm={() => void confirm()}
    />
  );
}

const neverChanges = () => () => {};

/** Keys a program such as n8n hands in chat orders with. A key can do that and nothing else. */
export function ApiKeysPanel() {
  const { t, locale } = useI18n();
  const { data, isLoading, error, refetch } = useApiKeys();
  const [pending, setPending] = React.useState<Pending | null>(null);
  // The server that draws the page first does not know which address the browser used.
  const origin = React.useSyncExternalStore(neverChanges, () => window.location.origin, () => "");
  const close = () => setPending(null);

  const when = (iso: string | null | undefined, never: string) => <span className="tnum">{iso ? formatBusinessDateTime(iso, locale) : never}</span>;
  const remove = (row: ApiKey) => (
    <Button size="icon" variant="ghost" aria-label={t("integrations.keyDeleteLabel", { name: row.name })} onClick={() => setPending({ kind: "delete", row })}>
      <Trash2 aria-hidden className="h-4 w-4 text-[var(--danger)]" />
    </Button>
  );
  const nameCell = (row: ApiKey) => (
    <span className="flex flex-col leading-tight">
      <span className="font-semibold">{row.name}</span>
      <span className="mono text-[11.5px] text-[var(--muted)]">ims_…{row.last_characters}</span>
    </span>
  );
  const columns: Column<ApiKey>[] = [
    { key: "name", header: t("integrations.keyColumn"), cell: nameCell },
    { key: "made", header: t("integrations.keyMade"), cell: (row) => when(row.created_at, "—"), secondary: true },
    { key: "by", header: t("integrations.keyBy"), cell: (row) => row.created_by ?? "—", secondary: true },
    { key: "used", header: t("integrations.keyUsed"), cell: (row) => when(row.last_used_at, t("integrations.keyNeverUsed")) },
    { key: "actions", header: t("integrations.colActions"), cell: remove, align: "right" },
  ];

  return (
    <Panel>
      <PanelHead
        title={t("integrations.keysTitle")}
        aside={
          <Button size="sm" onClick={() => setPending({ kind: "create" })}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("integrations.keyAdd")}
          </Button>
        }
      />
      <div className="flex flex-col gap-4 p-[18px]">
        <p className="text-[13px] text-[var(--muted)]">{t("integrations.keysBody")}</p>
        <CopyField id="chat-order-address" label={t("integrations.keyAddress")} value={origin + HAND_IN_PATH} />
        <DataTable
          columns={columns}
          rows={data ?? []}
          getRowKey={(row) => String(row.id)}
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          emptyMessage={t("integrations.keysEmpty")}
          tabletLayout="table"
          renderCard={(row) => ({ title: nameCell(row), badge: remove(row), meta: when(row.last_used_at, t("integrations.keyNeverUsed")) })}
        />
      </div>
      <Dialog open={pending !== null} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "create" ? <CreateDialog onClose={close} onMade={(name, key) => setPending({ kind: "made", name, key })} /> : null}
        {pending?.kind === "made" ? (
          <SecretDialog
            title={t("integrations.keyMadeTitle", { name: pending.name })}
            lede={t("integrations.keyMadeLede")}
            label={t("integrations.keyHeader")}
            value={`Bearer ${pending.key}`}
            hint={t("integrations.keyUseHint")}
            onClose={close}
          />
        ) : null}
        {pending?.kind === "delete" ? <DeleteDialog row={pending.row} onClose={close} /> : null}
      </Dialog>
    </Panel>
  );
}
