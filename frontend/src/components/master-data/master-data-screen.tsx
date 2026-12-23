"use client";

import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { PageHeader } from "@/components/ui/page-header";
import { SearchInput } from "@/components/ui/search-input";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { AddressFields } from "@/components/ui/address-fields";
import { useSession } from "@/components/session-provider";
import { useT } from "@/lib/i18n/client";
import { formMessageText, masterDataErrorText } from "@/lib/master-data-copy";
import { canShowAction } from "@/lib/auth/permissions";
import { isApiError } from "@/lib/api/errors";
import { useListParams } from "@/lib/list-params";
import { cn } from "@/lib/utils";
import { ADDRESS_PART_NAMES, addressFormKeys, type AddressPartsValue } from "@/lib/thai-address";
import { DeleteConfirmDialog } from "./delete-confirm";

/* ------------------------------------------------------------------ types === */

export interface MasterField {
  name: string;
  label: string;
  /**
   * "address" (UI pack 3b): `name` is the API text attribute ("address"); the
   * parts live in the form under "address_parts.line" etc. and the schema
   * folds them into `address_parts`.
   */
  kind?: "text" | "email" | "tel" | "textarea" | "address" | "choice" | "notice";
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  hint?: string;
  /** on-screen keyboard hint, e.g. "numeric" for a tax ID */
  inputMode?: "numeric" | "text";
  /** C1: kind "choice" only, one radio card per option */
  options?: { value: string; label: string; hint?: string }[];
  /** C1: show the field only when this returns true for the current form values */
  showWhen?: (values: Record<string, string>) => boolean;
}

interface UseListResult<Row> {
  data?: { items: Row[]; pagination: { page: number; page_size: number; total_items: number; total_pages: number } };
  isLoading: boolean;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

interface Mutation<TArgs> {
  mutateAsync: (args: TArgs) => Promise<unknown>;
  isPending: boolean;
}

export interface MasterDataConfig<Row, Input> {
  /** stable English id used in element ids, e.g. "category" */
  resource: string;
  /** singular noun in the current language, e.g. "category" */
  noun: string;
  /** plural noun in the current language, used inside sentences, e.g. "categories" */
  items: string;
  title: string;
  /** subtitle given the current total */
  subtitle: (total: number | undefined) => string;
  searchPlaceholder: string;
  sortFields: readonly string[];
  columns: Column<Row>[];
  card: (row: Row) => { title: React.ReactNode; meta: React.ReactNode; badge?: React.ReactNode };
  /** zod schema for the create/edit form; its parse output must be `Input` */
  schema: z.ZodTypeAny;
  fields: MasterField[];
  /** row → form default values */
  toForm: (row: Row) => Record<string, string>;
  emptyForm: Record<string, string>;
  rowId: (row: Row) => number;
  rowName: (row: Row) => string;
  /** copy explaining what a delete does / when it is blocked */
  deleteBody: (row: Row) => React.ReactNode;
  deleteConfirmLabel?: string;
  useList: (query: Record<string, string | number | undefined>) => UseListResult<Row>;
  useCreate: () => Mutation<Input>;
  useUpdate: () => Mutation<{ id: number; patch: Input }>;
  useDelete: () => Mutation<number>;
  /** Extra content shown below the fields when an existing row is edited (I2: the customer's LINE link). */
  editExtra?: (row: Row) => React.ReactNode;
}

/* ------------------------------------------------------------------- form === */

const inputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

function zodFieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    // Nested paths ("address_parts.postal_code") match the address inputs' form keys.
    const key = issue.path.map(String).join(".");
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

function MasterForm<Row, Input>({
  cfg,
  row,
  onClose,
  onSaved,
  onRequestDelete,
}: {
  cfg: MasterDataConfig<Row, Input>;
  row: Row | null;
  onClose: () => void;
  onSaved: (mode: "create" | "edit") => void;
  onRequestDelete?: (row: Row) => void;
}) {
  const t = useT();
  const mode: "create" | "edit" = row ? "edit" : "create";
  const create = cfg.useCreate();
  const update = cfg.useUpdate();
  const pending = create.isPending || update.isPending;

  const [values, setValues] = React.useState<Record<string, string>>(() => (row ? cfg.toForm(row) : cfg.emptyForm));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const set = (name: string, v: string) => {
    setValues((s) => ({ ...s, [name]: v }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = cfg.schema.safeParse(values);
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    const payload = parsed.data as Input;
    try {
      if (mode === "create") await create.mutateAsync(payload);
      else await update.mutateAsync({ id: cfg.rowId(row as Row), patch: payload });
      toast.success(t(mode === "create" ? "masterData.created" : "masterData.updated", { noun: cfg.noun }));
      onSaved(mode);
      onClose();
    } catch (error) {
      if (isApiError(error) && error.kind === "validation" && error.details.length) {
        const fieldErrs: Record<string, string> = {};
        for (const d of error.details) if (d.field) fieldErrs[d.field] = d.message;
        setErrors((prev) => ({ ...prev, ...fieldErrs }));
        if (!Object.keys(fieldErrs).length) {
          setFormError({ message: error.userMessage, requestId: error.requestId });
        }
        return;
      }
      if (isApiError(error)) {
        setFormError({
          message: masterDataErrorText(t, error.message, error.userMessage),
          requestId: error.requestId,
        });
        return;
      }
      setFormError({ message: t("common.somethingWrong") });
    }
  };

  return (
    // noValidate: our Zod messages are the source of truth, not the browser's
    // native email/required bubbles.
    <form onSubmit={submit} className="wc-form flex flex-col gap-4" noValidate>
      {cfg.fields.map((f) => {
        const id = `md-${cfg.resource}-${f.name}`;
        if (f.showWhen && !f.showWhen(values)) return null;
        if (f.kind === "notice") {
          return (
            <div
              key={f.name}
              id={id}
              className="flex gap-2 rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 text-[12px]"
            >
              <ShieldCheck aria-hidden className="mt-[1px] h-4 w-4 flex-none text-[var(--accent)]" />
              <span className="flex flex-col gap-[2px]">
                <span className="font-semibold">{f.label}</span>
                {f.hint ? <span className="text-[var(--muted)]">{f.hint}</span> : null}
              </span>
            </div>
          );
        }
        if (f.kind === "choice") {
          return (
            <fieldset key={f.name} className="flex flex-col gap-1">
              <legend className="mb-1 text-[12px] font-semibold text-[var(--muted)]">{f.label}</legend>
              <div className="grid gap-2 min-[480px]:grid-cols-2" role="radiogroup" aria-label={f.label}>
                {(f.options ?? []).map((o) => {
                  const checked = (values[f.name] ?? "") === o.value;
                  return (
                    <label
                      key={o.value}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-start gap-2 rounded-[var(--r-sm)] border px-3 py-2 text-[13px]",
                        checked
                          ? "border-[var(--accent)] bg-[var(--accent-subtle)]"
                          : "border-[var(--border-strong)] bg-[var(--surface)]",
                      )}
                    >
                      <input
                        type="radio"
                        name={id}
                        className="mt-[3px]"
                        value={o.value}
                        checked={checked}
                        onChange={() => set(f.name, o.value)}
                      />
                      <span className="flex flex-col leading-tight">
                        <span className="font-medium">{o.label}</span>
                        {o.hint ? <span className="text-[11.5px] text-[var(--muted)]">{o.hint}</span> : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        }
        if (f.kind === "address") {
          const keys = addressFormKeys(f.name);
          const parts = Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [n, values[keys[n]] ?? ""])) as AddressPartsValue;
          const partErrors = Object.fromEntries(
            ADDRESS_PART_NAMES.filter((n) => errors[keys[n]]).map((n) => [n, formMessageText(t, errors[keys[n]])]),
          );
          return (
            <AddressFields
              key={f.name}
              idPrefix={id}
              legend={f.label}
              hint={f.hint}
              value={parts}
              errors={partErrors}
              onChange={(next) => {
                for (const n of ADDRESS_PART_NAMES) if (next[n] !== parts[n]) set(keys[n], next[n]);
              }}
            />
          );
        }
        return (
          <label key={f.name} className="flex flex-col gap-1" htmlFor={id}>
            <span className="text-[12px] font-semibold text-[var(--muted)]">
              {f.label}
              {f.required ? <span className="text-[var(--danger)]"> *</span> : null}
            </span>
            {f.kind === "textarea" ? (
              <textarea
                id={id}
                className={`${inputCls} min-h-[76px] py-2`}
                placeholder={f.placeholder}
                autoComplete={f.autoComplete}
                value={values[f.name] ?? ""}
                onChange={(e) => set(f.name, e.currentTarget.value)}
              />
            ) : (
              <input
                id={id}
                type={f.kind === "email" ? "email" : f.kind === "tel" ? "tel" : "text"}
                className={inputCls}
                placeholder={f.placeholder}
                autoComplete={f.autoComplete}
                inputMode={f.inputMode}
                value={values[f.name] ?? ""}
                onChange={(e) => set(f.name, e.currentTarget.value)}
              />
            )}
            {f.hint && !errors[f.name] ? <span className="text-[11px] text-[var(--faint)]">{f.hint}</span> : null}
            {errors[f.name] ? (
              <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, errors[f.name])}</span>
            ) : null}
          </label>
        );
      })}

      {mode === "edit" && row && cfg.editExtra ? cfg.editExtra(row) : null}

      {formError ? (
        <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
          {formError.message}
          {formError.requestId ? (
            <span className="mt-1 block text-[11px] text-[var(--muted)]">
              {t("common.requestId")} <span className="mono select-all">{formError.requestId}</span>
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-4 pb-4 pt-3">
        {mode === "edit" && onRequestDelete && row ? (
          <Button variant="danger" className="mr-auto" onClick={() => onRequestDelete(row)}>
            {t("masterData.deleteResource", { noun: cfg.noun })}
          </Button>
        ) : null}
        <Button variant="ghost" onClick={onClose}>
          {t("masterData.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending
            ? t("masterData.saving")
            : mode === "create"
              ? t("masterData.createResource", { noun: cfg.noun })
              : t("masterData.saveChanges")}
        </Button>
      </div>
    </form>
  );
}

/* ----------------------------------------------------------------- screen === */

const MENU_ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

/**
 * UI pack 3 (canvas "Tables"): one quiet ⋯ menu per row instead of a red
 * delete icon on every row. Clicking the row still opens the edit form.
 */
function RowMenu({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  const t = useT();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("masterData.actionsFor", { name })}
          className="max-[1023.98px]:h-11 max-[1023.98px]:w-11"
          // the row opens the edit form on click; the menu is its own control
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Ellipsis aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="wc-menu z-[70] min-w-[180px] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
          onClick={(e) => e.stopPropagation()}
        >
          <DropdownMenu.Item className={MENU_ITEM} onSelect={onEdit}>
            <Pencil aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("masterData.edit")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={cn(MENU_ITEM, "text-[var(--danger)]")} onSelect={onDelete}>
            <Trash2 aria-hidden className="h-4 w-4 flex-none" />
            {t("masterData.delete")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MasterDataScreen<Row, Input>({ cfg }: { cfg: MasterDataConfig<Row, Input> }) {
  const t = useT();
  const { user } = useSession();
  const canWrite = canShowAction(user.role, "master:write");
  const { state, setSearch, setPage, cycleSort } = useListParams({ sortOrder: "asc" });

  const query = React.useMemo(
    () => ({
      page: state.page,
      page_size: state.pageSize,
      search: state.search || undefined,
      sort_by: state.sortBy || undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    }),
    [state.page, state.pageSize, state.search, state.sortBy, state.sortOrder],
  );

  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = cfg.useList(query);
  const del = cfg.useDelete();

  const [formOpen, setFormOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Row | null>(null);
  const [deleting, setDeleting] = React.useState<Row | null>(null);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (row: Row) => {
    setEditing(row);
    setFormOpen(true);
  };

  const columns: Column<Row>[] = [
    ...cfg.columns,
    ...(canWrite
      ? [
          {
            key: "_actions",
            header: "",
            align: "right" as const,
            cell: (row: Row) => (
              <RowMenu
                name={cfg.rowName(row)}
                onEdit={() => openEdit(row)}
                onDelete={() => setDeleting(row)}
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={cfg.title}
        subtitle={cfg.subtitle(data?.pagination.total_items)}
        actions={
          canWrite ? (
            <Button variant="primary" onClick={openCreate}>
              <Plus aria-hidden className="h-4 w-4" />
              {t("masterData.newResource", { noun: cfg.noun })}
            </Button>
          ) : null
        }
      />

      <SearchInput
        value={state.search}
        onCommit={setSearch}
        placeholder={cfg.searchPlaceholder}
        ariaLabel={t("masterData.searchAria", { items: cfg.items })}
        className="max-w-[320px]"
      />

      <DataTable<Row>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(r) => String(cfg.rowId(r))}
        onRowActivate={canWrite ? openEdit : undefined}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("masterData.empty", { items: cfg.items })}
        sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
        onSort={(field) => {
          if (!cfg.sortFields.includes(field)) return;
          cycleSort(field);
        }}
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
        renderCard={(row) => {
          const c = cfg.card(row);
          return {
            title: c.title,
            badge: c.badge,
            // The card is itself a <button> (row-activate) — never nest controls
            // here. Mobile: tap the card → edit drawer, which hosts Delete.
            meta: (
              <>
                {c.meta}
                {canWrite ? <span className="mt-1 w-full text-[11px] text-[var(--accent)]">{t("masterData.tapToEdit")}</span> : null}
              </>
            ),
          };
        }}
      />

      {canWrite ? (
        <Drawer open={formOpen} onOpenChange={setFormOpen}>
          <DrawerContent
            title={t(editing ? "masterData.editResource" : "masterData.newResource", { noun: cfg.noun })}
            size={cfg.fields.length <= 2 ? "small" : "half"}
          >
            {formOpen ? (
              <MasterForm
                cfg={cfg}
                row={editing}
                onClose={() => setFormOpen(false)}
                onSaved={() => void refetch()}
                onRequestDelete={(row) => {
                  setFormOpen(false);
                  setDeleting(row);
                }}
              />
            ) : null}
          </DrawerContent>
        </Drawer>
      ) : null}

      {canWrite && deleting ? (
        <DeleteConfirmDialog
          open={!!deleting}
          onOpenChange={(v) => !v && setDeleting(null)}
          title={t("masterData.deleteTitle", { name: cfg.rowName(deleting) })}
          body={cfg.deleteBody(deleting)}
          confirmLabel={cfg.deleteConfirmLabel ?? t("masterData.deleteResource", { noun: cfg.noun })}
          pending={del.isPending}
          onConfirm={async () => {
            await del.mutateAsync(cfg.rowId(deleting));
            toast.success(t("masterData.deleted", { name: cfg.rowName(deleting) }));
            setDeleting(null);
            void refetch();
          }}
        />
      ) : null}
    </div>
  );
}
