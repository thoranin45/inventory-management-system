import { z } from "zod";

import { compareDecimals, divideDecimals, isDecimalString, multiplyDecimals, roundHalfUp, type DecimalString } from "@/lib/decimal";

/**
 * Packs and cartons. Every quantity the API takes or gives is in the unit the
 * stock is counted in (the base unit). A line only says which unit it was
 * written in and how many base units one of it holds (`unit_factor`); its
 * unit price is for one of that unit.
 */

/** the sales order detail sends numbers, every other endpoint text */
const factor = z.union([z.string(), z.number()]).transform(String);

/** A bigger unit of a product: 1 carton = `factor` bottles. */
export const productUnitSchema = z.object({
  unit_id: z.number(),
  unit_name: z.string(),
  factor,
  sale_price: z.string().nullish(),
  barcode: z.string().nullish(),
});
export type ProductUnit = z.infer<typeof productUnitSchema>;

/** The unit fields of a document line in a response. */
export const lineUnitFields = {
  unit_id: z.number().nullish(),
  unit_name: z.string().nullish(),
  unit_factor: factor.nullish(),
  base_unit_name: z.string().nullish(),
};
export type LineUnit = { [K in keyof typeof lineUnitFields]?: z.infer<(typeof lineUnitFields)[K]> };

/** `unit_id` of a form line whose unit the product no longer has: another one must be chosen. */
export const GONE_UNIT = -1;

/** The unit fields of a form line. There `quantity` is in the chosen unit, as typed. */
export const lineUnitInput = {
  unit_id: z.number().int().positive("Choose the unit again").nullish(),
  unit_factor: z.string().optional(),
};
export interface UnitLine {
  quantity: string;
  unit_id?: number | null;
  unit_factor?: string;
}

/** The bar codes of a product: its own and those of its packs and cartons. */
interface Barcodes {
  barcode?: string | null;
  units?: ProductUnit[];
}

/** A bar code to scan for this product: its own, or the one on a carton of it. */
export const scannableBarcode = (p: Barcodes) => p.barcode ?? p.units?.find((u) => u.barcode)?.barcode ?? null;

/** How many base units one scan of `code` counts for this product; null when the code is not on it. */
export function unitsPerScan(p: Barcodes, code: string): string | null {
  if (p.barcode === code) return "1";
  return p.units?.find((u) => u.barcode === code)?.factor ?? null;
}

/** "24.000" → "24", as a person would write it */
export const plainNumber = (v: DecimalString) => (v.includes(".") ? v.replace(/\.?0+$/, "") : v);

/** 2 cartons of 12 → "24"; null when that needs more than three decimals. */
export function toBase(count: string, unitFactor: string): DecimalString | null {
  const exact = multiplyDecimals(count.trim(), unitFactor);
  const three = roundHalfUp(exact, 3);
  return compareDecimals(exact, three) === 0 ? plainNumber(three) : null;
}

/** 24 bottles in cartons of 12 → "2"; null when it is not a count with up to three decimals. */
export function fromBase(quantity: string, unitFactor: string): string | null {
  if (!isDecimalString(quantity.trim())) return null;
  const count = plainNumber(divideDecimals(quantity.trim(), unitFactor, 3));
  return compareDecimals(multiplyDecimals(count, unitFactor), quantity.trim()) === 0 ? count : null;
}

/** Is the line written in a unit of several pieces? */
export function inBiggerUnit(line: LineUnit | null | undefined): line is LineUnit & { unit_factor: string } {
  return !!line?.unit_factor && compareDecimals(line.unit_factor, "1") !== 0;
}

/** The bigger unit of a document line, for counting in it: none for a line in the base unit. */
export function unitsOfLine(line: LineUnit | null | undefined): Pick<ProductUnit, "unit_id" | "unit_name" | "factor">[] {
  return inBiggerUnit(line) ? [{ unit_id: line.unit_id ?? GONE_UNIT, unit_name: line.unit_name ?? "", factor: line.unit_factor }] : [];
}

/** Zod refinement for a form line: the quantity in the base unit must fit three decimals. */
export function fitsBaseUnit(line: UnitLine, ctx: z.RefinementCtx) {
  if (line.unit_id && isDecimalString(line.quantity.trim()) && toBase(line.quantity, line.unit_factor ?? "1") === null)
    ctx.addIssue({ code: "custom", path: ["quantity"], message: "Quantity allows at most 3 decimal places" });
}

/** 2 cartons and 3 bottles of one product are two lines; 2 cartons and 1 carton are one. */
export function oneLinePerUnit(lines: ({ product_id: number } & Pick<UnitLine, "unit_factor">)[]): boolean {
  return new Set(lines.map((l) => `${l.product_id} ${plainNumber(l.unit_factor ?? "1")}`)).size === lines.length;
}
export const SAME_UNIT_TWICE = "The same product is on two lines in the same unit. Put them on one line, or choose another unit.";

/** The typed quantity in the base unit (unchanged while it is not a number yet). */
export function baseQuantity(line: Partial<UnitLine>): string {
  const typed = line.quantity ?? "";
  return line.unit_id && isDecimalString(typed.trim()) ? (toBase(typed, line.unit_factor ?? "1") ?? typed) : typed;
}

/** What the API gets for a form line. Without a bigger unit the line is sent as it always was. */
export function toApiLine<T extends UnitLine>(line: T) {
  const { unit_id, unit_factor, ...rest } = line;
  return unit_id ? { ...rest, quantity: baseQuantity(line), unit_id, unit_factor } : rest;
}

/** The form fields of a stored line: the quantity goes back to the unit it was written in. */
export function toFormUnit(line: { quantity: string } & LineUnit) {
  if (!inBiggerUnit(line)) return { quantity: line.quantity, unit_id: null, unit_factor: "1" };
  return {
    quantity: fromBase(line.quantity, line.unit_factor) ?? "",
    unit_id: line.unit_id ?? GONE_UNIT,
    unit_factor: line.unit_factor,
  };
}

/** The price of one of `unit`: its own, or the product's price for what it holds. "" when there is none. */
export function unitPrice(price: string | null | undefined, unit: ProductUnit | null): string {
  if (unit?.sale_price) return unit.sale_price;
  const full = roundHalfUp(multiplyDecimals(String(price ?? "0"), unit?.factor ?? "1"), 2);
  return compareDecimals(full, "0") > 0 ? full : "";
}
