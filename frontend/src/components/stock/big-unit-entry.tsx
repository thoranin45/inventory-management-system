"use client";

import * as React from "react";

import { inputCls } from "@/components/invoices/doc-parts";
import { Select } from "@/components/ui/select";
import { fromBase, plainNumber, toBase, type ProductUnit } from "@/lib/api/schemas/units";
import { compareDecimals, isDecimalString, multiplyDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useProduct } from "@/lib/query/products";
import { cn } from "@/lib/utils";
import { useScannerGuard } from "./quantity-entry";

/**
 * Count in packs or cartons what a field wants in the base unit: "2 ลัง"
 * writes 24 into it. The field stays the one that is saved; nothing is shown
 * for a product without bigger units.
 */
export function BigUnitEntry({
  id,
  units,
  base,
  preferred,
  value,
  onChange,
  disabled,
}: {
  id: string;
  units: Pick<ProductUnit, "unit_id" | "unit_name" | "factor">[];
  base: string | null | undefined;
  /** the unit to start with, such as the one of the purchase order line */
  preferred?: number | null;
  /** the field's text, in the base unit */
  value: string;
  onChange: (quantity: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const [unitId, setUnitId] = React.useState<number | null>(null);
  const [typed, setTyped] = React.useState("");
  const guard = useScannerGuard();
  if (units.length === 0) return null;
  const unit = units.find((u) => u.unit_id === (unitId ?? preferred)) ?? units[units.length - 1];

  // the text as typed ("2.") while it still means the field's value, else worked out from the field
  const same = isDecimalString(value.trim()) && compareDecimals(multiplyDecimals(finished(typed), unit.factor), value.trim()) === 0;
  const count = same || (typed === "" && value.trim() === "") ? typed : (fromBase(value, unit.factor) ?? "");
  const set = (text: string) => {
    const next = text.trim();
    if (!/^\d{0,9}(\.\d{0,3})?$/.test(next)) return;
    const pieces = finished(next) === "" ? "" : toBase(finished(next), unit.factor);
    if (pieces === null) return;
    setTyped(next);
    onChange(pieces);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
      <label htmlFor={`${id}-count`} className="font-semibold">
        {t("lineUnit.countIn")}
      </label>
      <input
        id={`${id}-count`}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        disabled={disabled}
        value={count}
        onKeyDown={(e) => guard.onKeyDown(e, count, set)}
        onChange={(e) => {
          if (guard.accept()) set(e.target.value);
        }}
        className={cn(inputCls, "min-h-10 w-[84px] flex-none")}
      />
      <span className="w-[180px] max-w-full">
        <Select
          id={`${id}-unit`}
          ariaLabel={t("lineUnit.unit")}
          value={String(unit.unit_id)}
          disabled={disabled}
          options={units.map((u) => ({
            value: String(u.unit_id),
            label: t("lineUnit.option", { unit: u.unit_name, n: plainNumber(u.factor), base: base ?? "" }).trim(),
          }))}
          onChange={(v) => {
            setUnitId(Number(v));
            setTyped("");
          }}
        />
      </span>
    </div>
  );
}

/** The same for a product known by its id. */
export function ProductUnitEntry({ productId, ...rest }: Pick<React.ComponentProps<typeof BigUnitEntry>, "id" | "value" | "onChange" | "disabled"> & { productId: number }) {
  const product = useProduct(productId).data;
  return <BigUnitEntry key={productId} units={product?.units ?? []} base={product?.unit_name} {...rest} />;
}

/** "2." → "2": the number a half-typed text already means */
const finished = (text: string) => text.replace(/\.$/, "");
