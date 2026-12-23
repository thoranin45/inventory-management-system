"use client";

import * as React from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ActionError } from "@/components/orders/order-dialog-parts";
import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { isApiError } from "@/lib/api/errors";
import { productUnitsInput, type ProductUnitsInput } from "@/lib/api/schemas/products";
import { plainNumber, unitPrice, type ProductUnit } from "@/lib/api/schemas/units";
import { isDecimalString } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { formMessageText, masterDataErrorText } from "@/lib/master-data-copy";
import { unitHooks } from "@/lib/query/master-data";
import { useSaveProductUnits } from "@/lib/query/products";
import { ProductField, productInputCls } from "./product-form-fields";

/** What the two parts need of a product: its list row and its detail both have it. */
interface UnitsProduct {
  id: number;
  base_unit_id?: number | null;
  unit_name?: string | null;
  price?: string | null;
  units?: ProductUnit[];
}

const NEW_ROW = { unit_id: 0, factor: "", sale_price: "", barcode: "" };

function UnitsForm({ product, onClose }: { product: UnitsProduct; onClose: () => void }) {
  const t = useT();
  const save = useSaveProductUnits();
  const names = unitHooks.useAll();
  const saved = product.units ?? [];
  const { control, register, handleSubmit, formState } = useForm<ProductUnitsInput>({
    resolver: zodResolver(productUnitsInput),
    defaultValues: {
      units: saved.length
        ? saved.map((u) => ({ unit_id: u.unit_id, factor: plainNumber(u.factor), sale_price: u.sale_price ?? "", barcode: u.barcode ?? "" }))
        : [NEW_ROW],
    },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "units" });
  const rows = useWatch({ control, name: "units" }) ?? [];
  const base = product.unit_name ?? "";
  const options = [...(names.data ?? []).map((n) => ({ id: n.id, name: n.name })), ...saved.map((u) => ({ id: u.unit_id, name: u.unit_name }))]
    .filter((o, i, all) => o.id !== product.base_unit_id && all.findIndex((x) => x.id === o.id) === i);
  const message = (m: string | undefined) => formMessageText(t, m);

  const submit = (values: ProductUnitsInput) =>
    save.mutate(
      { id: product.id, units: values.units },
      {
        onSuccess: () => {
          toast.success(t("lineUnit.saved"));
          onClose();
        },
      },
    );
  const error = save.isError
    ? isApiError(save.error)
      ? { message: masterDataErrorText(t, save.error.message, save.error.userMessage), requestId: save.error.requestId }
      : { message: t("common.somethingWrong") }
    : null;

  return (
    <form onSubmit={handleSubmit(submit)} className="wc-form flex flex-col gap-3" noValidate aria-label={t("lineUnit.title")}>
      <p className="text-[12px] text-[var(--muted)]">{t("lineUnit.formHint", { base })}</p>
      {fields.map((f, i) => {
        const row = rows[i];
        const errors = formState.errors.units?.[i];
        const factor = (row?.factor ?? "").trim();
        const alone = isDecimalString(factor) ? unitPrice(product.price, { unit_id: 0, unit_name: "", factor }) : "";
        return (
          <fieldset key={f.id} className="flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] p-3">
            <legend className="px-1 text-[12px] font-semibold">{t("lineUnit.unitN", { n: i + 1 })}</legend>
            <div className="grid grid-cols-2 gap-3">
              <Controller
                control={control}
                name={`units.${i}.unit_id`}
                render={({ field }) => (
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`pu-unit-${i}`} className="text-[12px] font-semibold text-[var(--muted)]">
                      {t("lineUnit.unit")}
                    </label>
                    <Select
                      id={`pu-unit-${i}`}
                      className="min-h-11"
                      value={field.value ? String(field.value) : ""}
                      invalid={!!errors?.unit_id}
                      placeholder={t("lineUnit.choose")}
                      onChange={(v) => field.onChange(Number(v))}
                      options={options.map((o) => ({
                        value: String(o.id),
                        label: o.name,
                        disabled: rows.some((r, j) => j !== i && r?.unit_id === o.id),
                      }))}
                    />
                    {errors?.unit_id ? <span className="text-[11px] text-[var(--danger)]">{message(errors.unit_id.message)}</span> : null}
                  </div>
                )}
              />
              <ProductField label={t("lineUnit.holds", { base })} htmlFor={`pu-factor-${i}`} error={message(errors?.factor?.message)}>
                <input id={`pu-factor-${i}`} inputMode="decimal" autoComplete="off" placeholder="12" className={productInputCls} {...register(`units.${i}.factor`)} />
              </ProductField>
              <ProductField
                label={t("lineUnit.price")}
                htmlFor={`pu-price-${i}`}
                hint={alone && !row?.sale_price ? t("lineUnit.priceHint", { price: alone }) : undefined}
                error={message(errors?.sale_price?.message)}
              >
                <input id={`pu-price-${i}`} inputMode="decimal" autoComplete="off" placeholder={alone || "0.00"} className={productInputCls} {...register(`units.${i}.sale_price`)} />
              </ProductField>
              <ProductField label={t("lineUnit.barcode")} htmlFor={`pu-barcode-${i}`} hint={t("product.optional")} error={message(errors?.barcode?.message)}>
                <input id={`pu-barcode-${i}`} autoComplete="off" className={productInputCls} {...register(`units.${i}.barcode`)} />
              </ProductField>
            </div>
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => remove(i)} aria-label={t("lineUnit.removeN", { n: i + 1 })}>
                <Trash2 aria-hidden className="h-4 w-4" />
                {t("lineUnit.remove")}
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div>
        <Button variant="secondary" size="sm" onClick={() => append(NEW_ROW)} disabled={fields.length >= 10}>
          <Plus aria-hidden className="h-4 w-4" />
          {t("lineUnit.add")}
        </Button>
      </div>
      {error ? <ActionError message={error.message} requestId={error.requestId} /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t("product.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("product.saving") : t("product.saveChanges")}
        </Button>
      </div>
    </form>
  );
}

/** The packs and cartons a product is bought and sold in, with the form to change them. */
export function ProductUnits({ product, canEdit }: { product: UnitsProduct; canEdit: boolean }) {
  const t = useT();
  const [editing, setEditing] = React.useState(false);
  const units = product.units ?? [];
  if (editing) return <UnitsForm product={product} onClose={() => setEditing(false)} />;
  return (
    <div className="flex flex-col gap-2">
      {units.length === 0 ? (
        <p className="text-[12px] text-[var(--muted)]">{t(product.base_unit_id ? "lineUnit.none" : "lineUnit.noBase")}</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {units.map((u) => {
            const price = unitPrice(product.price, u);
            return (
              <li key={u.unit_id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-[7px] text-[12.5px]">
                <span className="font-medium">
                  {t("lineUnit.equals", { count: "1", unit: u.unit_name, pieces: plainNumber(u.factor), base: product.unit_name ?? "" })}
                </span>
                <span className="text-[var(--muted)]">
                  {u.barcode ? <span className="mono mr-3">{u.barcode}</span> : null}
                  {price ? <MoneyDisplay value={price} className="text-[var(--foreground)]" /> : "—"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && product.base_unit_id ? (
        <div>
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
            {units.length ? <Pencil aria-hidden className="h-4 w-4" /> : <Plus aria-hidden className="h-4 w-4" />}
            {t(units.length ? "lineUnit.edit" : "lineUnit.add")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
