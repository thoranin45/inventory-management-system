"use client";

import * as React from "react";
import type { UseFormRegisterReturn } from "react-hook-form";

import { Field, inputCls } from "@/components/invoices/doc-parts";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { GONE_UNIT, plainNumber, toBase, unitPrice, type ProductUnit, type UnitLine } from "@/lib/api/schemas/units";
import { compareDecimals, divideDecimals, isDecimalString, multiplyDecimals, subtractDecimals } from "@/lib/decimal";
import { formatMoney, formatQty } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { useProduct } from "@/lib/query/products";
import { cn } from "@/lib/utils";

/**
 * quantity x unit price, rounded half up like the server. When the quantity is
 * in the base unit but the price is for a carton, `unitFactor` is what a carton holds.
 */
export function lineTotalPreview(quantity: string | undefined, unitPrice: string | undefined, unitFactor?: string | null): string {
  return divideDecimals(multiplyDecimals(String(quantity || "0").trim(), String(unitPrice || "0").trim()), unitFactor ?? "1", 2);
}

/** What a unit choice changes on a form line. */
export interface UnitChoice {
  unit_id: number | null;
  unit_factor: string;
}

/**
 * The quantity, unit and price of one line of a quotation, sales order or
 * purchase order. The unit can only be chosen for a product that has packs or
 * cartons; the quantity and the price are then for that unit.
 */
export function LineAmounts({
  idPrefix,
  productId,
  line,
  quantityField,
  priceField,
  errors,
  onUnit,
  stock,
  onListPrice,
}: {
  idPrefix: string;
  productId: number;
  line: Partial<UnitLine & { unit_price: string }> | undefined;
  quantityField: UseFormRegisterReturn;
  priceField: UseFormRegisterReturn;
  errors: { quantity?: string; unit_price?: string; unit_id?: string };
  /** `unit` is null for the unit the stock is counted in */
  onUnit: (choice: UnitChoice, unit: ProductUnit | null, listPrice: string | null | undefined) => void;
  /** what is left to sell, and what this order asks for on all its lines, both in the base unit */
  stock?: { available: string; asked: string };
  /** offer today's list price when the line holds another one (a sales order, never a purchase) */
  onListPrice?: (price: string) => void;
}) {
  const t = useT();
  const product = useProduct(productId > 0 ? productId : null).data;
  const units = product?.units ?? [];
  const base = product?.unit_name ?? null;
  const unitId = line?.unit_id ?? null;
  const factor = line?.unit_factor ?? "1";
  const unit = units.find((u) => u.unit_id === unitId && compareDecimals(u.factor, factor) === 0) ?? null;
  // the line's unit was removed, or holds another number by now: it must be chosen again
  const gone = unitId !== null && !!product && unit === null;
  const withUnit = units.length > 0 || unitId !== null;

  const name = unit?.unit_name ?? (unitId === null ? base : null);
  const label = (text: string) => (name ? t("lineUnit.inUnit", { label: text, unit: name }) : text);
  const typed = (line?.quantity ?? "").trim();
  const pieces = unit && isDecimalString(typed) ? toBase(typed, unit.factor) : null;
  const today = onListPrice && product && !gone ? unitPrice(product.price, unit) : "";
  const price = (line?.unit_price ?? "").trim();
  const otherPrice = today !== "" && isDecimalString(price) && compareDecimals(price, today) !== 0;

  return (
    <>
      <div className={cn("grid grid-cols-2 gap-3", withUnit && "min-[480px]:grid-cols-3")}>
        <Field label={label(t("orders.fieldQuantity"))} error={errors.quantity} htmlFor={`${idPrefix}-qty`}>
          <input id={`${idPrefix}-qty`} inputMode="decimal" autoComplete="off" className={inputCls} placeholder="0.000" {...quantityField} />
        </Field>
        {withUnit ? (
          <Field
            label={t("lineUnit.unit")}
            error={errors.unit_id ?? (gone ? "Choose the unit again" : undefined)}
            htmlFor={`${idPrefix}-unit`}
          >
            <Select
              id={`${idPrefix}-unit`}
              value={gone ? String(GONE_UNIT) : unitId === null ? "" : String(unitId)}
              invalid={gone}
              className="min-h-11"
              options={[
                { value: "", label: base ?? t("lineUnit.base") },
                ...units.map((u) => ({
                  value: String(u.unit_id),
                  label: t("lineUnit.option", { unit: u.unit_name, n: plainNumber(u.factor), base: base ?? "" }).trim(),
                })),
                ...(gone ? [{ value: String(GONE_UNIT), label: t("lineUnit.gone"), disabled: true }] : []),
              ]}
              onChange={(v) => {
                const next = units.find((u) => String(u.unit_id) === v) ?? null;
                onUnit({ unit_id: next?.unit_id ?? null, unit_factor: next?.factor ?? "1" }, next, product?.price);
              }}
            />
          </Field>
        ) : null}
        <Field label={label(t("orders.fieldUnitPrice"))} error={errors.unit_price} htmlFor={`${idPrefix}-price`}>
          <input id={`${idPrefix}-price`} inputMode="decimal" autoComplete="off" className={inputCls} placeholder="0.00" {...priceField} />
        </Field>
      </div>
      <div className="flex items-baseline justify-between gap-3 text-[12px]">
        <span className="text-[var(--muted)]">
          {t("orders.lineTotal")}
          {pieces ? ` · ${t("lineUnit.equals", { count: plainNumber(typed), unit: unit!.unit_name, pieces, base: base ?? "" }).trim()}` : null}
        </span>
        <MoneyDisplay value={lineTotalPreview(line?.quantity, line?.unit_price)} className="font-semibold" />
      </div>
      {stock || otherPrice ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[12px]">
          {stock ? <LeftToSell {...stock} unit={unit} base={base} /> : <span />}
          {otherPrice ? (
            <button type="button" className="text-[var(--accent)] underline-offset-2 hover:underline" onClick={() => onListPrice!(today)}>
              {t("lineUnit.useListPrice", { price: formatMoney(today) })}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** "36 bottles left to sell (3 cartons)". Asking for more is allowed on a draft, but it cannot be confirmed. */
function LeftToSell({ available, asked, unit, base }: { available: string; asked: string; unit: ProductUnit | null; base: string | null }) {
  const t = useT();
  const short = compareDecimals(asked, available) > 0;
  const said = (n: string) => formatQty(n).replace(/\.?0+$/, "");
  const count = `${said(available)} ${base ?? ""}`.trim();
  const inUnit = unit ? ` (${said(divideDecimals(available, unit.factor, 1))} ${unit.unit_name})` : "";
  return (
    <span className={short ? "font-medium text-[var(--warning)]" : "text-[var(--muted)]"}>
      {t("lineUnit.leftToSell", { count: count + inUnit })}
      {short ? ` · ${t("lineUnit.shortBy", { count: `${said(subtractDecimals(asked, available))} ${base ?? ""}`.trim() })}` : null}
    </span>
  );
}
