"use client";

import * as React from "react";
import { useFieldArray, useForm, useWatch, type Control, type UseFormRegister } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ProductUnitEntry } from "@/components/stock/big-unit-entry";
import { QuantityDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { isApiError } from "@/lib/api/errors";
import { compareDecimals } from "@/lib/decimal";
import { useGlobalSearch, useProductStock } from "@/lib/query/hooks";
import { useCreateTransfer } from "@/lib/query/transfers";
import { useWarehouses } from "@/lib/query/warehouses";
import { createTransferInput, type CreateTransferInput, type TransferDetail } from "@/lib/api/schemas/transfers";
import type { Warehouse } from "@/lib/api/schemas/warehouses";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/client";
import { transferFormText } from "@/lib/transfer-copy";
import type { ApiError } from "@/lib/api/errors";

/** Server refusals that have a translated wording; anything else keeps the server's user message. */
const TRANSFER_API_KEYS = { "Batch is required for this product": "transfers.errBatchRequired" } as const;

function transferApiText(t: ReturnType<typeof useT>, error: ApiError): string {
  const key = TRANSFER_API_KEYS[error.message as keyof typeof TRANSFER_API_KEYS];
  return key ? t(key) : error.userMessage;
}

type FormValues = CreateTransferInput;
const EMPTY_LINE = { product_id: 0, batch_id: null as number | null, from_location_id: 0, to_location_id: 0, quantity: "" };

const inputCls =
  "min-h-11 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

function Field({ label, error, children, htmlFor }: { label: string; error?: string; children: React.ReactNode; htmlFor?: string }) {
  const t = useT();
  const shown = transferFormText(t, error);
  const note = shown ? <span className="text-[11px] text-[var(--danger)]">{shown}</span> : null;
  // UI pack 2: with htmlFor the label sits beside the control (the select and
  // the product search hold buttons, which must not sit in a <label>).
  if (htmlFor) {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={htmlFor} className="text-[12px] font-semibold text-[var(--muted)]">
          {label}
        </label>
        {children}
        {note}
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[12px] font-semibold text-[var(--muted)]">{label}</span>
      {children}
      {note}
    </label>
  );
}

/** A `(warehouse, location)` pair a new transfer may use. */
export interface StoragePair {
  key: string;
  warehouse_id: number;
  location_id: number;
  label: string;
}

/**
 * Phase 14C: options come from the warehouse directory (GET /warehouses),
 * not from existing stock balances — so an empty destination location is
 * selectable. A NEW transfer may only use an active warehouse AND an active
 * location; the directory already excludes system transit (__TRANSIT__).
 */
export function pairsFromDirectory(warehouses: Warehouse[]): StoragePair[] {
  const pairs: StoragePair[] = [];
  for (const w of warehouses) {
    if (!w.is_active) continue;
    for (const l of w.locations) {
      if (!l.is_active) continue;
      pairs.push({
        key: `${w.id}:${l.id}`,
        warehouse_id: w.id,
        location_id: l.id,
        label: `${w.warehouse_name} (${w.warehouse_code}) · ${l.location_name ?? l.location_code}`,
      });
    }
  }
  return pairs.sort((a, b) => a.label.localeCompare(b.label));
}

/* ---------------- one transfer line ---------------- */
function TransferLine({
  index,
  control,
  register,
  onProduct,
  onBatch,
  onBatchTracked,
  onQuantity,
  onRemove,
  canRemove,
  errors,
  selectedProduct,
  sourcePair,
}: {
  index: number;
  control: Control<FormValues>;
  register: UseFormRegister<FormValues>;
  onProduct: (index: number, item: ComboboxItem | null) => void;
  onBatch: (index: number, batchId: number | null) => void;
  /** Tells the form whether this line's product needs a lot picked. */
  onBatchTracked: (index: number, tracked: boolean) => void;
  onQuantity: (index: number, quantity: string) => void;
  onRemove: () => void;
  canRemove: boolean;
  errors: { product_id?: string; batch_id?: string; quantity?: string; from_location_id?: string };
  selectedProduct: ComboboxItem | null;
  sourcePair: StoragePair | null;
}) {
  const t = useT();
  const [term, setTerm] = React.useState("");
  const debounced = useDebounced(term, 250);
  const search = useGlobalSearch(debounced, debounced.trim().length >= 2);
  const productItems: ComboboxItem[] = (search.data?.results ?? [])
    .filter((r) => r.type === "product")
    .map((r) => ({ id: Number(r.id), label: r.label, sublabel: r.sublabel ?? undefined }));

  const line = useWatch({ control, name: `items.${index}` });
  const productId = line?.product_id ?? 0;
  const batchId = line?.batch_id ?? null;

  // batch / balance options for the chosen product at the chosen source pair
  const stockQ = useProductStock(productId > 0 ? productId : null);
  const atSource = (stockQ.data?.items ?? []).filter(
    (b) =>
      !b.is_transit &&
      sourcePair != null &&
      b.warehouse_id === sourcePair.warehouse_id &&
      b.location_id === sourcePair.location_id,
  );
  const usable = atSource.filter((b) => compareDecimals(b.available_qty, "0") > 0 || b.is_expired);
  const isBatchTracked = atSource.some((b) => b.batch_id != null);
  React.useEffect(() => {
    onBatchTracked(index, isBatchTracked);
  }, [index, isBatchTracked, onBatchTracked]);
  const chosen = batchId != null ? atSource.find((b) => b.batch_id === batchId) : atSource.find((b) => b.batch_id == null);
  const avail = chosen?.available_qty ?? "0";

  const qtyStr = String(line?.quantity ?? "").trim();
  const overAvail = qtyStr && chosen && !chosen.is_expired && compareDecimals(qtyStr, avail) > 0;

  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--faint)]">{t("transfers.lineN", { n: index + 1 })}</span>
        {canRemove ? (
          <Button size="icon" variant="ghost" aria-label={t("transfers.removeLine", { n: index + 1 })} onClick={onRemove}>
            <Trash2 aria-hidden className="h-4 w-4" />
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <Field label={t("reports.colProduct")} error={errors.product_id} htmlFor={`tr-line-${index}-product`}>
          <Combobox
            id={`tr-line-${index}-product`}
            ariaLabel={t("transfers.searchProductsLine", { n: index + 1 })}
            value={selectedProduct}
            onChange={(item) => onProduct(index, item)}
            onSearch={setTerm}
            items={productItems}
            loading={search.isFetching}
            placeholder={t("transfers.searchProductsPh")}
            emptyText={debounced.trim().length < 2 ? t("transfers.typeTwo") : t("transfers.noProductsMatch")}
          />
        </Field>

        {productId > 0 && sourcePair ? (
          isBatchTracked ? (
            <Field label={t("transfers.sourceBatch")} error={errors.batch_id} htmlFor={`tr-line-${index}-batch`}>
              <Select
                id={`tr-line-${index}-batch`}
                value={batchId == null ? "" : String(batchId)}
                invalid={Boolean(errors.batch_id)}
                onChange={(v) => onBatch(index, v ? Number(v) : null)}
                options={[
                  { value: "", label: t("transfers.chooseBatch") },
                  ...usable
                    .filter((b) => b.batch_id != null)
                    .map((b) => ({
                      value: String(b.batch_id),
                      disabled: b.is_expired,
                      label:
                        (b.batch_lot_no ?? t("reports.batchNo", { id: b.batch_id ?? "" })) +
                        (b.batch_expiry_date ? ` · ${t("transfers.expShort", { date: b.batch_expiry_date })}` : "") +
                        ` · ${b.is_expired ? t("transfers.expiredCannotDispatch") : t("transfers.availShort", { qty: b.available_qty })}`,
                    })),
                ]}
              />
            </Field>
          ) : (
            <p className="text-[11.5px] text-[var(--muted)]">
              {t("transfers.nonBatchProduct")} ·{" "}
              {avail === "0" ? (
                t("transfers.noStockAtSource")
              ) : (
                <>
                  {t("transfers.available")} <QuantityDisplay value={avail} />
                </>
              )}
            </p>
          )
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("reports.colQuantity")} error={errors.quantity} htmlFor={`tr-line-${index}-qty`}>
            <input
              id={`tr-line-${index}-qty`}
              inputMode="decimal"
              autoComplete="off"
              className={cn(inputCls, overAvail && "border-[var(--danger)]")}
              placeholder="0.000"
              {...register(`items.${index}.quantity`)}
            />
          </Field>
          <div className="flex flex-col justify-end text-[11.5px] text-[var(--muted)]">
            {chosen ? (
              chosen.is_expired ? (
                <span className="text-[var(--danger)]">{t("transfers.expiredPickAnother")}</span>
              ) : (
                <span>
                  {t("transfers.availableAtSource")} <QuantityDisplay value={avail} className="font-semibold text-[var(--foreground)]" />
                </span>
              )
            ) : (
              <span>{t("transfers.pickSourceWithStock")}</span>
            )}
          </div>
        </div>
        {productId > 0 ? (
          <ProductUnitEntry
            id={`tr-line-${index}-qty`}
            productId={productId}
            value={String(line?.quantity ?? "")}
            onChange={(quantity) => onQuantity(index, quantity)}
          />
        ) : null}
        {overAvail ? (
          <p className="text-[11px] text-[var(--danger)]">{t("transfers.onlyAvailable", { qty: avail })}</p>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- form ---------------- */
function CreateForm({ onClose, onCreated }: { onClose: () => void; onCreated: (d: TransferDetail) => void }) {
  const t = useT();
  const directoryQ = useWarehouses(true);
  const pairs = React.useMemo(() => pairsFromDirectory(directoryQ.data ?? []), [directoryQ.data]);

  const [source, setSource] = React.useState<StoragePair | null>(null);
  const [dest, setDest] = React.useState<StoragePair | null>(null);
  const destOptions = pairs.filter((p) => !source || p.warehouse_id !== source.warehouse_id);

  const {
    control,
    register,
    handleSubmit,
    setValue,
    setError,
    reset,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(createTransferInput),
    defaultValues: { source_warehouse_id: 0, destination_warehouse_id: 0, items: [{ ...EMPTY_LINE }] },
    mode: "onBlur",
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const create = useCreateTransfer();
  const [productLabels, setProductLabels] = React.useState<Record<number, ComboboxItem | null>>({});

  const applySource = (p: StoragePair | null) => {
    setSource(p);
    if (dest && p && dest.warehouse_id === p.warehouse_id) setDest(null);
    setValue("source_warehouse_id", p?.warehouse_id ?? 0, { shouldValidate: true });
    fields.forEach((_, i) => setValue(`items.${i}.from_location_id`, p?.location_id ?? 0));
  };
  const applyDest = (p: StoragePair | null) => {
    setDest(p);
    setValue("destination_warehouse_id", p?.warehouse_id ?? 0, { shouldValidate: true });
    fields.forEach((_, i) => setValue(`items.${i}.to_location_id`, p?.location_id ?? 0));
  };
  // Which lines hold a lot-tracked product (reported by each line), so a
  // missing lot is caught here instead of as a server error after submit.
  const [batchTracked, setBatchTracked] = React.useState<Record<number, boolean>>({});
  const reportBatchTracked = React.useCallback((index: number, tracked: boolean) => {
    setBatchTracked((m) => (m[index] === tracked ? m : { ...m, [index]: tracked }));
  }, []);

  const pickProduct = (index: number, item: ComboboxItem | null) => {
    create.reset();
    setProductLabels((m) => ({ ...m, [index]: item }));
    setValue(`items.${index}.product_id`, item?.id ?? 0, { shouldValidate: true });
    setValue(`items.${index}.batch_id`, null);
    setValue(`items.${index}.from_location_id`, source?.location_id ?? 0);
    setValue(`items.${index}.to_location_id`, dest?.location_id ?? 0);
  };
  const pickBatch = (index: number, batchId: number | null) => {
    create.reset();
    setValue(`items.${index}.batch_id`, batchId, { shouldValidate: true });
  };

  const rootItemsError = errors.items?.root?.message ?? errors.items?.message;

  const onSubmit = (values: FormValues) => {
    const missingLot = values.items
      .map((it, i) => (batchTracked[i] && it.batch_id == null ? i : -1))
      .filter((i) => i >= 0);
    if (missingLot.length) {
      missingLot.forEach((i) =>
        setError(`items.${i}.batch_id`, { type: "manual", message: t("transfers.errBatchRequired") }),
      );
      return;
    }
    create.mutate(values, {
      onSuccess: (data) => {
        toast.success(t("transfers.createdToast", { number: data.transfer_number }), {
          description: t("transfers.createdDesc"),
        });
        reset({ source_warehouse_id: 0, destination_warehouse_id: 0, items: [{ ...EMPTY_LINE }] });
        setSource(null);
        setDest(null);
        setProductLabels({});
        onCreated(data);
      },
      onError: (error) => {
        const msg = isApiError(error) ? transferApiText(t, error) : t("transfers.couldNotCreate");
        const rid = isApiError(error) ? error.requestId : undefined;
        toast.error(t("transfers.createFailed"), {
          description: rid ? t("reports.requestSuffix", { message: msg, id: rid }) : msg,
        });
      },
    });
  };

  const apiErr = create.isError && isApiError(create.error) ? create.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4">
      <p className="rounded-[var(--r-sm)] bg-[var(--surface-sunken)] p-2 text-[11px] text-[var(--muted)]">
        {t("transfers.createNote")}
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("transfers.sourceField")} error={errors.source_warehouse_id?.message} htmlFor="tr-source">
          <Select
            id="tr-source"
            value={source?.key ?? ""}
            invalid={Boolean(errors.source_warehouse_id)}
            onChange={(v) => applySource(pairs.find((p) => p.key === v) ?? null)}
            options={[{ value: "", label: t("transfers.chooseSource") }, ...pairs.map((p) => ({ value: p.key, label: p.label }))]}
          />
        </Field>
        <Field label={t("transfers.destinationField")} error={errors.destination_warehouse_id?.message} htmlFor="tr-dest">
          <Select
            id="tr-dest"
            value={dest?.key ?? ""}
            disabled={!source}
            invalid={Boolean(errors.destination_warehouse_id)}
            onChange={(v) => applyDest(destOptions.find((p) => p.key === v) ?? null)}
            options={[
              { value: "", label: source ? t("transfers.chooseDestination") : t("transfers.chooseSourceFirst") },
              ...destOptions.map((p) => ({ value: p.key, label: p.label })),
            ]}
          />
        </Field>
      </div>

      <Field label={t("transfers.remarkOptional")} htmlFor="tr-remark">
        <input id="tr-remark" className={inputCls} maxLength={500} autoComplete="off" {...register("remark")} />
      </Field>

      <div className="flex flex-col gap-3">
        {fields.map((f, i) => (
          <TransferLine
            key={f.id}
            index={i}
            control={control}
            register={register}
            onProduct={pickProduct}
            onBatch={pickBatch}
            onBatchTracked={reportBatchTracked}
            onQuantity={(n, quantity) => setValue(`items.${n}.quantity`, quantity, { shouldDirty: true, shouldValidate: quantity !== "" })}
            onRemove={() => {
              remove(i);
              setProductLabels((m) => {
                const next: Record<number, ComboboxItem | null> = {};
                Object.entries(m).forEach(([k, v]) => {
                  const n = Number(k);
                  if (n < i) next[n] = v;
                  else if (n > i) next[n - 1] = v;
                });
                return next;
              });
            }}
            canRemove={fields.length > 1}
            selectedProduct={productLabels[i] ?? null}
            sourcePair={source}
            errors={{
              product_id: errors.items?.[i]?.product_id?.message,
              batch_id: errors.items?.[i]?.batch_id?.message,
              quantity: errors.items?.[i]?.quantity?.message,
              from_location_id: errors.items?.[i]?.from_location_id?.message,
            }}
          />
        ))}
        <Button
          variant="secondary"
          onClick={() =>
            append({ ...EMPTY_LINE, from_location_id: source?.location_id ?? 0, to_location_id: dest?.location_id ?? 0 })
          }
          className="self-start"
        >
          <Plus aria-hidden className="h-4 w-4" />
          {t("transfers.addLine")}
        </Button>
      </div>

      {rootItemsError ? (
        <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
          {transferFormText(t, rootItemsError)}
        </p>
      ) : null}
      {apiErr ? (
        <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
          {transferApiText(t, apiErr)}
          {apiErr.requestId ? (
            <span className="mt-1 block text-[11px] text-[var(--muted)]">
              {t("common.requestId")} <span className="mono select-all">{apiErr.requestId}</span>
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-4 pb-4 pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("masterData.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? t("product.creating") : t("transfers.createDraft")}
        </Button>
      </div>
    </form>
  );
}

export function CreateTransferDrawer({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (d: TransferDetail) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("transfers.newInventoryTransfer")}>
        <CreateForm onClose={() => onOpenChange(false)} onCreated={onCreated} />
      </DrawerContent>
    </Drawer>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
