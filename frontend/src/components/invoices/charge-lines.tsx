"use client";

import * as React from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { lineTotalPreview } from "@/components/orders/line-amounts";
import { MAX_CHARGES, type ChargeLineForm, type ChargeType } from "@/lib/api/schemas/invoices";
import { subtractDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { Field, inputCls } from "./doc-parts";

/**
 * The delivery and service lines of an invoice draft, shared by the draft editor
 * and the services-only form. Goods are not entered here: they are billed from
 * their sales order, so stock, returns and cost stay tied to what was shipped.
 */

export const CHARGE_LABEL: Record<ChargeType, MessageKey> = {
  SHIPPING: "invoices.shippingLine",
  SERVICE: "invoices.serviceLine",
};

/** Preview of one line after its discount (server is authoritative). */
export function discountedLinePreview(quantity: string, unitPrice: string, discount: string, unitFactor?: string | null): string {
  const gross = lineTotalPreview(quantity, unitPrice, unitFactor);
  const off = /^\d+(\.\d{1,2})?$/.test(discount.trim()) ? discount.trim() : "0";
  return subtractDecimals(gross, off);
}

export function chargePreview(line: Partial<ChargeLineForm> | undefined): string {
  return discountedLinePreview(line?.quantity ?? "", line?.unit_price ?? "", line?.discount_amount ?? "");
}

export function newCharge(item_type: ChargeType, description = ""): ChargeLineForm {
  return { item_type, description, quantity: "1", unit_price: "", discount_amount: "" };
}

/** Needs a FormProvider whose values hold `charges`. */
export function ChargeLines({ firstNumber, required = false }: {
  /** number of the first line, after the product lines */
  firstNumber: number;
  /** true: the last line can't be removed, because the invoice has no other line */
  required?: boolean;
}) {
  const t = useT();
  const { control, register, formState } = useFormContext<{ charges: ChargeLineForm[] }>();
  const { fields, append, remove } = useFieldArray({ control, name: "charges" });
  const watched = useWatch({ control, name: "charges" }) ?? [];
  const errors = formState.errors.charges;

  return (
    <section aria-label={t("invoices.chargesTitle")} className="flex flex-col gap-3">
      <div>
        <h3 className="wc-section-label">{t("invoices.chargesTitle")}</h3>
        <p className="mt-1 text-[12px] text-[var(--muted)]">{t("invoices.chargesHint")}</p>
      </div>
      {fields.map((f, i) => {
        const n = firstNumber + i;
        const err = errors?.[i];
        const id = (name: string) => `inv-charge-${i}-${name}`;
        return (
          <fieldset key={f.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3">
            <legend className="px-1 text-[12px] font-semibold text-[var(--muted)]">
              {n}. {t(CHARGE_LABEL[f.item_type])}
            </legend>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field label={t("invoices.description")} error={err?.description?.message} htmlFor={id("desc")}>
                  <input id={id("desc")} autoComplete="off" className={inputCls} maxLength={300}
                    placeholder={t(f.item_type === "SHIPPING" ? "invoices.shippingExample" : "invoices.serviceExample")}
                    {...register(`charges.${i}.description`)} />
                </Field>
              </div>
              {required && fields.length === 1 ? null : (
                <Button size="icon" variant="ghost" aria-label={t("orders.removeLine", { n })} onClick={() => remove(i)}>
                  <Trash2 aria-hidden className="h-4 w-4" />
                </Button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label={t("orders.fieldQuantity")} error={err?.quantity?.message} htmlFor={id("qty")}>
                <input id={id("qty")} inputMode="decimal" autoComplete="off" className={inputCls} {...register(`charges.${i}.quantity`)} />
              </Field>
              <Field label={t("orders.fieldUnitPrice")} error={err?.unit_price?.message} htmlFor={id("price")}>
                <input id={id("price")} inputMode="decimal" autoComplete="off" className={inputCls} placeholder="0.00" {...register(`charges.${i}.unit_price`)} />
              </Field>
              <Field label={t("invoices.discount")} error={err?.discount_amount?.message} htmlFor={id("disc")}>
                <input id={id("disc")} inputMode="decimal" autoComplete="off" className={inputCls} placeholder="0.00" {...register(`charges.${i}.discount_amount`)} />
              </Field>
            </div>
            <div className="flex items-baseline justify-between text-[12px]">
              <span className="text-[var(--muted)]">{t("orders.lineTotal")}</span>
              <MoneyDisplay value={chargePreview(watched[i])} className="font-semibold" />
            </div>
          </fieldset>
        );
      })}
      {fields.length < MAX_CHARGES ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => append(newCharge("SHIPPING", t("invoices.shippingLine")))}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("invoices.addShipping")}
          </Button>
          <Button variant="secondary" onClick={() => append(newCharge("SERVICE"))}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("invoices.addService")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
