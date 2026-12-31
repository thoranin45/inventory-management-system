"use client";

import * as React from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/api/errors";
import { locationInput, warehouseInput, type Warehouse, type WarehouseLocation } from "@/lib/api/schemas/warehouses";
import { canShowAction } from "@/lib/auth/permissions";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { formMessageText, masterDataErrorText } from "@/lib/master-data-copy";
import { useSaveLocation, useSaveWarehouse, useWarehouses } from "@/lib/query/warehouses";

const inputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] disabled:bg-[var(--surface-sunken)] disabled:text-[var(--muted)]";

type T = ReturnType<typeof useT>;

/** What went wrong with a save, in the user's language. */
function saveErrorText(t: T, error: unknown): string {
  if (!isApiError(error)) return t("common.somethingWrong");
  const detail = error.kind === "validation" ? error.details[0]?.message : undefined;
  return detail ? (formMessageText(t, detail) ?? detail) : masterDataErrorText(t, error.message, error.userMessage);
}

interface PlaceField {
  name: string;
  label: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}

interface PlaceValues {
  text: Record<string, string>;
  is_active: boolean;
}

/** The form of a warehouse and of a location: a code, a name and a switch. */
function PlaceForm<Input>({
  idPrefix,
  fields,
  initial,
  schema,
  activeHint,
  fixed,
  note,
  submitLabel,
  onSave,
  onCancel,
}: {
  idPrefix: string;
  fields: PlaceField[];
  initial: PlaceValues;
  schema: { safeParse: (value: unknown) => { success: true; data: Input } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } };
  activeHint: string;
  /** MAIN / DEFAULT: always on; also hides the switch when something new is added */
  fixed: boolean;
  note?: string;
  submitLabel: string;
  onSave: (input: Input) => Promise<void>;
  onCancel?: () => void;
}) {
  const t = useT();
  const [values, setValues] = React.useState(initial);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [failure, setFailure] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFailure(null);
    const parsed = schema.safeParse({ ...values.text, is_active: values.is_active });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]).reverse()));
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await onSave(parsed.data);
    } catch (error) {
      setFailure(saveErrorText(t, error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 min-[768px]:grid-cols-2">
        {fields.map((f) => {
          const id = `${idPrefix}-${f.name}`;
          const help = errors[f.name] || f.hint;
          return (
            <label key={f.name} htmlFor={id} className="flex min-w-0 flex-col gap-1">
              <span className="text-[12px] font-semibold text-[var(--muted)]">
                {f.label}
                {f.required ? <span className="text-[var(--danger)]"> *</span> : null}
              </span>
              <input
                id={id}
                className={inputCls}
                autoComplete="off"
                placeholder={f.placeholder}
                disabled={f.disabled}
                aria-invalid={errors[f.name] ? true : undefined}
                aria-describedby={help ? `${id}-help` : undefined}
                value={values.text[f.name]}
                onChange={(e) => {
                  const value = e.currentTarget.value;
                  setValues((v) => ({ ...v, text: { ...v.text, [f.name]: value } }));
                  setErrors((e) => (e[f.name] ? { ...e, [f.name]: "" } : e));
                }}
              />
              {help ? (
                <span id={`${id}-help`} className={`text-[11px] ${errors[f.name] ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}>
                  {errors[f.name] ? formMessageText(t, errors[f.name]) : help}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
      {fixed ? null : (
        <Switch
          checked={values.is_active}
          onCheckedChange={(is_active) => setValues((v) => ({ ...v, is_active }))}
          label={t("warehouses.active")}
          description={activeHint}
        />
      )}
      {note ? <p className="text-[12px] text-[var(--muted)]">{note}</p> : null}
      {failure ? (
        <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel}>
            {t("masterData.cancel")}
          </Button>
        ) : null}
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? t("masterData.saving") : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Add a warehouse (`warehouse` null) or change one. */
function WarehouseForm({ warehouse, onSaved }: { warehouse: Warehouse | null; onSaved: (saved: Warehouse) => void }) {
  const t = useT();
  const save = useSaveWarehouse();
  const main = !!warehouse?.is_default;
  return (
    <PlaceForm
      idPrefix="warehouse"
      schema={warehouseInput}
      fields={[
        {
          name: "warehouse_code",
          label: t("warehouses.code"),
          hint: t(main ? "warehouses.mainHint" : "warehouses.codeHint"),
          required: true,
          disabled: main,
        },
        { name: "warehouse_name", label: t("warehouses.name"), placeholder: t("warehouses.namePlaceholder"), required: true },
        { name: "address", label: t("masterData.address"), hint: t("warehouses.addressHint") },
      ]}
      initial={{
        text: {
          warehouse_code: warehouse?.warehouse_code ?? "",
          warehouse_name: warehouse?.warehouse_name ?? "",
          address: warehouse?.address ?? "",
        },
        is_active: warehouse?.is_active ?? true,
      }}
      activeHint={t("warehouses.activeHint")}
      fixed={main || !warehouse}
      note={warehouse ? undefined : t("warehouses.newHint")}
      submitLabel={t(warehouse ? "masterData.saveChanges" : "warehouses.add")}
      onSave={async (input) => {
        const saved = await save.mutateAsync({ id: warehouse?.id, input });
        toast.success(t("warehouses.saved", { name: saved.warehouse_name }));
        onSaved(saved);
      }}
    />
  );
}

function LocationForm({
  warehouseId,
  location,
  onSaved,
  onCancel,
}: {
  warehouseId: number;
  location: WarehouseLocation | null;
  onSaved: (saved: Warehouse) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const save = useSaveLocation(warehouseId);
  const main = !!location?.is_default;
  return (
    <PlaceForm
      idPrefix="location"
      schema={locationInput}
      fields={[
        {
          name: "location_code",
          label: t("warehouses.locationCode"),
          hint: t(main ? "warehouses.mainHint" : "warehouses.locationCodeHint"),
          required: true,
          disabled: main,
        },
        { name: "location_name", label: t("warehouses.locationName"), hint: t("warehouses.locationNameHint") },
      ]}
      initial={{
        text: { location_code: location?.location_code ?? "", location_name: location?.location_name ?? "" },
        is_active: location?.is_active ?? true,
      }}
      activeHint={t("warehouses.locationActiveHint")}
      fixed={main || !location}
      submitLabel={t(location ? "masterData.saveChanges" : "warehouses.addLocation")}
      onCancel={onCancel}
      onSave={async (input) => {
        const saved = await save.mutateAsync({ id: location?.id, input });
        toast.success(t("warehouses.saved", { name: input.location_code }));
        onSaved(saved);
      }}
    />
  );
}

function Locations({ warehouse, canWrite, onSaved }: { warehouse: Warehouse; canWrite: boolean; onSaved: (saved: Warehouse) => void }) {
  const t = useT();
  /** the location whose form is open; "new" for the one being added */
  const [open, setOpen] = React.useState<number | "new" | null>(null);
  const done = (saved: Warehouse) => {
    setOpen(null);
    onSaved(saved);
  };
  const form = (location: WarehouseLocation | null) => (
    <LocationForm warehouseId={warehouse.id} location={location} onSaved={done} onCancel={() => setOpen(null)} />
  );
  return (
    <section aria-labelledby="warehouse-locations" className="flex flex-col gap-2">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <h3 id="warehouse-locations" className="text-[13px] font-semibold">
          {t("warehouses.locations")}
        </h3>
        {canWrite && open !== "new" ? (
          <Button onClick={() => setOpen("new")}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("warehouses.addLocation")}
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col divide-y divide-[var(--border)] rounded-[var(--r-md)] border border-[var(--border)]">
        {open === "new" ? <li className="p-3">{form(null)}</li> : null}
        {warehouse.locations.map((l) => (
          <li key={l.id} className="p-3">
            {open === l.id ? (
              form(l)
            ) : (
              <div className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="mono truncate text-[13px] font-semibold">{l.location_code}</span>
                  <span className="truncate text-[12px] text-[var(--muted)]">
                    {[
                      l.location_name ?? (l.is_default ? t("warehouses.defaultLocation") : null),
                      l.product_count ? t("warehouses.products", { n: formatCount(l.product_count) }) : t("warehouses.noStock"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {l.is_active ? null : <StatusBadge status="inactive" />}
                {canWrite ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="max-[1023.98px]:h-11 max-[1023.98px]:w-11"
                    aria-label={t("warehouses.editLocation", { name: l.location_code })}
                    onClick={() => setOpen(l.id)}
                  >
                    <Pencil aria-hidden className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every warehouse with its locations. An admin adds and changes them; nothing is deleted. */
export function WarehousesView() {
  const t = useT();
  const { user } = useSession();
  const canWrite = canShowAction(user.role, "master:write");
  const { data, isLoading, isFetching, isError, error, refetch } = useWarehouses(false);
  const [open, setOpen] = React.useState(false);
  const [selected, setSelected] = React.useState<Warehouse | null>(null);
  // the list is fetched again after a save; until then the saved answer is shown
  const shown = selected ? (data?.find((w) => w.id === selected.id) ?? selected) : null;

  const show = (warehouse: Warehouse | null) => {
    setSelected(warehouse);
    setOpen(true);
  };

  const columns: Column<Warehouse>[] = [
    { key: "name", header: t("warehouses.name"), cell: (w) => <span className="font-medium">{w.warehouse_name}</span>, sortVal: (w) => w.warehouse_name },
    { key: "code", header: t("warehouses.code"), cell: (w) => <span className="mono">{w.warehouse_code}</span>, sortVal: (w) => w.warehouse_code },
    { key: "locations", header: t("warehouses.locations"), align: "right", cell: (w) => <span className="tabular-nums">{formatCount(w.locations.length)}</span> },
    {
      key: "status",
      header: t("warehouses.colStatus"),
      cell: (w) => (w.is_default ? <StatusBadge tone="accent" label={t("warehouses.main")} /> : <StatusBadge status={w.is_active ? "active" : "inactive"} />),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("warehouses.title")}
        subtitle={data?.length ? t("warehouses.count", { n: formatCount(data.length) }) : t("warehouses.subtitle")}
        actions={
          canWrite ? (
            <Button variant="primary" onClick={() => show(null)}>
              <Plus aria-hidden className="h-4 w-4" />
              {t("warehouses.add")}
            </Button>
          ) : null
        }
      />
      <DataTable<Warehouse>
        columns={columns}
        rows={data ?? []}
        getRowKey={(w) => String(w.id)}
        onRowActivate={show}
        isLoading={isLoading}
        isFetching={isFetching}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("warehouses.empty")}
        renderCard={(w) => ({
          title: w.warehouse_name,
          badge: w.is_active ? undefined : <StatusBadge status="inactive" />,
          meta: (
            <>
              <span className="mono">{w.warehouse_code}</span>
              <span>{t("warehouses.locationCount", { n: formatCount(w.locations.length) })}</span>
            </>
          ),
        })}
      />
      <p className="text-[12px] text-[var(--muted)]">{t("warehouses.scope")}</p>

      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent size="medium" title={shown ? t("warehouses.edit", { name: shown.warehouse_name }) : t("warehouses.add")}>
          {open ? (
            <React.Fragment key={shown?.id ?? "new"}>
              {canWrite ? (
                <WarehouseForm warehouse={shown} onSaved={setSelected} />
              ) : shown ? (
                <p className="text-[13px] text-[var(--muted)]">
                  <span className="mono">{shown.warehouse_code}</span>
                  {shown.address ? ` · ${shown.address}` : ""}
                </p>
              ) : null}
              {shown ? <Locations warehouse={shown} canWrite={canWrite} onSaved={setSelected} /> : null}
            </React.Fragment>
          ) : null}
        </DrawerContent>
      </Drawer>
    </div>
  );
}
