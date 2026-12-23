import type { ImportColumn, ImportKind, ImportProblem, ImportRow } from "@/lib/api/schemas/imports";
import { formatDocDate, formatMoney, formatQty } from "@/lib/format";
import type { DateLocale } from "@/lib/format";
import { DICTIONARIES, type MessageKey, type MessageVars } from "@/lib/i18n/translate";

type T = (key: MessageKey, vars?: MessageVars) => string;

export const KIND_LABEL: Record<ImportKind, MessageKey> = {
  products: "imports.kindProducts",
  customers: "imports.kindCustomers",
  suppliers: "imports.kindSuppliers",
  opening_stock: "imports.kindOpeningStock",
};

export const KIND_HINT: Record<ImportKind, MessageKey> = {
  products: "imports.kindProductsHint",
  customers: "imports.kindCustomersHint",
  suppliers: "imports.kindSuppliersHint",
  opening_stock: "imports.kindOpeningStockHint",
};

export const KIND_VIEW: Record<ImportKind, MessageKey> = {
  products: "imports.viewProducts",
  customers: "imports.viewCustomers",
  suppliers: "imports.viewSuppliers",
  opening_stock: "imports.viewStock",
};

/** A column's name as the template shows it in this language. */
export function columnLabel(columns: ImportColumn[], key: string | null, locale: DateLocale): string {
  if (!key) return "";
  const column = columns.find((c) => c.key === key);
  if (!column) return key;
  return locale === "th" ? column.th : column.en;
}

const BIGGER_UNIT = /^unit\d/;

/**
 * The columns the preview shows. Separate address columns stay out: the address column already
 * shows them put together, as documents will print it. The columns of packs and cartons stay out
 * while no row uses them. One with a problem is shown.
 */
export function shownColumns(columns: ImportColumn[], rows: ImportRow[]): ImportColumn[] {
  const bad = new Set(rows.flatMap((row) => row.problems.map((p) => p.column)));
  const used = (key: string) => rows.some((row) => (row.values[key] ?? "") !== "");
  return columns.filter((c) => bad.has(c.key) || (!c.part_of && (!BIGGER_UNIT.test(c.key) || used(c.key))));
}

/** A problem in the UI language; codes this build doesn't know fall back to the server's English. */
export function problemText(t: T, problem: ImportProblem, columns: ImportColumn[], locale: DateLocale): string {
  const name = `p_${problem.code}`;
  if (!(name in DICTIONARIES.en.imports)) return problem.message;
  const vars: MessageVars = {};
  for (const [k, v] of Object.entries(problem.params)) {
    if (typeof v === "string" || typeof v === "number") vars[k] = v;
  }
  const keys = problem.params.keys;
  if (Array.isArray(keys)) {
    vars.columns = keys.map((k) => columnLabel(columns, String(k), locale)).join(", ");
  }
  return t(`imports.${name}` as MessageKey, vars);
}

/** One preview cell, formatted like the rest of the app (Thai dates in BE, 3-decimal quantities). */
export function cellText(t: T, column: ImportColumn, value: unknown, locale: DateLocale): string {
  if (value === null || value === undefined || value === "") return "—";
  if (column.kind === "bool") return value === true ? t("imports.yes") : t("imports.no");
  if (column.kind === "customer_type") return t(value === "INDIVIDUAL" ? "masterData.typeIndividual" : "masterData.typeJuristic");
  if (typeof value !== "string" && typeof value !== "number") return String(value);
  if (column.kind === "date") return formatDocDate(String(value), locale);
  if (column.kind === "qty") return formatQty(String(value));
  if (column.kind === "money") return formatMoney(String(value));
  return String(value);
}

/** A row's cell for display: the converted value, or what was typed when it could not be read. */
export function rowCellText(t: T, column: ImportColumn, row: ImportRow, locale: DateLocale): string {
  const value = row.values[column.key];
  const typed = row.typed[column.key];
  if ((value === null || value === undefined) && typed) return typed;
  return cellText(t, column, value, locale);
}
