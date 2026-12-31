"use client";

import * as React from "react";

import { MoneyDisplay, QuantityDisplay } from "@/components/ui/quantity-display";
import { inBiggerUnit, type LineUnit } from "@/lib/api/schemas/units";
import { divideDecimals, type DecimalString } from "@/lib/decimal";

/**
 * A quantity (always in the base unit) in the unit its line was written in:
 * "24.000 ขวด", or "2.000 ลัง (24.000 ขวด)" for cartons of 12.
 */
export function UnitQuantity({ value, unit, className, plain = false }: {
  value: DecimalString;
  unit?: LineUnit | null;
  className?: string;
  /** "20", "1.5" instead of "20.000", "1.500": for reading a document, where nothing is counted against it */
  plain?: boolean;
}) {
  const pieces = (
    <>
      <QuantityDisplay value={value} plain={plain} className={inBiggerUnit(unit) ? undefined : className} />
      {unit?.base_unit_name ? <span> {unit.base_unit_name}</span> : null}
    </>
  );
  if (!inBiggerUnit(unit)) return pieces;
  // in a narrow column the two counts go on two lines, never a number apart from its unit
  return (
    <>
      <span className="whitespace-nowrap">
        <QuantityDisplay value={divideDecimals(value, unit.unit_factor, 3)} plain={plain} className={className} /> {unit.unit_name}
      </span>{" "}
      <span className="whitespace-nowrap text-[var(--muted)]">({pieces})</span>
    </>
  );
}

/** The quantity and price of a document line: "2.000 ลัง (24.000 ขวด) × 100.00". */
export function LineQuantityPrice({ item }: { item: { quantity: DecimalString; unit_price: DecimalString } & LineUnit }) {
  return (
    <>
      <UnitQuantity value={item.quantity} unit={item} /> × <MoneyDisplay value={item.unit_price} />
    </>
  );
}
